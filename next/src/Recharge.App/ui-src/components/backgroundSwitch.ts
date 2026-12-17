import { h } from '../dom.js';
import { describeError } from '../bridge.js';
import { switchControl } from '../settings/ui.js';
import { currentConfig, onBackgroundChange } from '../backgrounds/index.js';
import { setBackgroundEnabled } from '../backgrounds/apply.js';
import { type Item } from '../lib/library.js';
import { toast } from './toast.js';

/** A background or playlist can be toggled once it is installed and knows its folder on disk. */
export function canToggleBackground(item: Item): boolean {
  return (item.kind === 'backgrounds' || item.kind === 'playlists') && !!item.installed && !!item.installed.folder;
}

/** Whether this card's background or playlist is in the set shown behind the app right now. */
export function isActiveBackground(item: Item): boolean {
  const folder = item.installed && item.installed.folder;
  if (!folder) return false;
  const cfg = currentConfig();
  if (!cfg) return false;
  const kind = item.kind === 'playlists' ? 'playlists' : 'backgrounds';
  return cfg.enabled.some((r) => r.kind === kind && r.folder === folder);
}

/**
 * The on/off switch for an installed background or playlist. These toggle independently (not the theme radio): turn on
 * as many as you like and they rotate together behind the app, turn any off, or turn them all off. Every switch listens
 * for the background changing and repaints, so flipping one keeps them all in step. Returns null for anything that
 * can't be toggled yet.
 */
export function backgroundSwitch(item: Item, label = true): HTMLElement | null {
  if (!canToggleBackground(item)) return null;
  const kind = item.kind as 'backgrounds' | 'playlists';
  const folder = (item.installed as { folder: string }).folder;
  const wrap = h('span', { className: 'mod-switch bg-switch' });
  const text = h('span', { className: 'mod-switch-label' });
  const paint = (on: boolean): void => {
    text.textContent = on ? 'On' : 'Off';
    wrap.classList.toggle('is-on', on);
    sw.setAttribute('aria-checked', on ? 'true' : 'false');
  };
  const sw = switchControl('Show ' + item.name + ' behind the app', isActiveBackground(item), (next) => {
    setBackgroundEnabled(kind, folder, next).then(
      () => toast(next ? item.name + ' is on' : item.name + ' is off', 'success'),
      (error) => toast(describeError(error), 'error'),
    );
    // onBackgroundChange repaints this switch and every sibling, so the whole set stays in step.
  });
  paint(isActiveBackground(item));
  // Repaint whenever the shown background changes, so flipping one updates the others (cards are cached and reused, so a
  // card keeps its listener for the session; it keeps painting correctly even while its tab is off-screen).
  onBackgroundChange(() => paint(isActiveBackground(item)));
  // inside a card link: a click on the switch must not open the card
  wrap.addEventListener('click', (event) => { event.stopPropagation(); event.preventDefault(); if (event.target === wrap || event.target === text) sw.click(); });
  wrap.appendChild(sw);
  if (label) wrap.appendChild(text);
  return wrap;
}
