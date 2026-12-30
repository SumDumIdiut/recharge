/**
 * Moss: the level's own overgrowth, an autotiled overlay on the game's 64-unit moss grid (the original editor's moss tool). One 64x64 cell of
 * moss covers about 2x2 editor cells, is solid like ground, and is drawn over blocks and spikes. The sprite of a cell comes from its eight
 * neighbours through a rule table (autotilePick, as the game's own moss rule tile does it); the game does that itself, so a saved map only
 * lists where the moss is.
 *
 * A moss cell is stored under the editor cell its centre falls in (so every layer, bounds and cache routine that works in editor cells
 * keeps working); `mossCell` finds that cell from any editor cell the moss covers.
 */
import type { AmpMap } from '../core/map.js';
import { eachLayer, dataLayer } from '../core/layers.js';
import { CELL, cellKey, parseKey, type Cell, type Json } from '../core/types.js';
import { MOSS_SIZE, MOSS_TABLE, drawMossSprite } from '../moss-art.js';
import { autotilePick } from '../tiling.js';
import type { JsonSink } from './sink.js';
import { ampLayer, type Brush, type ContentType, type DrawEnv } from './types.js';
import { nativeMossLayers, nativeMossOrigin } from './nativeTiles.js';

export const MOSS = 'moss';

/** The game's moss grid in level units (the original's layerGrid('moss')): origin of cell (0, 0) and cell size. */
export const MOSS_GRID = { ox: -16184, oy: -3376, size: MOSS_SIZE };
/** The editor's level origin: a map cell row sits this far above the level's y (EditorOffsetY). */
export const LEVEL_OFFSET_Y = 9;
type MossOrigin = readonly [number, number];
const DEFAULT_ORIGIN: MossOrigin = [MOSS_GRID.ox, MOSS_GRID.oy - LEVEL_OFFSET_Y];
const originOf = (map?: AmpMap): MossOrigin => nativeMossOrigin(map?.raw ?? null) ?? DEFAULT_ORIGIN;

export interface MossGridCell { gx: number; gy: number }

/** The moss grid cell that covers the middle of editor cell (x, y) (original mossKeyAt). */
export function mossGridOf(x: number, y: number, origin = DEFAULT_ORIGIN): MossGridCell {
  return { gx: Math.floor((x * CELL + CELL / 2 - origin[0]) / MOSS_SIZE), gy: Math.floor((y * CELL + CELL / 2 - origin[1]) / MOSS_SIZE) };
}

/** The middle of a moss grid cell in the map's own units (y up), as the file stores it (original mossCenter, minus the level origin). */
export function mossCentre(gx: number, gy: number, origin = DEFAULT_ORIGIN): { x: number; y: number } {
  return { x: Math.round(origin[0] + (gx + 0.5) * MOSS_SIZE), y: Math.round(origin[1] + (gy + 0.5) * MOSS_SIZE) };
}

/** The editor cell a moss grid cell is stored under: the one its centre is in. */
export function mossStoreCell(gx: number, gy: number, origin = DEFAULT_ORIGIN): Cell {
  const c = mossCentre(gx, gy, origin);
  return { x: Math.floor(c.x / CELL), y: Math.floor(c.y / CELL) };
}

/** The editor cell that moss covering editor cell (x, y) is stored under. */
export function mossCell(x: number, y: number, map?: AmpMap): Cell {
  const origin = originOf(map), g = mossGridOf(x, y, origin);
  return mossStoreCell(g.gx, g.gy, origin);
}

/** The moss grid cell of a stored key. */
export function mossGridOfKey(key: string, origin = DEFAULT_ORIGIN): MossGridCell {
  const c = parseKey(key);
  return mossGridOf(c.x, c.y, origin);
}

/** The moss rectangle of a grid cell in map units, y up: where the hover and selection outline go (original mossRect). */
export function mossRect(gx: number, gy: number, origin = DEFAULT_ORIGIN): { x0: number; y0: number; x1: number; y1: number } {
  const x0 = origin[0] + gx * MOSS_SIZE, y0 = origin[1] + gy * MOSS_SIZE;
  return { x0, y0, x1: x0 + MOSS_SIZE, y1: y0 + MOSS_SIZE };
}

const hasMoss = (map: AmpMap, dl: string, gx: number, gy: number, origin: MossOrigin): boolean => {
  const c = mossStoreCell(gx, gy, origin);
  return map.has(dl, cellKey(c.x, c.y));
};

