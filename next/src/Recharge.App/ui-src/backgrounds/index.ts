import { listBackgrounds, videoBaseUrl, type BackgroundList } from './api.js';
import { BackgroundLayer, type LayerItem } from './layer.js';
import { configFromSettings, mediaUrl, videoUrl, type BgConfig } from './model.js';

let layer: BackgroundLayer | null = null;
let current: BgConfig | null = null;
let generation = 0;

export function currentConfig(): BgConfig | null {
  return current;
}

const bgListeners = new Set<() => void>();

/** Subscribe to background changes (which background/playlist is shown). Returns an unsubscribe. */
export function onBackgroundChange(fn: () => void): () => void {
  bgListeners.add(fn);
  return () => bgListeners.delete(fn);
}

function emitBackgroundChange(): void {
  for (const fn of Array.from(bgListeners)) {
    try { fn(); } catch { /* a bad listener must not stop the rest */ }
  }
}

/**
 * The layer items for a config, from the installed list: every enabled background and playlist, combined in order (a
 * playlist contributes all of its items). A note when something enabled has gone missing.
 */
export function resolveItems(config: BgConfig, list: BackgroundList): { items: LayerItem[]; note: string | null } {
  if (config.enabled.length === 0) return { items: [], note: null };
  const items: LayerItem[] = [];
  let missing = 0;
  for (const ref of config.enabled) {
    if (ref.kind === 'backgrounds') {
      const row = list.backgrounds.find((b) => b.folder === ref.folder);
      if (row && row.media) items.push(toItem('backgrounds', row.folder, row.media));
      else missing += 1;
    } else {
      const row = list.playlists.find((p) => p.folder === ref.folder);
      if (row && row.items.length > 0) for (const m of row.items) items.push(toItem('playlists', row.folder, m));
      else if (!row) missing += 1;
    }
  }
  const note = items.length === 0 && missing > 0 ? "Those backgrounds aren't installed any more." : null;
  return { items, note };
}

function toItem(kind: 'backgrounds' | 'playlists', folder: string, m: { file: string; kind: 'image' | 'video'; poster?: string | null }): LayerItem {
  const base = videoBaseUrl();
  const url = m.kind === 'video' && base ? videoUrl(base, kind, folder, m.file) : mediaUrl(kind, folder, m.file);
  return { url, kind: m.kind, poster: m.poster ? mediaUrl(kind, folder, m.poster) : null };
}

/** Applies the saved settings to the app's one background layer. Returns a short note when something chosen is missing. */
export async function applyBackgroundSettings(raw: unknown, preloaded?: BackgroundList): Promise<string | null> {
  return applyConfig(configFromSettings(raw), preloaded);
}

/** Applies an already-validated config (the settings page does this on every change, before saving). */
export async function applyConfig(config: BgConfig, preloaded?: BackgroundList): Promise<string | null> {
  const mine = ++generation;
  if (!layer && typeof document !== 'undefined' && document.body) layer = new BackgroundLayer();
  if (!layer) return null;
  if (config.enabled.length === 0) {
    current = config;
    layer.apply(config, []);
    emitBackgroundChange();
    return null;
  }
  const list = preloaded || (await listBackgrounds());
  // A newer apply won while this one waited for the list: don't publish stale config either.
  if (mine !== generation) return null;
  current = config;
  const { items, note } = resolveItems(config, list);
  layer.apply(config, items);
  emitBackgroundChange();
  return note;
}

export function backgroundLayer(): BackgroundLayer | null {
  return layer;
}
