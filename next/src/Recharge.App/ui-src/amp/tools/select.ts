import { COURSE, courseHit, courses, courseScreen, parseCourseKey } from '../content/course.js';
import { highlightCells, outlineArea } from '../render.js';
import { contentOfLayer } from '../content/index.js';
import { CELL, cellKey, parseKey, type Cell } from '../core/types.js';
import { topAt } from './cells.js';
import type { Tool, ToolApi } from './types.js';
import { MARKER_KINDS, TRIGGERS } from '../content/triggers.js';
import { contentLayerOf } from '../core/layers.js';
import { UPGRADE_BOXES } from '../content/upgradeBoxes.js';
import { boxTiles, PHYSICS_BOXES, tileBoxAt } from '../content/physicsBoxes.js';

/** The eight drag handles of a trigger zone: sx / sy are -1 (left / bottom), 0 (middle) or 1 (right / top). */
export const ZONE_HANDLES: Array<{ sx: -1 | 0 | 1; sy: -1 | 0 | 1 }> = [
  { sx: -1, sy: 1 }, { sx: 0, sy: 1 }, { sx: 1, sy: 1 }, { sx: -1, sy: 0 }, { sx: 1, sy: 0 }, { sx: -1, sy: -1 }, { sx: 0, sy: -1 }, { sx: 1, sy: -1 },
];

/** A zone resized by a handle dragged to level point (lx, ly): it stays centred on its cell, so the far side follows; sizes snap to 16 units (none under 16). */
export function resizeZone(t: { w: number; h: number }, handle: { sx: number; sy: number }, cx: number, cy: number, lx: number, ly: number, fine = false): { w: number; h: number } {
  const snap = (half: number): number => Math.max(16, fine ? Math.round(half * 2) : Math.round((half * 2) / 16) * 16);
  return { w: handle.sx ? snap(Math.abs(lx - cx)) : t.w, h: handle.sy ? snap(Math.abs(ly - cy)) : t.h };
}

const HANDLE_RADIUS = 7;
const MARKER_RADIUS = 11;
/** How many cells a box-selection sweeps before it is ignored (keeps a zoomed-out drag from scanning the whole map). */
const BOX_CELL_CAP = 8000;

type Zone = { w: number; h: number; kind?: string; tx?: number; ty?: number };
let resizing: { layer: string; key: string; handle: { sx: number; sy: number } } | null = null;
/** Dragging the end marker of a teleport / respawn zone. */
let markering: { layer: string; key: string } | null = null;

/** The selected trigger zone, its stored value and its centre in level units, or null. */
function selectedZone(api: ToolApi): { layer: string; key: string; t: Zone; cx: number; cy: number } | null {
  const s = api.state.selection;
  if (!s || contentLayerOf(s.layer) !== TRIGGERS) return null;
  const t = api.map.get(s.layer, s.key) as Zone | undefined;
  if (!t || typeof t !== 'object') return null;
  const c = parseKey(s.key);
  return { layer: s.layer, key: s.key, t: { w: t.w ?? 256, h: t.h ?? 256, kind: t.kind, tx: t.tx, ty: t.ty }, cx: c.x * CELL + CELL / 2, cy: c.y * CELL + CELL / 2 };
}
const handleScreen = (api: ToolApi, z: { t: { w: number; h: number }; cx: number; cy: number }, hd: { sx: number; sy: number }): [number, number] => api.camera.toScreen(z.cx + (hd.sx * z.t.w) / 2, z.cy + (hd.sy * z.t.h) / 2);
const markerScreen = (api: ToolApi, z: { t: Zone; cx: number; cy: number }): [number, number] => api.camera.toScreen(z.cx + (z.t.tx ?? 0), z.cy + (z.t.ty ?? 0));
const isMarkerZone = (z: { t: Zone }): boolean => !!z.t.kind && MARKER_KINDS.has(z.t.kind);

/** Select a placed thing to edit its options in the Properties panel; Delete removes it. Drag a selected thing to move it. A course gate, reset, screen or spawn is selected the same way. */
let dragFrom: { layer: string; key: string; value: unknown; grab?: Cell; virtual?: boolean } | null = null;
/** Moving a whole box-selection together. */
let group: { grab: Cell; members: Array<{ layer: string; key: string; cell: Cell; value: unknown }> } | null = null;
/** The rubber band of a box-selection in progress. */
let box: { start: Cell; startS: [number, number]; now: Cell; nowS: [number, number] } | null = null;
let boxMoved = false;

