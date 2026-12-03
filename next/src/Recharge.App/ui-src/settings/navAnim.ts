/** Animated page navigation: a short entrance transition each time a page mounts. On by default; a toggle turns it off. */

const KEY = 'recharge.nav.anim';

/** Whether animated menu navigation is on. Default on (only an explicit '0' disables it). */
export function navAnimEnabled(): boolean {
  try { return localStorage.getItem(KEY) !== '0'; } catch { return true; }
}

export function setNavAnim(on: boolean): void {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* just not remembered */ }
  applyNavAnim();
}

/** Reflects the preference onto <html> so the stylesheet can gate the animation. Safe to call before the body exists. */
export function applyNavAnim(): void {
  const root = document.documentElement;
  if (root) root.classList.toggle('nav-anim', navAnimEnabled());
}
