/** The bell in the top bar: the hub's notifications for the signed-in account (new mod submissions for admins, review results for uploaders). */
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { describeError } from '../bridge.js';
import { relativeTime } from '../create/format.js';
import { libraryRoute } from '../community/format.js';
import { hubJson } from '../community/api.js';
import { go } from '../navigation.js';
import { messagesRoute } from '../social/model.js';
import { onMessageAlerts, clearAlertsFor, clearAllAlerts, type MsgAlert } from '../social/messageAlerts.js';
import { currentUser, onSession } from './session.js';
import { toast } from '../components/toast.js';
import { notifyDesktop } from '../social/desktopNotify.js';

export interface HubNotification {
  id: number;
  type: string;
  title: string;
  body: string;
  kind: string;
  targetId: string;
  createdAt: string;
  read: boolean;
}

export interface NotificationList { unread: number; items: HubNotification[] }

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Shapes /api/me/notifications; rows without a numeric id are dropped, and the unread count never goes below what is listed as unread. */
export function normalizeNotifications(json: unknown): NotificationList {
  const root = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const items: HubNotification[] = [];
  for (const raw of Array.isArray(root.notifications) ? root.notifications : []) {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (typeof r.id !== 'number') continue;
    items.push({ id: r.id, type: str(r.type), title: str(r.title) || 'Notification', body: str(r.body), kind: str(r.kind), targetId: str(r.targetId), createdAt: str(r.createdAt), read: r.read === true });
  }
  const listed = items.filter((n) => !n.read).length;
  const unread = typeof root.unread === 'number' && Number.isFinite(root.unread) ? Math.max(root.unread, listed) : listed;
  return { unread, items };
}

/** The badge text on the bell: nothing for zero, 9+ past nine. */
export function badgeText(unread: number): string {
  return unread <= 0 ? '' : unread > 9 ? '9+' : String(unread);
}

/** Where a notification leads: a submission waiting for review opens the review list, anything about an item opens that item. */
export function notificationRoute(n: Pick<HubNotification, 'type' | 'kind' | 'targetId'>): string | null {
  if (n.type === 'mod-submission') return n.targetId ? '#/review?id=' + encodeURIComponent(n.targetId) : '#/review';
  if (n.type === 'submission-rejected') return '#/uploads';
  return libraryRoute(n.kind, n.targetId);
}

const POLL_MS = 60_000;

/** The unread notifications newer than `seenMax` (the highest id already shown), oldest first, at most `limit`. */
export function freshNotifications(items: HubNotification[], seenMax: number, limit = 3): HubNotification[] {
  return items.filter((n) => !n.read && n.id > seenMax).sort((a, b) => a.id - b.id).slice(-limit);
}