const isCourse = (layer: string): boolean => layer === COURSE;
const idOf = (layer: string, key: string): string => layer + '\u0000' + key;

/** The cell a course entry stands on (its value), or null. */
const cellOfEntry = (v: unknown): Cell | null => (v && typeof v === 'object' && Number.isFinite((v as Cell).x) && Number.isFinite((v as Cell).y) ? (v as Cell) : null);

/** The whole current selection (primary + the box-selection rest), deduped, with each thing's cell and value. */
function selectedMembers(api: ToolApi): Array<{ layer: string; key: string; cell: Cell; value: unknown }> {
  const seen = new Set<string>(), out: Array<{ layer: string; key: string; cell: Cell; value: unknown }> = [];
  const add = (layer: string, key: string): void => {
    const id = idOf(layer, key);
    if (seen.has(id)) return;
    const value = api.map.get(layer, key);
    if (value === undefined) return;
    seen.add(id); out.push({ layer, key, cell: parseKey(key), value });
  };
  if (api.state.selection) add(api.state.selection.layer, api.state.selection.key);
  for (const m of api.state.multi ?? []) add(m.layer, m.key);
  return out;
}

/** Every distinct placed thing whose cell the box covers (the topmost per cell, like a click), capped so a huge sweep is skipped. */
function boxMembers(api: ToolApi, a: Cell, b: Cell): Array<{ layer: string; key: string }> {
  const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > BOX_CELL_CAP) return [];
  const seen = new Set<string>(), out: Array<{ layer: string; key: string }> = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const t = topAt(api, x, y);
    if (!t) continue;
    const id = idOf(t.layer, t.key);
    if (seen.has(id)) continue;
    seen.add(id); out.push({ layer: t.layer, key: t.key });
  }
  return out;
}

function finishBox(api: ToolApi): void {
  if (!box) return;
  const members = boxMembers(api, box.start, box.now);
  if (!members.length) { api.select(null); return; }
  const [first, ...rest] = members;
  api.select(first);                 // sets the primary (and clears multi)
  api.state.multi = rest;            // the rest of the box ride along for Move / Delete
}

