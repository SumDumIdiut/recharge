/**
 * The base-game level as a read-only backdrop for OVERLAY maps. Overlay maps store only their edits
 * (erase/clone/hide/tile) against the real game level; in-game they paint the real tilemaps, so the
 * editor otherwise shows nothing underneath. basemap-v2.json is exported from the live game
 * (Recharge.Module.Maps/BaseLevelExport.cs) in this editor's own foreign shape, so fromMapJson reads it
 * with no special parser. Loaded once and cached for the session.
 */
import type { AmpMap } from './core/map.js';
import { fromMapJson } from './model.js';

// undefined = not attempted; null = attempted and failed (don't retry this session).
let cached: AmpMap | null | undefined;
let pending: Promise<AmpMap | null> | null = null;

export function loadBaseLevel(url?: string): Promise<AmpMap | null> {
  if (cached !== undefined) return Promise.resolve(cached);
  if (pending) return pending;
  pending = (async () => {
    try {
      // Resolve against THIS module's URL, not the page: the app's webview page base is not the ui root
      // (the legacy editor used the same import.meta.url trick for basemap.json).
      const target = url ?? new URL('basemap-v2.json', import.meta.url).href;
      const res = await fetch(target);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      cached = fromMapJson(await res.json());
    } catch (e) {
      console.warn('[amp] base-level backdrop failed to load:', e);
      cached = null;
    }
    pending = null;
    return cached;
  })();
  return pending;
}

/** A map is drawn over the base-level backdrop when its source file is an overlay (edits to the real game). */
export function isOverlayMap(map: AmpMap): boolean {
  return !!map.raw && (map.raw as { overlay?: unknown }).overlay === true;
}
