import { h } from '../dom.js';
import { call, describeError } from '../bridge.js';
import { button } from './button.js';
import { modSwitch } from './modSwitch.js';
import { toast } from './toast.js';
import { go } from '../navigation.js';
import { attachRenderedPreview, wantsRenderedPreview } from '../lib/mapPreview.js';
import { gunSettingsSection } from './gunSettings.js';
import { sourceBadge, sourceCodeLink } from './sourceLink.js';
import { aiChip, authorName, fitImage, kindPlaceholder, statusBadge } from './itemCard.js';
import { skinCanvas, skinAnimator, filmStrip, looksLikeSheet, type SkinAnim } from '../lib/skinThumb.js';
import { backgroundSwitch } from './backgroundSwitch.js';
import { themeSwitch } from './themeSwitch.js';
import { imageBlobUrl } from '../lib/hub.js';
import { actionsOf, itemWebUrl, KIND_LABEL, type Item } from '../lib/library.js';
import { loadComments, postComment, type Comment } from '../lib/hub.js';
import { currentUser } from '../account/session.js';
import { openAuthModal } from '../account/index.js';

function date(value: string): string {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toLocaleDateString() : '';
}

export interface Detail {
  element: HTMLElement;
  dispose(): void;
}

/**
 * For one skin gallery image, the animated/cropped character node (plus its stop fn), or null when the picture is
 * NOT a Unity template sheet and should be shown whole. A wide image is a film-strip (the dash). A grid-proportioned
 * image is only parsed when it actually carries the magenta guide lines (looksLikeSheet) - a plain square indicator
 * (e.g. a double-jump icon) has none, so it falls through to null and the raw <img> is shown instead of a garbled
 * mis-sliced grid.
 */
function skinNode(img: HTMLImageElement, w: number, h: number): { node: HTMLElement | null; stop: (() => void) | null } {
  const ratio = img.naturalWidth / (img.naturalHeight || 1);
  if (ratio >= 3) { const a = filmStrip(img, w, h); return { node: a ? a.canvas : null, stop: a ? a.stop : null }; }
  if (looksLikeSheet(img)) { const a: SkinAnim | null = skinAnimator(img, w, h); return a ? { node: a.canvas, stop: a.stop } : { node: skinCanvas(img, w, h), stop: null }; }
  return { node: null, stop: null };
}

/** The picture over the whole window: zoom (wheel, +/-, double-click), pan (drag when zoomed), prev/next
 *  through the gallery (arrows or on-screen buttons), Esc or a background click to close. Skins play their
 *  animation (the player sheet as its character, the dash as its film-strip), never the raw sheet. */
