/** The cell edits the painting tools share. All of them respect the layer stack: hidden and locked layers are left alone. */
import { CONTENT, brushOf } from '../content/index.js';
import type { ContentType } from '../content/types.js';
import { COURSE } from '../content/course.js';
import { NATIVE_OBJECTS } from '../content/nativeObjects.js';
import { norm, tilesOf, type Mover } from '../content/mover.js';
import { boxTiles, fitsBox, PHYSICS_BOXES, tileBoxAt, type BoxSettings, type BoxTile } from '../content/physicsBoxes.js';
import { dataLayer } from '../core/layers.js';
import { cellKey, parseKey, type Cell } from '../core/types.js';
import type { ToolApi } from './types.js';

/** The cells a square brush covers around a cell. */
export function footprint(cell: Cell, size: number): Cell[] {
  const lo = -Math.floor((size - 1) / 2);
  const out: Cell[] = [];
  for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) out.push({ x: cell.x + lo + dx, y: cell.y + lo + dy });
  return out;
}

/** The brush's footprint size: kinds that are one thing per cell stay at one. */
export function brushSize(api: ToolApi): number {
  return api.state.content === 'blocks' ? api.state.size : 1;
}

/** Empty a cell in the active layer (so erasing respects the layer you are on, like painting does). Hidden or locked: nothing. */
export function clearCell(api: ToolApi, x: number, y: number): void {
  const key = cellKey(x, y);
  const active = api.map.layerDefs.find((l) => l.id === api.state.layer);
  for (const layer of active ? [active] : []) {
    if (!layer.visible || layer.locked) continue;
    for (const c of CONTENT) {
      if (c.layer === COURSE) continue;
      const dl = dataLayer(c.layer, layer.id);
      // a content type may erase more subtly than a whole cell clear (a mover keeps its shape minus one tile)
      const part = c.eraseAt?.(x, y, api.map, dl) ?? null;
      const at = part ? part.key : storeKey(c, x, y, key, api, dl);
      if (api.map.has(dl, at)) {
        api.edit(dl, at, part ? part.value : undefined);
        if (c.layer === NATIVE_OBJECTS) c.cleanup?.(api.map, (l, k, v) => api.edit(l, k, v));
      }
    }
  }
}

/** The key a content type stores the thing covering cell (x, y) under (bigger-than-a-cell things like moss store under one cell). */
function storeKey(c: ContentType, x: number, y: number, key: string, api: ToolApi, dl: string): string {
  const s = c.cellOf?.(x, y, api.map, dl);
  return s ? cellKey(s.x, s.y) : key;
}

/** Put the brush's draft in a cell, replacing the other exclusive things in that layer. */
export function putCell(api: ToolApi, x: number, y: number): void {
  const picked = brushOf({ content: api.state.content, brush: api.state.brush });
  if (!picked) return;
  const dl = api.layerFor(picked.content.id);
  if (!dl) return;
  if (picked.content.id === 'arrows') return; // an arrow is drawn along a drag (the arrow tool), not stamped
  if (picked.content.id === 'movers') { paintMoverTile(api, dl, x, y); return; } // a mover is painted as tiles: this adds one (or starts one)
  if (picked.content.id === PHYSICS_BOXES) { paintBoxTile(api, dl, x, y); return; }
  const key = storeKey(picked.content, x, y, cellKey(x, y), api, dl);
  if (picked.content.exclusive) {
    const layerId = dl.indexOf('@') < 0 ? 'main' : dl.slice(dl.indexOf('@') + 1);
    for (const c of CONTENT) {
      if (c.layer === COURSE || !c.exclusive || c === picked.content) continue;
      const other = dataLayer(c.layer, layerId);
      if (api.map.has(other, key)) {
        api.edit(other, key, undefined);
        if (c.layer === NATIVE_OBJECTS) c.cleanup?.(api.map, (l, k, v) => api.edit(l, k, v));
      }
    }
  }
  const draft = JSON.parse(JSON.stringify(api.state.draft ?? null));
  if (picked.content.copyForPlacement && api.map.has(dl, key)) return;
  api.edit(dl, key, picked.content.copyForPlacement ? picked.content.copyForPlacement(draft) : draft);
}

/** A shape is a single tile stamp. Physics boxes need all its tiles at once: the order
 * in which the outline or ellipse is enumerated may leave temporary disconnected pieces. */
