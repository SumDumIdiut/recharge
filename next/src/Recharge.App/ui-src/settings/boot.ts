import { getSettings } from './api.js';
import { applyAll, applyTheme, ensureEventPack, startEventWatch } from './theme.js';
import { initEventMusic } from './eventMusic.js';
import { applyNavAnim } from './navAnim.js';
import { setSidebarCollapsed } from '../shell.js';

/** Applies the saved theme, background and sidebar choice when the app starts. A missing bridge (plain browser) is fine. */
export async function bootSettings(): Promise<void> {
  applyTheme('auto');
  applyNavAnim();
  startEventWatch();
  initEventMusic();
  try {
    const settings = await getSettings();
    if (settings.sidebarCollapsed) setSidebarCollapsed(true);
    await applyAll(settings);
    // While an event runs its pack is auto-installed; on "auto" its look also wins, but an explicit Themes-tab pick is kept.
    void ensureEventPack(settings.theme);
  } catch {
    /* No bridge or unreadable settings: keep the defaults. */
    void ensureEventPack();
  }
}

void bootSettings();
