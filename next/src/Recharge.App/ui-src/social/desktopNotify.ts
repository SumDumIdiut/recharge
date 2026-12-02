/** Opt-in OS notifications for new messages (the in-app toast and bell always work; this only adds the system one). */
import { call } from '../bridge.js';

const KEY = 'recharge.notify.desktop';

export function desktopNotifyEnabled(): boolean {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

export function setDesktopNotify(on: boolean): void {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* just not remembered */ }
}

/** Shows a system notification when enabled and the app isn't in front. Best-effort: failures are ignored. */
export function notifyDesktop(title: string, body: string): void {
  if (!desktopNotifyEnabled()) return;
  if (document.visibilityState === 'visible' && document.hasFocus()) return;   // you can already see the in-app toast
  void call('notify.show', { title: title.slice(0, 80), body: body.slice(0, 160) }).catch(() => { /* the in-app toast still shows */ });
}
