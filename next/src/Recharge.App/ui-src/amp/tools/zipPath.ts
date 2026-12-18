/** Draw a straight leg, move any waypoint, or Shift-drag the end to add another leg. */
import { MOVERS, norm, segmentDistance, tileMoverAt, withRoute, type Mover, type PathPt } from '../content/mover.js';
import { CELL, cellKey, parseKey, type Cell } from '../core/types.js';
import { contentLayerOf, layerIdOf } from '../core/layers.js';
import { COLORS_ARROW, outlineDot } from '../render.js';
import type { PointerInfo, Tool, ToolApi } from './types.js';

let drag: { dl: string; key: string; original: Mover; path: PathPt[]; index: number; fresh: boolean; changed?: boolean } | null = null;
const points = (m: Mover): PathPt[] => m.path && m.path.length >= 2 ? m.path.map(([x, y]) => [x, y]) : [[0, 0], [m.dx, m.dy]];

function down(api: ToolApi, p: PointerInfo): void {
  const dl = api.layerFor(MOVERS);
  if (!dl) return;
  drag = null;
  const g = p.cell;
  const selected = api.state.selection;
  const data = [...api.map.layer(dl)];
  // Prefer the selected mover when several tracks overlap.
  data.sort(([a], [b]) => Number(b === selected?.key) - Number(a === selected?.key));
  for (const [key, value] of data) {
    const m = norm(value), path = points(m), o = parseKey(key);
    const index = path.findIndex(([x, y], i) => i > 0 && o.x + x === g.x && o.y + y === g.y);
    if (index < 0) continue;
    api.select({ layer: dl, key });
    if (p.ctrl && path.length <= 2) return;
    api.beginStroke();
    if (p.ctrl && path.length > 2) {
      path.splice(index, 1);
      api.edit(dl, key, withRoute(m, path));
      api.endStroke();
      api.redraw();
      return;
    }
    const append = p.shift && index === path.length - 1;
    if (append) path.push([...path[index]]);
    drag = { dl, key, original: m, path, index: append ? path.length - 1 : index, fresh: false };
    return;
  }
  if (p.ctrl) return;
  const tile = tileMoverAt(api.map, dl, g.x, g.y);
  if (tile) {
    api.select({ layer: dl, key: tile.key });
    api.beginStroke();
    drag = { dl, key: tile.key, original: tile.mover, path: points(tile.mover), index: 1, fresh: false };
    return;
  }
  // Insert a checkpoint along the selected track, or append one to its end.
  if (selected?.layer === dl) {
    const v = api.map.get(dl, selected.key);
    if (v !== undefined) {
      const m = norm(v), path = points(m), o = parseKey(selected.key), pt: PathPt = [g.x - o.x, g.y - o.y];
      let index = path.findIndex((b, i) => i > 0 && segmentDistance(pt, path[i - 1], b) <= 0.5);
      if (index < 0 && m.path && m.path.length >= 2) index = path.length;
      if (index >= 0) {
        path.splice(index, 0, pt);
        api.beginStroke();
        drag = { dl, key: selected.key, original: m, path, index, fresh: false, changed: true };
        api.edit(dl, selected.key, withRoute(m, path));
        api.redraw();
        return;
      }
    }
  }
  const key = cellKey(g.x, g.y), m = norm(api.state.draft);
  api.beginStroke();
  drag = { dl, key, original: m, path: [[0, 0], [0, 0]], index: 1, fresh: true };
  api.edit(dl, key, withRoute(m, drag.path));
  api.select({ layer: dl, key });
}

function move(api: ToolApi, p: PointerInfo, pressed: boolean): void {
  if (!pressed || !drag) return;
  const o = parseKey(drag.key), path = drag.path.slice();
  if (path[drag.index][0] === p.cell.x - o.x && path[drag.index][1] === p.cell.y - o.y) return;
  path[drag.index] = [p.cell.x - o.x, p.cell.y - o.y];
  api.edit(drag.dl, drag.key, withRoute(drag.original, path));
  drag.path = path;
  drag.changed = true;
  api.redraw();
}

function up(api: ToolApi): void {
  if (!drag) return;
  const path = drag.path.filter(([x, y], i, a) => i === 0 || x !== a[i - 1][0] || y !== a[i - 1][1]);
  if (path.length < 2) {
    api.edit(drag.dl, drag.key, drag.fresh ? undefined : drag.original);
    if (drag.fresh) api.select(null);
  }
  else if (drag.changed) api.edit(drag.dl, drag.key, withRoute(drag.original, path));
  drag = null;
  api.endStroke();
  api.redraw();
}

function overlay(api: ToolApi, ctx: CanvasRenderingContext2D, hover: Cell | null): void {
  const cam = api.camera, dl = api.layerFor(MOVERS);
  if (!dl) return;
  for (const [key, v] of api.map.layers[dl] ?? []) {
    const o = parseKey(key), m = norm(v), path = points(m);
    for (let i = 0; i < path.length; i++) {
      const [x, y] = path[i];
      const [sx, sy] = cam.toScreen((o.x + x + 0.5) * CELL, (o.y + y + 0.5) * CELL);
      const selected = api.state.selection?.key === key && api.state.selection.layer === dl;
      outlineDot(ctx, sx, sy, selected ? 6 : 4, i === 0 ? COLORS_ARROW.start : i === path.length - 1 ? COLORS_ARROW.end : '#ff9a3c');
    }
  }
  if (!hover) return;
  const [sx, sy] = cam.toScreen(hover.x * CELL, (hover.y + 1) * CELL), px = CELL * cam.zoom;
  ctx.strokeStyle = '#ff9a3c';
  ctx.lineWidth = 2;
  ctx.strokeRect(sx, sy, px, px);
}

export const zipPathTool: Tool = {
  id: 'zippath', label: 'Zip path', hotkey: 'C', cursor: 'crosshair',
  hint: 'Drag to create a route. With a checkpoint path selected, click empty space to append a checkpoint or click the track to insert one. Drag checkpoints to move them; Ctrl-click to remove them.',
  activate(api) {
    const sel = api.state.selection;
    if (sel && contentLayerOf(sel.layer) === MOVERS) api.setLayer(layerIdOf(sel.layer));
    if (api.state.content !== MOVERS) api.setBrush(MOVERS, 'zip');
  },
  down, move, up, overlay,
};
