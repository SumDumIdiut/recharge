import { h } from '../dom.js';
import { describeError } from '../bridge.js';
import { switchControl } from '../settings/ui.js';
import { applyTheme, currentTheme, onThemeChange, themeForEvent } from '../settings/theme.js';
import { saveSettings } from '../settings/api.js';
import { isDefaultTheme, type Item } from '../lib/library.js';
import { toast } from './toast.js';

/** The app theme a Themes-tab card stands for: the Default Recharge card is the classic look; a pack maps from its event. */
export function themeNameOf(item: Item): string | null {
  if (isDefaultTheme(item)) return 'classic';
  if (item.kind !== 'themes') return null;
  return themeForEvent(item.event);
}

/** A theme can be toggled once it is usable: the built-in Default is always usable; a pack must be installed first. */
export function canToggleTheme(item: Item): boolean {
  return item.kind === 'themes' && !!themeNameOf(item) && (isDefaultTheme(item) || !!item.installed);
}

/**
 * The on/off switch for a theme, radio-style: only one theme is ever on. Turning a pack on applies it and saves the
 * choice (so the others turn off); turning one off falls back to Default Recharge. Every theme switch listens for the
 * theme changing and repaints, so flipping one updates them all. Returns null for a theme that can't be toggled yet.
 */
export function themeSwitch(item: Item, label = true): HTMLElement | null {
  const theme = themeNameOf(item);
  if (!canToggleTheme(item) || !theme) return null;
  const wrap = h('span', { className: 'mod-switch theme-switch' });
  const text = h('span', { className: 'mod-switch-label' });
  const paint = (on: boolean): void => {
    text.textContent = on ? 'On' : 'Off';
    wrap.classList.toggle('is-on', on);
    sw.setAttribute('aria-checked', on ? 'true' : 'false');
  };
  const sw = switchControl('Use the ' + item.name + ' theme', currentTheme() === theme, (next) => {
    // The Default is the baseline and can't be turned off: one theme is always on.
    if (!next && theme === 'classic') { paint(true); return; }
    const target = next ? theme : 'classic'; // turning a pack off returns to Default Recharge
    applyTheme(target);
    void saveSettings({ theme: target }).catch((error) => toast(describeError(error), 'error'));
    toast(next ? item.name + ' is on' : 'Switched to Recharge', 'success');
    // onThemeChange repaints this switch and every sibling, so the radio state stays consistent.
  });
  paint(currentTheme() === theme);
  // Repaint whenever the theme changes, so flipping one theme updates the whole radio (cards are cached and reused, so
  // a card keeps its listener for the session; it keeps painting correctly even while its tab is off-screen).
  onThemeChange(() => paint(currentTheme() === theme));
  // inside a card link: a click on the switch must not open the card
  wrap.addEventListener('click', (event) => { event.stopPropagation(); event.preventDefault(); if (event.target === wrap || event.target === text) sw.click(); });
  wrap.appendChild(sw);
  if (label) wrap.appendChild(text);
  return wrap;
}