function openFullview(item: Item, startIndex: number, skins: boolean): void {
  const files = item.gallery;
  if (!files.length) return;
  let i = ((startIndex % files.length) + files.length) % files.length;
  let scale = 1, tx = 0, ty = 0;
  let animStop: (() => void) | null = null;
  const box = h('div', { className: 'lightbox', attrs: { role: 'dialog', 'aria-label': item.name, tabindex: '-1' } });
  const stageEl = h('div', { className: 'lightbox-stage' });
  const count = h('div', { className: 'lightbox-count' });
  const closeBtn = h('button', { className: 'lightbox-close', text: '×', attrs: { type: 'button', 'aria-label': 'Close' } });
  const prev = h('button', { className: 'lightbox-nav prev', text: '‹', attrs: { type: 'button', 'aria-label': 'Previous image' } });
  const next = h('button', { className: 'lightbox-nav next', text: '›', attrs: { type: 'button', 'aria-label': 'Next image' } });

  const stopAnim = (): void => { if (animStop) { try { animStop(); } catch { /* ignore */ } animStop = null; } };
  const apply = (): void => {
    const c = stageEl.firstElementChild as HTMLElement | null;
    if (c) c.style.transform = 'translate(' + tx + 'px, ' + ty + 'px) scale(' + scale + ')';
    stageEl.classList.toggle('is-zoomed', scale > 1);
  };
  const render = (): void => {
    scale = 1; tx = 0; ty = 0; stopAnim(); stageEl.replaceChildren();
    const want = i;
    imageBlobUrl(item.kind, item.id, files[i]).then((url) => {
      if (want !== i) return;
      const img = new Image();
      img.decoding = 'async';
      img.addEventListener('load', () => {
        if (want !== i) return;
        const side = Math.min(window.innerWidth * 0.86, window.innerHeight * 0.86, 1100);
        if (skins) {
          const { node, stop } = skinNode(img, side, side);
          animStop = stop;
          if (node) { node.classList.add('lightbox-media'); stageEl.replaceChildren(node); }
          else { img.className = 'pixel lightbox-media'; stageEl.replaceChildren(img); }
        } else {
          img.className = 'lightbox-media';
          stageEl.replaceChildren(img);
        }
        apply();
      });
      img.addEventListener('error', () => stageEl.replaceChildren());
      img.src = url;
    }, () => stageEl.replaceChildren());
    count.textContent = (i + 1) + ' / ' + files.length;
  };
  const show = (n: number): void => { i = ((n % files.length) + files.length) % files.length; render(); };
  const zoomBy = (f: number): void => { scale = Math.max(1, Math.min(6, scale * f)); if (scale === 1) { tx = 0; ty = 0; } apply(); };

  stageEl.addEventListener('wheel', (e) => { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15); }, { passive: false });
  let dragging = false, lastX = 0, lastY = 0;
  stageEl.addEventListener('pointerdown', (e) => { if (scale <= 1) return; dragging = true; lastX = e.clientX; lastY = e.clientY; stageEl.setPointerCapture(e.pointerId); });
  stageEl.addEventListener('pointermove', (e) => { if (!dragging) return; tx += e.clientX - lastX; ty += e.clientY - lastY; lastX = e.clientX; lastY = e.clientY; apply(); });
  const endDrag = (): void => { dragging = false; };
  stageEl.addEventListener('pointerup', endDrag);
  stageEl.addEventListener('pointercancel', endDrag);
  stageEl.addEventListener('dblclick', (e) => { e.preventDefault(); if (scale > 1) { scale = 1; tx = 0; ty = 0; } else scale = 2.5; apply(); });

  const close = (): void => { document.removeEventListener('keydown', onKey, true); stopAnim(); box.remove(); };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); show(i - 1); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); show(i + 1); }
    else if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomBy(1.2); }
    else if (event.key === '-' || event.key === '_') { event.preventDefault(); zoomBy(1 / 1.2); }
  };
  document.addEventListener('keydown', onKey, true);
  box.addEventListener('click', (e) => { if (e.target === box) close(); });
  closeBtn.addEventListener('click', close);
  prev.addEventListener('click', (e) => { e.stopPropagation(); show(i - 1); });
  next.addEventListener('click', (e) => { e.stopPropagation(); show(i + 1); });

  box.appendChild(stageEl);
  box.appendChild(closeBtn);
  if (files.length > 1) { box.append(prev, next, count); }
  document.body.appendChild(box);
  box.focus();
  render();
}