/** Wires the bell button: a count badge, a list that opens under it, and a refresh every minute while signed in. */
export function initBell(bell: HTMLElement): void {
  const badge = h('span', { className: 'bell-badge', hidden: true });
  bell.appendChild(badge);
  let state: NotificationList = { unread: 0, items: [] };
  let alerts: MsgAlert[] = [];   // live message alerts (new DMs/group messages), newest first
  let panel: HTMLElement | null = null;
  let timer = 0;
  // The highest notification id already on screen; -1 until the first load for this account (which never pops up).
  let seenMax = -1;
  let seenUser = '';
  let refreshing = false;   // a manual Refresh is in flight

  function paintBadge(): void {
    const text = badgeText(state.unread + alerts.length);
    badge.textContent = text;
    badge.hidden = !text;
    bell.classList.toggle('has-unread', !!text);
  }

  /** Reloads from the hub; false when the hub could not be reached (what is shown stays). */
  async function refresh(): Promise<boolean> {
    if (!currentUser()) { state = { unread: 0, items: [] }; paintBadge(); paintPanel(); return true; }
    try {
      state = normalizeNotifications(await hubJson('GET', '/api/me/notifications'));
    } catch {
      return false; // offline or the hub is down: keep what is shown
    }
    paintBadge();
    paintPanel();
    announce();
    return true;
  }

  async function refreshNow(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    paintPanel();
    const ok = await refresh();
    refreshing = false;
    paintPanel();
    if (!ok) toast('Could not reach the hub, so notifications were not refreshed.', 'error');
  }

  /** New notifications pop up (in the app, and as a system notification while Recharge is in the background, if turned on), so a mod waiting for review is seen at once instead of only as a number on the bell. */
  function announce(): void {
    const me = currentUser()?.username || '';
    const top = state.items.reduce((m, n) => Math.max(m, n.id), 0);
    if (me !== seenUser || seenMax < 0) { seenUser = me; seenMax = top; return; }
    for (const n of freshNotifications(state.items, seenMax)) {
      const route = notificationRoute(n);
      toast(n.title, 'info', route ? () => { void markRead([n.id]); go(route); } : undefined);
      notifyDesktop(n.title, n.body);
    }
    seenMax = Math.max(seenMax, top);
  }

  async function markRead(ids?: number[]): Promise<void> {
    try {
      await hubJson('POST', '/api/me/notifications/read', ids ? { ids } : {});
    } catch (error) {
      console.error('could not mark notifications read: ' + describeError(error));
    }
    await refresh();
  }

  function closePanel(): void {
    panel?.remove();
    panel = null;
    document.removeEventListener('mousedown', onAway, true);
    document.removeEventListener('keydown', onKey, true);
  }
  function onAway(event: Event): void {
    if (panel && !panel.contains(event.target as Node) && !bell.contains(event.target as Node)) closePanel();
  }
  function onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') closePanel();
  }

  function paintPanel(): void {
    if (!panel) return;
    panel.replaceChildren();
    const actions = h('span', { className: 'bell-actions' });
    const head = h('div', { className: 'bell-head' }, h('strong', { text: 'Notifications' }), actions);
    if (currentUser()) {
      const again = h('button', { className: 'btn btn-primary bell-refresh' + (refreshing ? ' is-busy' : ''), attrs: { type: 'button', title: 'Check for new notifications now' } },
        icon('refresh', 16), h('span', { text: refreshing ? 'Refreshing…' : 'Refresh' })) as HTMLButtonElement;
      again.disabled = refreshing;
      again.addEventListener('click', () => { void refreshNow(); });
      actions.appendChild(again);
    }
    if (state.unread > 0 || alerts.length > 0) {
      const all = h('button', { className: 'link-btn', text: 'Mark all read', attrs: { type: 'button' } });
      all.addEventListener('click', () => { clearAllAlerts(); void markRead(); });
      actions.appendChild(all);
    }
    panel.appendChild(head);
    if (!currentUser()) { panel.appendChild(h('p', { className: 'dim bell-empty', text: 'Sign in to see your notifications.' })); return; }
    if (state.items.length === 0 && alerts.length === 0) { panel.appendChild(h('p', { className: 'dim bell-empty', text: 'No notifications yet.' })); return; }
    for (const a of alerts) {
      const item = h('button', { className: 'bell-item is-unread bell-msg', attrs: { type: 'button' } },
        h('span', { className: 'bell-title', text: a.group ? a.group + ' · ' + a.from : a.from }),
        h('span', { className: 'bell-body dim', text: a.text }),
        h('span', { className: 'bell-when dim', text: relativeTime(new Date(a.ts).toISOString()) }));
      item.addEventListener('click', () => { const to = a.convId; clearAlertsFor(to); closePanel(); go(messagesRoute(to)); });
      panel.appendChild(item);
    }
    for (const n of state.items) {
      const route = notificationRoute(n);
      const item = h('button', { className: 'bell-item' + (n.read ? '' : ' is-unread'), attrs: { type: 'button' } },
        h('span', { className: 'bell-title', text: n.title }),
        n.body ? h('span', { className: 'bell-body dim', text: n.body }) : null,
        n.createdAt ? h('span', { className: 'bell-when dim', text: relativeTime(n.createdAt) }) : null);
      item.addEventListener('click', () => {
        if (!n.read) void markRead([n.id]);
        closePanel();
        if (route) go(route);
      });
      panel.appendChild(item);
    }
  }

  bell.addEventListener('click', () => {
    if (panel) { closePanel(); return; }
    panel = h('div', { className: 'bell-panel', attrs: { role: 'dialog', 'aria-label': 'Notifications' } });
    document.body.appendChild(panel);
    paintPanel();
    document.addEventListener('mousedown', onAway, true);
    document.addEventListener('keydown', onKey, true);
    void refresh();
  });

  onMessageAlerts((_n, list) => { alerts = list; paintBadge(); paintPanel(); });
  onSession(() => { void refresh(); });
  // Keeps checking while Recharge is minimised or behind other windows, so the system notification can tell you.
  timer = window.setInterval(() => { void refresh(); }, POLL_MS);
  void timer;
  void refresh();
}