export const select: Tool = {
  id: 'select', label: 'Select', hotkey: 'V', cursor: 'default', hint: 'Click a thing to edit it, or drag an empty space to box-select several. Drag to move, Delete removes. A teleport / respawn end drags by its circle.',
  down(api, p) {
    const z = selectedZone(api);
    if (z) {
      // the teleport / respawn end marker: grab its circle to move where the player lands
      if (isMarkerZone(z)) {
        const [mx, my] = markerScreen(api, z);
        if (Math.hypot(mx - p.sx, my - p.sy) <= MARKER_RADIUS) { markering = { layer: z.layer, key: z.key }; api.beginStroke(); return; }
      }
      const hit = ZONE_HANDLES.find((hd) => { const [hx, hy] = handleScreen(api, z, hd); return Math.hypot(hx - p.sx, hy - p.sy) <= HANDLE_RADIUS; });
      if (hit) { resizing = { layer: z.layer, key: z.key, handle: hit }; api.beginStroke(); return; }
    }
    const t = topAt(api, p.cell.x, p.cell.y);
    if (t) {
      // pressing on any member of a box-selection grabs the whole set to move it together
      if ((api.state.multi?.length ?? 0) > 0) {
        const members = selectedMembers(api);
        if (members.some((m) => m.layer === t.layer && m.key === t.key)) { group = { grab: p.cell, members }; api.redraw(); return; }
      }
      api.select({ layer: t.layer, key: t.key });
      dragFrom = { layer: t.layer, key: t.key, value: t.value, ...(t.content === UPGRADE_BOXES || t.content === PHYSICS_BOXES ? { grab: p.cell } : {}) };
    } else {
      // gates, resets, spawns and screens sit over the map: they are what is left under the pointer
      const g = courseHit(api.map, p.cell.x, p.cell.y);
      if (g) {
        const k = parseCourseKey(g.key);
        if (k && k.n >= 1) api.state.course = k.n;
        const stored = api.map.get(COURSE, g.key);
        if (stored !== undefined) { api.select({ layer: COURSE, key: g.key }); dragFrom = { layer: COURSE, key: g.key, value: stored, grab: p.cell }; }
        else {
          // a screen still at its default place: nothing to edit, but dragging it pins it where it lands
          const c = courses(api.map).find((x) => x.n === g.n), at = c && courseScreen(c);
          api.select(null);
          dragFrom = at ? { layer: COURSE, key: g.key, value: { x: Math.floor(at.x / CELL), y: Math.floor(at.y / CELL) }, grab: p.cell, virtual: true } : null;
        }
      } else {
        // empty space: begin a box-selection (a release without a drag just deselects)
        box = { start: p.cell, startS: [p.sx, p.sy], now: p.cell, nowS: [p.sx, p.sy] };
        boxMoved = false;
      }
    }
    api.redraw();
  },
  move(api, p, pressed) {
    if (pressed && markering) {
      const z = selectedZone(api);
      if (!z) return;
      const [lx, ly] = api.camera.toLevel(p.sx, p.sy);
      const snap = (v: number): number => (p.shift ? Math.round(v) : Math.round(v / 16) * 16);
      const tx = snap(lx - z.cx), ty = snap(ly - z.cy);
      if (tx !== (z.t.tx ?? 0) || ty !== (z.t.ty ?? 0)) { api.edit(z.layer, z.key, { ...(api.map.get(z.layer, z.key) as object), tx, ty }); api.redraw(); }
      return;
    }
    if (pressed && resizing) {
      const z = selectedZone(api);
      if (!z) return;
      const [lx, ly] = api.camera.toLevel(p.sx, p.sy);
      const size = resizeZone(z.t, resizing.handle, z.cx, z.cy, lx, ly, p.shift);
      if (size.w !== z.t.w || size.h !== z.t.h) { api.edit(z.layer, z.key, { ...(api.map.get(z.layer, z.key) as object), ...size }); api.redraw(); }
      return;
    }
    if (pressed && box) {
      box.now = p.cell; box.nowS = [p.sx, p.sy];
      if (Math.abs(p.sx - box.startS[0]) > 3 || Math.abs(p.sy - box.startS[1]) > 3) boxMoved = true;
      api.redraw();
      return;
    }
    if (pressed && group) {
      const dx = p.cell.x - group.grab.x, dy = p.cell.y - group.grab.y;
      if (dx === 0 && dy === 0) return;
      const moves = group.members.map((m) => ({ ...m, to: cellKey(m.cell.x + dx, m.cell.y + dy) }));
      const memberTargets = new Set(group.members.map((m) => idOf(m.layer, m.key)));
      // move only if nothing is in the way: no locked layer and no target cell held by a non-member
      for (const m of moves) {
        const layerId = m.layer.indexOf('@') < 0 ? 'main' : m.layer.slice(m.layer.indexOf('@') + 1);
        if (api.map.layerDefs.find((l) => l.id === layerId)?.locked) return;
        if (api.map.has(m.layer, m.to) && !memberTargets.has(idOf(m.layer, m.to))) return;
        if (contentLayerOf(m.layer) === PHYSICS_BOXES) {
          const at = parseKey(m.to);
          if (boxTiles(m.value).some(([x, y]) => {
            const hit = tileBoxAt(api.map, m.layer, at.x + x, at.y + y);
            return hit && !memberTargets.has(idOf(m.layer, hit.key));
          })) return;
        }
      }
      api.beginStroke();
      for (const m of moves) api.edit(m.layer, m.key, undefined);
      for (const m of moves) api.edit(m.layer, m.to, m.value);
      api.endStroke();
      group = { grab: p.cell, members: moves.map((m) => ({ layer: m.layer, key: m.to, cell: parseKey(m.to), value: m.value })) };
      const [first, ...rest] = group.members;
      api.state.selection = first ? { layer: first.layer, key: first.key } : null;
      api.state.multi = rest.map((m) => ({ layer: m.layer, key: m.key }));
      api.redraw();
      return;
    }
    if (!pressed || !dragFrom) return;
    if (isCourse(dragFrom.layer)) {
      // a course part keeps its key and moves its cell by how far the pointer has moved
      const from = cellOfEntry(dragFrom.value), grab = dragFrom.grab;
      if (!from || !grab) return;
      const to = { x: from.x + p.cell.x - grab.x, y: from.y + p.cell.y - grab.y };
      if (to.x === cellOfEntry(api.map.get(COURSE, dragFrom.key))?.x && to.y === cellOfEntry(api.map.get(COURSE, dragFrom.key))?.y) return;
      api.beginStroke();
      api.edit(COURSE, dragFrom.key, to);
      api.endStroke();
      if (dragFrom.virtual) api.select({ layer: COURSE, key: dragFrom.key });
      api.redraw();
      return;
    }
    const from = parseKey(dragFrom.key), grab = dragFrom.grab;
    const to = grab ? cellKey(from.x + p.cell.x - grab.x, from.y + p.cell.y - grab.y) : cellKey(p.cell.x, p.cell.y);
    if (to === dragFrom.key) return;
    const layerId = dragFrom.layer.indexOf('@') < 0 ? 'main' : dragFrom.layer.slice(dragFrom.layer.indexOf('@') + 1);
    const def = api.map.layerDefs.find((l) => l.id === layerId);
    if (def?.locked || api.map.has(dragFrom.layer, to)) return;
    if (contentLayerOf(dragFrom.layer) === PHYSICS_BOXES) {
      const at = parseKey(to), moving = dragFrom;
      if (boxTiles(moving.value).some(([x, y]) => {
        const hit = tileBoxAt(api.map, moving.layer, at.x + x, at.y + y);
        return hit && hit.key !== moving.key;
      })) return;
    }
    api.beginStroke();
    api.edit(dragFrom.layer, dragFrom.key, undefined);
    api.edit(dragFrom.layer, to, dragFrom.value);
    api.endStroke();
    dragFrom = { ...dragFrom, key: to, ...(grab ? { grab: p.cell } : {}) };
    api.select({ layer: dragFrom.layer, key: to });
    api.redraw();
  },
  up(api) {
    if (resizing) { resizing = null; api.endStroke(); }
    if (markering) { markering = null; api.endStroke(); }
    if (group) group = null;
    if (box) { if (boxMoved) finishBox(api); else api.select(null); box = null; boxMoved = false; }
    dragFrom = null;
    api.redraw();
  },
  overlay(api, ctx, hover) {
    const s = api.state.selection;
    // the box being dragged
    if (box && boxMoved) {
      const x = Math.min(box.startS[0], box.nowS[0]), y = Math.min(box.startS[1], box.nowS[1]);
      const w = Math.abs(box.nowS[0] - box.startS[0]), hh = Math.abs(box.nowS[1] - box.startS[1]);
      ctx.save();
      ctx.strokeStyle = 'rgba(65,248,141,0.9)'; ctx.fillStyle = 'rgba(65,248,141,0.12)';
      ctx.lineWidth = 1; ctx.setLineDash([5, 3]);
      ctx.fillRect(x, y, w, hh); ctx.strokeRect(x, y, w, hh);
      ctx.restore();
    }
    // the rest of a box-selection
    for (const m of api.state.multi ?? []) highlightCells(ctx, api.camera, [parseKey(m.key)], 'rgba(65,248,141,0.14)', 'rgba(65,248,141,0.7)');
    if (s && isCourse(s.layer)) {
      const c = cellOfEntry(api.map.get(COURSE, s.key));
      if (c) highlightCells(ctx, api.camera, [c], 'rgba(65,248,141,0.18)', 'rgba(65,248,141,0.9)');
    } else if (s) {
      const cell = parseKey(s.key);
      const bounds = contentOfLayer(s.layer)?.bounds?.(cell.x, cell.y, api.map.get(s.layer, s.key));
      if (bounds) outlineArea(ctx, api.camera, bounds, 'rgba(65,248,141,0.18)', 'rgba(65,248,141,0.9)');
      else highlightCells(ctx, api.camera, [cell], 'rgba(65,248,141,0.18)', 'rgba(65,248,141,0.9)');
      // a grab dot on a teleport / respawn end so it reads as draggable
      const z = selectedZone(api);
      if (z && isMarkerZone(z)) {
        const [mx, my] = markerScreen(api, z);
        ctx.save();
        ctx.fillStyle = 'rgba(65,248,141,0.9)'; ctx.strokeStyle = 'rgba(8,14,10,0.9)'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(mx, my, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.restore();
      }
    } else if (hover && !box) highlightCells(ctx, api.camera, [hover]);
  },
};
export const selectionExists = (api: { map: { has(l: string, k: string): boolean }; state: { selection: { layer: string; key: string } | null } }): boolean => !!api.state.selection && api.map.has(api.state.selection.layer, api.state.selection.key);