function gallery(item: Item, dispose: Array<() => void>): HTMLElement {
  const root = h('div', { className: 'detail-gallery' });
  const stage = h('div', { className: 'detail-stage' });
  root.appendChild(stage);
  if (item.gallery.length === 0 || item.local) {
    stage.appendChild(kindPlaceholder(item.kind));
    // no uploaded picture: draw the map from its own data
    if (wantsRenderedPreview(item)) {
      const box = h('div', { className: 'media-box card-img' });
      box.style.cssText = 'position:absolute;inset:0;background:#101214;';
      stage.appendChild(box);
      attachRenderedPreview(item, box);
    }
    return root;
  }
  let index = 0;
  const skins = item.kind === 'skins';
  const main = h('img', { attrs: { alt: item.name, decoding: 'async' } });
  main.addEventListener('error', () => main.classList.add('is-broken'));
  // Skins: the sheet (player.png) is shown as its character frame on a canvas over the image; the small indicator
  // pictures (dash, double jump) are shown whole. Pixel art is never smoothed.
  const frame = h('div', { className: 'stage-frame', hidden: true });
  if (skins) {
    main.classList.add('pixel');
    main.addEventListener('load', () => {
      const bw = stage.clientWidth || 360, bh = stage.clientHeight || 220;
      // A template sheet animates (player grid) or plays its strip (dash); a plain indicator picture is shown whole.
      const { node, stop } = skinNode(main, bw, bh);
      const holder = frame as unknown as { _skinStop?: () => void };
      if (holder._skinStop) { try { holder._skinStop(); } catch { /* ignore */ } }
      holder._skinStop = stop ?? undefined;
      frame.replaceChildren(...(node ? [node] : []));
      frame.hidden = !node;
      main.classList.toggle('is-covered', !!node);
    });
  }
  if (!skins) main.addEventListener('load', () => fitImage(main, stage, 'contain'));
  // Click the picture to see it large; Esc or a click closes it again.
  stage.classList.add('is-zoomable');
  stage.addEventListener('click', () => openFullview(item, index, skins));
  stage.appendChild(kindPlaceholder(item.kind));
  stage.appendChild(main);
  stage.appendChild(frame);
  const thumbs = h('div', { className: 'detail-thumbs' });
  const buttons: HTMLElement[] = [];
  const show = (next: number) => {
    index = (next + item.gallery.length) % item.gallery.length;
    main.classList.remove('is-broken');
    if (skins) {
      // same-origin bytes, so the sheet's pixels can be read for the character frame
      const want = index;
      imageBlobUrl(item.kind, item.id, item.gallery[index]).then(
        (url) => { if (want === index) main.src = url; },
        () => main.classList.add('is-broken'));
    } else {
      // Gallery images come through the bridge (blob URL): a direct https:// URL from imageUrl() fails
      // under the recharge:// URI scheme.
      const want = index;
      imageBlobUrl(item.kind, item.id, item.gallery[index]).then(
        (url) => { if (want === index) main.src = url; },
        () => main.classList.add('is-broken'));
    }
    buttons.forEach((node, i) => node.classList.toggle('is-on', i === index));
  };
  item.gallery.forEach((file, i) => {
    const thumb = h('button', { className: 'detail-thumb', attrs: { type: 'button', 'aria-label': 'Image ' + (i + 1) } });
    const image = h('img', { attrs: { alt: '', decoding: 'async', loading: 'lazy' } });
    if (skins) {
      // the thumbnail animates too: the player sheet as its character, the dash as its film-strip; a plain
      // indicator picture (e.g. a double-jump icon) is left as its own <img> rather than mis-sliced into a blob.
      image.classList.add('pixel');
      imageBlobUrl(item.kind, item.id, file).then((url) => {
        image.onload = () => {
          const { node, stop } = skinNode(image, 72, 40);
          if (stop) (thumb as unknown as { _skinStop?: () => void })._skinStop = stop;
          if (node) thumb.replaceChildren(node);
        };
        image.src = url;
      }, () => image.classList.add('is-broken'));
    } else {
      // Gallery images come through the bridge (blob URL): a direct https:// URL from imageUrl() fails
      // under the recharge:// URI scheme.
      imageBlobUrl(item.kind, item.id, file).then((url) => {
        image.onload = () => { /* shown once loaded */ };
        image.src = url;
      }, () => image.classList.add('is-broken'));
    }
    thumb.appendChild(image);
    thumb.addEventListener('click', () => show(i));
    buttons.push(thumb);
    thumbs.appendChild(thumb);
  });
  if (item.gallery.length > 1) {
    root.appendChild(thumbs);
    const onKey = (event: KeyboardEvent) => {
      const tag = (document.activeElement as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (event.key === 'ArrowLeft' && !event.altKey) { event.preventDefault(); show(index - 1); }
      else if (event.key === 'ArrowRight' && !event.altKey) { event.preventDefault(); show(index + 1); }
    };
    document.addEventListener('keydown', onKey);
    dispose.push(() => document.removeEventListener('keydown', onKey));
  }
  // Stop the skin animation loops (stage + thumbnails) when the detail view is torn down.
  dispose.push(() => {
    const fs = (frame as unknown as { _skinStop?: () => void })._skinStop;
    if (fs) { try { fs(); } catch { /* ignore */ } }
    buttons.forEach((b) => { const s = (b as unknown as { _skinStop?: () => void })._skinStop; if (s) { try { s(); } catch { /* ignore */ } } });
  });
  show(0);
  return root;
}

function commentsSection(item: Item): HTMLElement {
  const section = h('section', { className: 'detail-comments' });
  section.appendChild(h('h3', { className: 'detail-h', text: 'Comments' }));
  const body = h('div', { className: 'comment-list' });
  body.appendChild(h('p', { className: 'dim', text: 'Loading comments…' }));
  section.appendChild(body);

  let comments: Comment[] = [];
  let replyBox: { to: number; el: HTMLElement } | null = null;

  const reload = (): Promise<void> => loadComments(item.kind, item.id).then((cs) => { comments = cs; render(); });
  /** Posts, then reloads the thread; a failure is shown and rethrown so the box keeps its text. */
  const send = (text: string, parentId: number | null): Promise<void> =>
    postComment(item.kind, item.id, text, parentId).then(() => { replyBox = null; return reload(); }, (error) => {
      toast(describeError(error), 'error');
      throw error;
    });

  function render(): void {
    const byParent = new Map<number, Comment[]>();
    for (const c of comments) {
      if (c.replyTo === null) continue;
      const list = byParent.get(c.replyTo) ?? [];
      list.push(c);
      byParent.set(c.replyTo, list);
    }
    body.replaceChildren();
    if (comments.length === 0) body.appendChild(h('p', { className: 'dim', text: 'No comments yet.' }));

    const renderComment = (c: Comment, isReply: boolean): HTMLElement => {
      const row = h('div', { className: 'comment' + (isReply ? ' reply' : '') });
      const head = h('div', { className: 'comment-head' }, h('strong', {}, authorName(c.author, c.authorColor)));
      const when = c.time ? new Date(c.time).toLocaleDateString() : '';
      if (when) head.appendChild(h('span', { className: 'dim', text: when }));
      row.appendChild(head);
      row.appendChild(h('div', { className: 'comment-text', text: c.text }));

      // The hub threads one level deep: a reply to a reply joins its thread's top comment.
      const threadId = c.replyTo ?? c.id;
      const actions = h('div', { className: 'comment-actions' });
      const replyBtn = h('button', { className: 'link-btn', text: 'Reply', attrs: { type: 'button' } });
      replyBtn.addEventListener('click', () => {
        const again = replyBox && replyBox.to === c.id;
        if (replyBox) { replyBox.el.remove(); replyBox = null; }
        if (again) return;
        const el = commentInput((text) => send(text, threadId), 'Reply to ' + c.author + '…');
        replyBox = { to: c.id, el };
        row.appendChild(el);
        el.querySelector('textarea')?.focus();
      });
      actions.appendChild(replyBtn);
      row.appendChild(actions);

      const kids = isReply ? undefined : byParent.get(c.id);
      if (kids?.length) {
        const kidsEl = h('div', { className: 'comment-replies' });
        for (const kid of kids) kidsEl.appendChild(renderComment(kid, true));
        row.appendChild(kidsEl);
      }
      return row;
    };

    for (const c of comments) if (c.replyTo === null) body.appendChild(renderComment(c, false));
    body.appendChild(commentInput((text) => send(text, null), 'Add a comment…'));
  }

  /** A comment box; signed out, a button to log in instead (the hub only takes comments from accounts). */
  function commentInput(onSubmit: (text: string) => Promise<void>, placeholder: string): HTMLElement {
    const wrap = h('div', { className: 'comment-input' });
    if (!currentUser()) {
      wrap.appendChild(button('Log in to comment', { kind: 'secondary', icon: 'user', onClick: () => openAuthModal('login', () => render()) }));
      return wrap;
    }
    const textarea = h('textarea', { attrs: { placeholder, rows: '2', maxlength: '1000' } }) as HTMLTextAreaElement;
    const submit = button('Post', { kind: 'primary' });
    submit.disabled = true;
    let sending = false;
    const enable = (): void => { submit.disabled = !textarea.value.trim() || sending; };
    textarea.addEventListener('input', enable);
    submit.addEventListener('click', () => {
      const text = textarea.value.trim();
      if (!text || sending) return;
      sending = true;
      enable();
      onSubmit(text).then(() => { textarea.value = ''; }, () => { /* shown by send; the text stays for another try */ })
        .finally(() => { sending = false; enable(); });
    });
    wrap.append(textarea, submit);
    return wrap;
  }

  reload().catch((error) => {
    console.error('comments failed for ' + item.kind + '/' + item.id + ': ' + describeError(error));
    body.replaceChildren(h('p', { className: 'dim', text: "Comments couldn't be loaded." }));
  });
  return section;
}

export function notFoundDetail(kind: string, id: string): Detail {
  const element = h('div', { className: 'detail-panel' });
  element.appendChild(h('p', { className: 'detail-kind', text: kind }));
  element.appendChild(h('h2', { className: 'detail-title', text: 'Item not found' }));
  element.appendChild(h('p', { className: 'detail-text', text: 'Nothing with the id "' + id + '" was found on the hub or in your install.' }));
  return { element, dispose: () => undefined };
}

export function loadingDetail(): Detail {
  const element = h('div', { className: 'detail-panel' });
  element.appendChild(h('p', { className: 'dim', text: 'Loading…' }));
  return { element, dispose: () => undefined };
}

export interface DetailOptions {
  /** Whether IGTAP was found (mods, maps and skins need it). */
  gameFound?: boolean;
  /** Names of the other hub maps, so a legacy-collided map folder is never reused. */
  otherNames?: string[];
  /** Called after an install, update or remove succeeded, so the page can reload what is installed. */
  onChanged?: (item: Item) => void;
}

const PAST: Record<string, string> = { install: 'Installed', update: 'Updated', remove: 'Removed' };

/** An installed map opens in the Amplifier editor. */
function amplifierButton(folder: string): HTMLButtonElement {
  const amp = button('Amplifier', { kind: 'secondary', icon: 'amplifier', title: 'Open this map in the Amplifier' });
  amp.addEventListener('click', () => go('#/amp/' + folder));
  return amp;
}

/** A local item (not on the hub): Remove by its folder (backed up like any remove), and the map's Amplifier button. */
function localActions(item: Item, folder: string, options: DetailOptions): HTMLElement {
  const box = h('div', {});
  const actions = h('div', { className: 'detail-actions' });
  const status = h('p', { className: 'detail-status dim', attrs: { role: 'status' } });
  if (item.kind === 'maps') actions.appendChild(amplifierButton(folder));
  const remove = button('Remove', { kind: 'danger', title: 'Remove this folder (a backup is kept)' });
  let confirming = false;
  remove.addEventListener('click', () => {
    if (!confirming) {
      confirming = true;
      remove.querySelector('span')!.textContent = 'Click again to remove';
      window.setTimeout(() => { confirming = false; const label = remove.querySelector('span'); if (label) label.textContent = 'Remove'; }, 4000);
      return;
    }
    remove.disabled = true;
    status.className = 'detail-status dim';
    status.textContent = 'Removing…';
    call('library.removeFolder', { kind: item.kind, folder }).then(() => {
      toast('Removed ' + item.name + ' (a backup is kept)', 'success');
      status.textContent = '';
      options.onChanged?.(item);
    }, (error) => {
      remove.disabled = false;
      status.className = 'detail-status error';
      status.textContent = describeError(error);
    });
  });
  actions.appendChild(remove);
  const toggle = modSwitch(item, () => options.onChanged?.(item));
  if (toggle) actions.appendChild(toggle);
  box.append(actions, status);
  return box;
}

/** The Install / Update / Remove buttons with their busy state and error line. */
function actionButtons(item: Item, options: DetailOptions): HTMLElement {
  const actions = h('div', { className: 'detail-actions' });
  const status = h('p', { className: 'detail-status dim', attrs: { role: 'status' } });
  const plan = actionsOf(item, options.gameFound !== false);
  let busy = false;
  let confirming = false;
  const main = button(plan.main, {
    kind: 'primary',
    title: plan.reason || (plan.main === 'Update' ? 'Install the newer version over this one (the old one is backed up)' : 'Install'),
    disabled: !plan.canInstall,
    icon: plan.main === 'Installed' ? 'check' : 'download',
  });
  const remove = button('Remove', { kind: 'danger', title: 'Remove it (a backup is kept)' });
  remove.hidden = !plan.canRemove;

  const run = async (command: string, verb: 'install' | 'update' | 'remove', label: string) => {
    if (busy) return;
    busy = true;
    main.disabled = true;
    remove.disabled = true;
    status.className = 'detail-status dim';
    status.textContent = label;
    try {
      // Games are addressed by id alone (they are not installed into IGTAP, so they carry no kind/otherNames).
      await call(command, item.kind === 'games' ? { id: item.id } : { kind: item.kind, id: item.id, ...(item.kind === 'maps' ? { otherNames: options.otherNames || [] } : {}) });
      toast(PAST[verb] + ' ' + item.name, 'success');
      status.textContent = '';
      options.onChanged?.(item);
    } catch (error) {
      busy = false;
      main.disabled = !plan.canInstall;
      remove.disabled = false;
      status.className = 'detail-status error';
      status.textContent = describeError(error);
    }
  };

  const isGame = item.kind === 'games';
  main.addEventListener('click', () => {
    if (plan.canInstall) void run(isGame ? 'games.install' : plan.main === 'Update' ? 'library.update' : 'library.install', plan.main === 'Update' ? 'update' : 'install', plan.main === 'Update' ? 'Updating…' : 'Installing…');
  });
  remove.addEventListener('click', () => {
    if (!confirming) {
      confirming = true;
      remove.querySelector('span')!.textContent = 'Click again to remove';
      window.setTimeout(() => { confirming = false; const label = remove.querySelector('span'); if (label) label.textContent = 'Remove'; }, 4000);
      return;
    }
    void run(isGame ? 'games.remove' : 'library.remove', 'remove', 'Removing…');
  });

  // An installed game opens in its own Recharge window.
  if (plan.canPlay) {
    const play = button('Play', { kind: 'primary', icon: 'gamepad', title: 'Open this game in its own window' });
    play.addEventListener('click', () => {
      void call('games.play', { id: item.id }).then(
        () => toast('Opening ' + item.name + '…', 'success'),
        (error) => toast(describeError(error), 'error')
      );
    });
    actions.appendChild(play);
  }

  // When it's installed and up to date, the only action is Remove — the "Installed" state is already shown
  // by the badge, so don't show a dead "Installed" button beside it; the primary button becomes Remove.
  if (plan.main !== 'Installed' || !plan.canRemove) actions.appendChild(main);
  actions.appendChild(remove);
  const toggle = modSwitch(item, () => options.onChanged?.(item));
  if (toggle) actions.appendChild(toggle);
  if (item.kind === 'maps' && item.installed && item.installed.folder) actions.appendChild(amplifierButton(item.installed.folder));
  // an installed background or playlist is turned on/off straight from its page (independent: several may be off at once)
  const bgSwitch = backgroundSwitch(item);
  if (bgSwitch) actions.appendChild(bgSwitch);
  // a themepack is turned on/off straight from its page (radio-style: one theme at a time)
  const tSwitch = themeSwitch(item);
  if (tSwitch) actions.appendChild(tSwitch);
  actions.appendChild(
    button('Open in browser', {
      kind: 'secondary',
      icon: 'chevron-right',
      onClick: () => {
        call('open.url', { url: itemWebUrl(item.kind, item.id) }).catch((error) => toast(describeError(error), 'error'));
      },
    })
  );
  const box = h('div', { className: 'detail-action-box' });
  box.appendChild(actions);
  box.appendChild(status);
  return box;
}

/** The side-panel body for one item. */
export function buildDetail(item: Item, options: DetailOptions = {}): Detail {
  const dispose: Array<() => void> = [];
  const root = h('div', { className: 'detail-panel' });
  // left column: the picture, then (for some mods) settings and the comments; right column: the details. No dead space under the shorter column.
  const main = h('div', { className: 'detail-main' });
  root.appendChild(main);
  main.appendChild(gallery(item, dispose));
  const info = h('div', { className: 'detail-info' });
  root.appendChild(info);

  const head = h('div', { className: 'detail-head' });
  head.appendChild(h('p', { className: 'detail-kind', text: KIND_LABEL[item.kind] }));
  const title = h('h2', { className: 'detail-title', text: item.name });
  const titleMark = sourceBadge(item, 20);
  head.appendChild(titleMark ? h('div', { className: 'detail-title-row' }, title, titleMark) : title);
  if (item.author) {
    const by = h('p', { className: 'detail-by' }, 'by ', authorName(item.author, item.color));
    if (item.ai) by.appendChild(aiChip('ai-chip is-inline'));
    head.appendChild(by);
  }
  if (item.credits) {
    head.appendChild(h('p', { className: 'detail-credits dim', text: 'with ' + item.credits }));
  }
  const badge = statusBadge(item);
  if (badge) head.appendChild(badge);
  info.appendChild(head);

  const meta = h('dl', { className: 'detail-meta' });
  const add = (label: string, value: string) => {
    if (!value) return;
    meta.appendChild(h('dt', { text: label }));
    meta.appendChild(h('dd', { text: value }));
  };
  add('Version', item.version);
  add('Revision', item.revision === null ? '' : String(item.revision));
  add('Type', item.type);
  add('Size', item.size === null ? '' : (item.size / 1048576).toFixed(1) + ' MB');
  add('Created', date(item.createdAt));
  add('Updated', date(item.updatedAt));
  if (item.installed) {
    add('Installed folder', item.installed.folder || '');
    add('Installed version', item.installed.version || '');
    add('Installed revision', item.installed.revision === null ? '' : String(item.installed.revision));
  }
  if (item.local) add('Source', 'Local only, not on the hub');
  info.appendChild(meta);

  if (item.description) info.appendChild(h('p', { className: 'detail-desc', text: item.description }));
  const sourceLink = sourceCodeLink(item); // mods: the repository of the source code
  if (sourceLink) info.appendChild(h('div', { className: 'detail-actions detail-source-row' }, sourceLink));

  if (item.local && item.installed && item.installed.folder) info.appendChild(localActions(item, item.installed.folder, options));
  if (!item.local) {
    info.appendChild(actionButtons(item, options));
    if (item.kind === 'mods' && item.installed && (item.modId === 'recharge.gun' || item.installed.folder === 'recharge.gun')) main.appendChild(gunSettingsSection());
    // Comments sit on the side (the details column), filling the space beside the tall preview. Games and themepacks
    // are curated (not user-uploaded) and carry no comment thread on the hub, so they show none.
    if (item.kind !== 'games' && item.kind !== 'themes') info.appendChild(commentsSection(item));
  }
  return { element: root, dispose: () => dispose.forEach((fn) => fn()) };
}