export function putCells(api: ToolApi, cells: Cell[]): void {
  if (api.state.content !== PHYSICS_BOXES || api.state.brush !== 'physicsBox' || cells.length <= 1) {
    for (const c of cells) putCell(api, c.x, c.y);
    return;
  }
  const dl = api.layerFor(PHYSICS_BOXES);
  if (!dl) return;
  const origin = cells[0];
  if (!fitsBox(cells.map(({ x, y }) => [x - origin.x, y - origin.y]))) return;
  const available = cells.filter(({ x, y }) => !tileBoxAt(api.map, dl, x, y));
  if (!available.length) return;

  // Like the brush, extend a box that touches the stroke. Prefer overlap to adjacency;
  // preserve the settings and separate bodies of any other boxes already on the map.
  const requested = new Set(cells.map(({ x, y }) => cellKey(x, y)));
  const neighbours = new Set<string>();
  for (const { x, y } of cells) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) neighbours.add(cellKey(x + dx, y + dy));
  let grown: { key: string; value: BoxSettings; shape: BoxTile[]; added: BoxTile[]; distance: number } | null = null;
  for (const [key, raw] of api.map.layer(dl)) {
    const value = (raw ?? {}) as BoxSettings;
    const o = parseKey(key), previous = boxTiles(value);
    const keys = previous.map(([x, y]) => cellKey(o.x + x, o.y + y));
    const distance = keys.some(k => requested.has(k)) ? 0 : keys.some(k => neighbours.has(k)) ? 1 : Infinity;
    if (!Number.isFinite(distance) || (grown && distance >= grown.distance)) continue;
    const added = available.map(({ x, y }): BoxTile => [x - o.x, y - o.y]);
    const shape = [...previous, ...added];
    if (fitsBox(shape)) grown = { key, value, shape, added, distance };
  }
  if (grown) {
    writeBoxTiles(api, dl, grown.key, { ...grown.value, tiles: grown.shape }, grown.added);
    return;
  }
  // Anchor the new body to an occupied cell, including for hollow shapes and ellipses.
  const first = available[0];
  const shape = available.map(({ x, y }): BoxTile => [x - first.x, y - first.y]);
  const value = JSON.parse(JSON.stringify(api.state.draft ?? {})) as BoxSettings;
  writeBoxTiles(api, dl, cellKey(first.x, first.y), { ...value, tiles: shape }, shape);
}
/** Extend the nearest touching physics box without resetting its motion options. */
function paintBoxTile(api: ToolApi, dl: string, x: number, y: number): void {
  if (tileBoxAt(api.map, dl, x, y)) return;
  let grown: { key: string; value: BoxSettings; distance: number } | null = null;
  for (const [key, value] of api.map.layer(dl)) {
    const o = parseKey(key);
    const distance = Math.min(...boxTiles(value).map(([tx, ty]) => Math.max(Math.abs(o.x + tx - x), Math.abs(o.y + ty - y))));
    if (distance <= 1 && (!grown || distance < grown.distance)) grown = { key, value: (value ?? {}) as BoxSettings, distance };
  }
  const key = grown?.key ?? cellKey(x, y), origin = parseKey(key);
  const value = grown?.value ?? JSON.parse(JSON.stringify(api.state.draft ?? {})) as BoxSettings;
  const shape: BoxTile[] = grown ? [...boxTiles(value), [x - origin.x, y - origin.y]] : boxTiles(value);
  if (!fitsBox(shape)) return;
  const added: BoxTile[] = grown ? [[x - origin.x, y - origin.y]] : shape;
  writeBoxTiles(api, dl, key, grown ? { ...value, tiles: shape } : value, added);
}

/** Clear the cells covered by a new part of a box, then store the whole body in one edit. */
function writeBoxTiles(api: ToolApi, dl: string, key: string, value: BoxSettings, added: BoxTile[]): void {
  const origin = parseKey(key);
  const layerId = dl.indexOf('@') < 0 ? 'main' : dl.slice(dl.indexOf('@') + 1);
  for (const [tx, ty] of added) {
    if (tileBoxAt(api.map, dl, origin.x + tx, origin.y + ty)) return;
  }
  for (const [tx, ty] of added) {
    const cell = cellKey(origin.x + tx, origin.y + ty);
    for (const c of CONTENT) {
      if (c.layer === COURSE || c.layer === PHYSICS_BOXES || !c.exclusive) continue;
      const other = dataLayer(c.layer, layerId);
      if (api.map.has(other, cell)) {
        api.edit(other, cell, undefined);
        if (c.layer === NATIVE_OBJECTS) c.cleanup?.(api.map, (l, k, v) => api.edit(l, k, v));
      }
    }
  }
  api.edit(dl, key, value);
}
/** Painting a tile of the moving platform: onto a mover touching this cell it grows its shape; far from one it places a fresh mover. */
function paintMoverTile(api: ToolApi, dl: string, x: number, y: number): void {
  const fresh = JSON.parse(JSON.stringify(api.state.draft ?? null)) as Mover | null;
  if (!fresh || typeof fresh !== 'object') return;
  // a mover value already keyed here stays as it is (repainting a tile never resets its options)
  if (api.map.has(dl, cellKey(x, y))) return;
  // grows whichever mover's platform touches this cell (a neighbour in any of the 8 directions)
  let grown: { key: string; best: number } | null = null;
  for (const [k, v] of api.map.layer(dl)) {
    const m = norm(v);
    if (Array.isArray(m)) continue;
    const o = parseKey(k);
    const dist = Math.min(...tilesOf(m).map(([tx, ty]) => Math.max(Math.abs(o.x + tx - x), Math.abs(o.y + ty - y))));
    if (dist <= 1 && (!grown || dist < grown.best)) grown = { key: k, best: dist };
  }
  if (grown) {
    const m = api.map.get(dl, grown.key) as Mover;
    const o = parseKey(grown.key);
    const tiles = tilesOf(m);
    const dx = x - o.x, dy = y - o.y;
    if (!tiles.some(([tx, ty]) => tx === dx && ty === dy)) api.edit(dl, grown.key, { ...m, tiles: [...tiles, [dx, dy]] });
    return;
  }
  // fresh: the draft's look, size and timing, its shape as the draft's own tile set
  api.edit(dl, cellKey(x, y), fresh);
}