/** The sprite (number in art/moss.png) of a moss cell, from its neighbours in the same layer (original mossSprite). */
export function mossSprite(map: AmpMap, dl: string, gx: number, gy: number): number | null {
  const origin = originOf(map);
  return autotilePick(MOSS_TABLE, (x, y) => hasMoss(map, dl, x, y, origin), gx, gy);
}

/** Whether moss covers editor cell (x, y), in a layer that is part of the playfield (original mossCovers): moss is solid. */
export function mossCovers(map: AmpMap, x: number, y: number): boolean {
  const c = mossCell(x, y, map), key = cellKey(c.x, c.y);
  for (const { layer, data } of eachLayer(map, MOSS)) if (layer.role === 'main' && data.has(key)) return true;
  return false;
}

/**
 * Whether the moss under editor cell (x, y) is gone: the original used it for the level's own moss, which a map can erase cell by cell.
 * A map here has no level moss, so moss is only ever there or not.
 */
export function mossErased(map: AmpMap, x: number, y: number): boolean {
  return !mossCovers(map, x, y);
}

const brush: Brush = { id: 'moss', label: 'Moss', group: 'Overgrowth', thumb: { moss: true, color: '#3f5a3a' } };

export const moss: ContentType = {
  id: 'moss',
  label: 'Moss',
  layer: MOSS,
  roles: ['main', 'front'],
  exclusive: false,
  live: true,
  brushes: [brush],
  place: () => true,
  brushOf: (value) => (value === true ? { brush } : null),
  options: () => [],
  cellOf: mossCell,
  outline: (x, y, map) => { const origin = originOf(map), g = mossGridOf(x, y, origin); return mossRect(g.gx, g.gy, origin); },
  draw(env: DrawEnv, map: AmpMap, x, y, _value, sx, sy, size, dl) {
    const origin = originOf(map), g = mossGridOf(x, y, origin), c = mossCentre(g.gx, g.gy, origin), k = size / CELL, side = MOSS_SIZE * k;
    // the centre in map units -> pixels relative to the stored cell's own corner (y up -> y down)
    const px = sx + (c.x - x * CELL) * k - side / 2, py = sy + size - (c.y - y * CELL) * k - side / 2;
    const n = mossSprite(map, dl, g.gx, g.gy);
    if (n === null || !drawMossSprite(env.ctx, n, Math.round(px), Math.round(py), Math.round(side))) {
      env.ctx.fillStyle = '#3f5a3a';
      env.ctx.fillRect(px, py, side, side);
    }
  },
  toJson(map, sink: JsonSink) {
    const native = nativeMossOrigin(map.raw), origin = native ?? DEFAULT_ORIGIN;
    for (const { data } of eachLayer(map, MOSS)) {
      for (const key of [...data.keys()].sort()) {
        const g = mossGridOfKey(key, origin);
        if (native) { sink.tile('moss', 'Moss', g.gx, g.gy); continue; }
        const c = mossCentre(g.gx, g.gy, origin);
        // the game's moss tilemap is a rule tile: it only needs to know which of its cells are filled
        sink.objects.push({ type: 'tile', tilemap: 'moss', tileName: 'Moss', x: c.x, y: c.y, matrix: [1, 0, 0, 1], amp: true });
      }
    }
  },
  fromJson(json: Json, map: AmpMap) {
    const pairs = ampLayer(json, MOSS);
    if (pairs) { for (const [k, v] of pairs) if (v === true) map.layer(MOSS).set(k, true); return; }
    const origin = nativeMossOrigin(json);
    if (origin) {
      const data = map.layer(MOSS);
      for (const { runs } of nativeMossLayers(json)) for (let i = 0; i + 4 < runs.length; i += 5) {
        for (let n = 0; n < runs[i + 2]; n++) {
          const c = mossStoreCell(runs[i + 1] + n, runs[i], origin);
          data.set(cellKey(c.x, c.y), true);
        }
      }
    }
    // a map made elsewhere: its moss tiles, by position
    const group = (Array.isArray(json.groups) ? json.groups[0] : null) as { objects?: Array<Record<string, unknown>> } | null;
    const g = MOSS_GRID;
    for (const o of group?.objects || []) {
      if (!o || o.type !== 'tile' || o.tilemap !== 'moss' || typeof o.x !== 'number' || typeof o.y !== 'number') continue;
      const c = mossStoreCell(Math.floor((o.x - g.ox) / g.size), Math.floor((o.y + LEVEL_OFFSET_Y - g.oy) / g.size));
      map.layer(MOSS).set(cellKey(c.x, c.y), true);
    }
  },
};

export const mossLayerId = (layerId: string): string => dataLayer(MOSS, layerId);