/** The cells on the straight line between two cells, both ends included. */
export function line(a: Cell, b: Cell): Cell[] {
  const out: Cell[] = [];
  let x = a.x, y = a.y;
  const dx = Math.abs(b.x - a.x), dy = -Math.abs(b.y - a.y), sx = a.x < b.x ? 1 : -1, sy = a.y < b.y ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    out.push({ x, y });
    if (x === b.x && y === b.y) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
  }
  return out;
}

/** The cells of the rectangle between two corner cells. */
export function rect(a: Cell, b: Cell): Cell[] {
  const out: Cell[] = [];
  for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++) for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++) out.push({ x, y });
  return out;
}

/** The border cells of the rectangle between two corners (a hollow frame). */
export function rectOutline(a: Cell, b: Cell): Cell[] {
  const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
  const out: Cell[] = [];
  for (let x = x0; x <= x1; x++) { out.push({ x, y: y0 }); if (y1 !== y0) out.push({ x, y: y1 }); }
  for (let y = y0 + 1; y < y1; y++) { out.push({ x: x0, y }); if (x1 !== x0) out.push({ x: x1, y }); }
  return out;
}

/** The cells of an ellipse fitted to the box between two corners: its outline, or filled. */
export function ellipse(a: Cell, b: Cell, filled = false): Cell[] {
  const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
  if (rx < 0.5 || ry < 0.5) return filled ? rect(a, b) : rectOutline(a, b);
  const seen = new Set<string>(), out: Cell[] = [];
  const add = (x: number, y: number): void => { const k = x + ',' + y; if (!seen.has(k)) { seen.add(k); out.push({ x, y }); } };
  for (let y = y0; y <= y1; y++) {
    const dy = (y - cy) / ry;
    if (Math.abs(dy) > 1) continue;
    const dx = rx * Math.sqrt(1 - dy * dy), xl = Math.round(cx - dx), xr = Math.round(cx + dx);
    if (filled) for (let x = xl; x <= xr; x++) add(x, y);
    else { add(xl, y); add(xr, y); }
  }
  if (!filled) for (let x = x0; x <= x1; x++) {
    const dx = (x - cx) / rx;
    if (Math.abs(dx) > 1) continue;
    const dy = ry * Math.sqrt(1 - dx * dx);
    add(x, Math.round(cy - dy)); add(x, Math.round(cy + dy));
  }
  return out;
}

/** Every occupied cell in the map (any content, any visible/hidden layer), as a de-duplicated list. */
export function occupiedCells(api: ToolApi): Cell[] {
  const seen = new Set<string>(), out: Cell[] = [];
  for (const layer of api.map.layerDefs) for (const c of CONTENT) {
    if (c.layer === COURSE) continue;
    const dl = dataLayer(c.layer, layer.id);
    for (const [k] of api.map.layer(dl)) { if (seen.has(k)) continue; seen.add(k); const o = parseKey(k); out.push({ x: o.x, y: o.y }); }
  }
  return out;
}

/** The topmost placed thing in a cell (layers top first), as a data layer id and value, or null. */
export function topAt(api: ToolApi, x: number, y: number, bigToo = true): { layer: string; key: string; value: unknown; content: string } | null {
  for (let i = api.map.layerDefs.length - 1; i >= 0; i--) {
    const layer = api.map.layerDefs[i];
    if (!layer.visible || layer.locked) continue; // a locked layer's things can't be selected, picked or moved
    for (let j = CONTENT.length - 1; j >= 0; j--) {
      const c = CONTENT[j];
      if (c.layer === COURSE || (c.cellOf && !bigToo)) continue;
      const dl = dataLayer(c.layer, layer.id);
      const key = storeKey(c, x, y, cellKey(x, y), api, dl);
      const v = api.map.get(dl, key);
      if (v !== undefined) return { layer: dl, key, value: v, content: c.id };
    }
  }
  return null;
}

/** What a cell holds, as one comparable string ("" for empty): the topmost thing. */
export function cellSignature(api: ToolApi, x: number, y: number): string {
  const t = topAt(api, x, y, false);
  return t ? t.layer + ':' + JSON.stringify(t.value) : '';
}
