/**
 * Moving platforms: the game's zip mover. A platform that rides from its start to an end point and back; it saves as a copy of the
 * level's zip mover (the same `clone` + `zip` object the old Amplifier wrote), which the game plays - it needs the map's
 * "zip movers" player rule, which the file sets for you. Anchor cell = the middle of the platform at its start.
 */
import type { AmpMap } from '../core/map.js';
import { eachLayer } from '../core/layers.js';
import { CELL, cellKey, parseKey, type Json } from '../core/types.js';
import { quarterTileName, resolveCell, tileSet, TILESETS } from '../tiling.js';
import { drawResolved } from '../tileart.js';
import type { JsonSink } from './sink.js';
import { motionNumber } from './physicsBoxes.js';
import { ampLayer, groupOption, numberOption, sectionOptions as group, type Brush, type ContentType, type DrawEnv, type OptionCtx, type OptionDef } from './types.js';

export const MOVERS = 'movers';

/** Where the game's zip mover lives in the level (copied from here) - the same source every map made by the old Amplifier names. */
export const ZIP_SOURCE = { path: 'Courses/course 10/DisableBits/ZipMover (5)', srcX: 32495.9, srcY: 6181.3 };

export interface ZipMomentumOptions {
  inheritPlayer?: boolean; inheritHorizontal?: number; inheritVertical?: number;
  inheritJump?: boolean; inheritWallJump?: boolean; inheritWalkOff?: boolean;
  launchPlayer?: boolean; playerImpactStrength?: number;
  inheritBox?: boolean; boxInheritStrength?: number; launchBox?: boolean; boxImpactStrength?: number;
}

export function zipMomentum(m: ZipMomentumOptions): ZipMomentumOptions {
  return {
    inheritPlayer: m.inheritPlayer !== false,
    inheritHorizontal: motionNumber(m.inheritHorizontal, 100, 0, 300),
    inheritVertical: motionNumber(m.inheritVertical, 100, 0, 300),
    inheritJump: m.inheritJump !== false, inheritWallJump: m.inheritWallJump !== false,
    inheritWalkOff: m.inheritWalkOff !== false,
    launchPlayer: m.launchPlayer === true, playerImpactStrength: motionNumber(m.playerImpactStrength, 100, 0, 300),
    inheritBox: m.inheritBox === true, boxInheritStrength: motionNumber(m.boxInheritStrength, 100, 0, 300),
    launchBox: m.launchBox === true, boxImpactStrength: motionNumber(m.boxImpactStrength, 100, 0, 300),
  };
}

export interface Mover extends ZipMomentumOptions {
  dx: number; dy: number; w: number; h: number;
  time: number; back: number; auto: boolean; boxStarts?: boolean; pause: number; pauseBack: number;
  look: string; group?: string;
  /** Route cells relative to the anchor, first = [0, 0], last = [dx, dy]. */
  path?: PathPt[]; smooth?: boolean;
  /** The platform's painted tiles, or the w x h rectangle when absent. */
  tiles?: PathPt[];
  /** Absent on legacy maps, whose original game motion is kept. */
  motion?: 'pingpong' | 'oneway' | 'loop';
  /** Restore the previous movement pattern when a closed loop is reopened. */
  openMotion?: 'pingpong' | 'oneway';
  activation?: 'auto' | 'player' | 'box' | 'either' | 'trigger' | 'occupied';
  /** Remember an explicit choice of type for vertical automatic platforms. */
  elevator?: boolean;
  matchReturn?: boolean; accelerate?: boolean; decelerate?: boolean; startProgress?: number;
  carryBoxes?: boolean; pushBoxes?: boolean; refreshAbilities?: boolean;
  obstruction?: 'stop' | 'reverse'; resetDeath?: boolean; resetCourse?: boolean;
  tilesetArt?: boolean;
}

export type PathPt = [number, number];

export const MOVER_DEFAULT: Mover = { dx: 8, dy: 0, w: 3, h: 3, time: 3, back: 1.75, auto: true, pause: 1, pauseBack: 0.5, look: 'zip' };
export const norm = (v: unknown): Mover => ({ ...MOVER_DEFAULT, ...((v as Partial<Mover>) || {}) });
export const activationOf = (m: Mover): NonNullable<Mover['activation']> => m.activation ?? (m.auto ? 'auto' : m.boxStarts ? 'either' : 'player');
export const configured = (m: Mover, patch: Partial<Mover> = {}): Mover => {
  const activation = patch.activation ?? activationOf(m);
  return { ...m, motion: m.motion ?? 'pingpong', activation, ...patch, auto: activation === 'auto', boxStarts: activation === 'box' || activation === 'either' };
};

/** The platform's tiles as offsets from the anchor, y up: the tiles you painted, or the w x h rectangle a rect mover implies (the anchor under the square's middle, down-left of centre for even widths, as the old box centring was). */
export function tilesOf(m: Mover): PathPt[] {
  if (m.tiles && m.tiles.length) return m.tiles;
  const loX = -Math.ceil((m.w - 1) / 2), loY = -Math.ceil((m.h - 1) / 2);
  const out: PathPt[] = [];
  for (let j = 0; j < m.h; j++) for (let i = 0; i < m.w; i++) out.push([loX + i, loY + j]);
  return out;
}

/** A mover's tile bounds as offsets from its anchor: from the lowest to the highest tile. */
export function tileBounds(m: Mover): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = 0, maxX = 0, minY = 0, maxY = 0;
  for (const [x, y] of tilesOf(m)) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

/** The waypoints of a drawn mover (relative cells). One point is not a drawn mover. */
export const isDrawn = (v: unknown): v is Mover =>
  !!v && typeof v === 'object' && Array.isArray((v as Mover).path) && (v as Mover).path!.length >= 2;

/** Catmull-Rom through the waypoints: a curve that passes through each of them, T = 0.5 (centripetal-ish, no loops on sharp corners). */
export function smoothPath(pts: PathPt[], samplesPerSegment = 8): PathPt[] {
  if (pts.length < 3) return pts;
  const at = (i: number): PathPt => pts[Math.max(0, Math.min(pts.length - 1, i))];
  const out: PathPt[] = [];
  for (let s = 0; s < pts.length - 1 - 0; s++) {
    const p0 = at(s - 1), p1 = at(s), p2 = at(s + 1), p3 = at(s + 2);
    for (let j = s === 0 ? 0 : 1; j <= samplesPerSegment; j++) {
      const t = j / samplesPerSegment, t2 = t * t, t3 = t2 * t;
      out.push([
        round(0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3)),
        round(0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)),
      ]);
    }
  }
  return out;
}

/** The route as one polyline of cells, closing the track for a continuous loop. */
export function routePoints(m: Mover): PathPt[] {
  const pts = m.smooth && isDrawn(m) ? smoothPath(m.path!) : (m.path && m.path.length >= 2 ? m.path : [[0, 0], [m.dx, m.dy]] as PathPt[]);
  return m.motion === 'loop' && (pts[pts.length - 1][0] !== 0 || pts[pts.length - 1][1] !== 0) ? [...pts, [0, 0]] : pts;
}

/** Cumulative length along the polyline, then the offset (dx, dy) at progress k (0..1) - what the sim, the playtest and the drawing all share. */
export function offsetAlong(m: Mover, k: number): PathPt {
  if (!m.path && m.motion !== 'loop') return [m.dx * k, m.dy * k];
  const pts = routePoints(m);
  if (!pts.length) return [m.dx * k, m.dy * k];
  if (k <= 0) return pts[0];
  if (k >= 1) return pts[pts.length - 1];
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += stepLen(pts[i - 1], pts[i]);
  let target = k * total, walked = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = stepLen(pts[i - 1], pts[i]);
    if (walked + seg >= target) {
      const f = seg > 0 ? (target - walked) / seg : 0;
      const x = pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, y = pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f;
      return m.motion ? [x, y] : [round(x), round(y)];
    }
    walked += seg;
  }
  return pts[pts.length - 1];
}

const stepLen = (a: PathPt, b: PathPt): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** The native zip mover sprite or a platform built from one of the game's tile sets. */
export const LOOKS = [{ value: 'zip', label: 'Zip mover' }, ...TILESETS.map((t) => ({ value: t.id, label: t.label + ' blocks' }))];

/** One full trip in seconds: wait, ride out, wait at the end, ride back. */
export const cycleSeconds = (m: Mover): number => m.pause + m.time + (m.motion === 'oneway' ? 0 : m.pauseBack) + (m.motion === 'oneway' || m.motion === 'loop' ? 0 : m.back);
export function distance(m: Mover): number {
  const pts = routePoints(m);
  return pts.slice(1).reduce((total, p, i) => total + stepLen(pts[i], p), 0);
}
/** The same optional acceleration/deceleration curve is evaluated in the game. */
export function ease(m: Mover, t: number): number {
  if (m.accelerate && m.decelerate) return t * t * (3 - 2 * t);
  if (m.accelerate) return t * t;
  if (m.decelerate) return 1 - (1 - t) * (1 - t);
  return t;
}
export function initialSeconds(m: Mover): number {
  const progress = Math.max(0, Math.min(1, (m.startProgress ?? 0) / 100));
  if (!progress) return 0;
  if (progress === 1) return m.pause + m.time;
  let lo = 0, hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (ease(m, mid) < progress) lo = mid; else hi = mid;
  }
  return m.pause + m.time * (lo + hi) / 2;
}

/** How far along its path (0 at the start, 1 at the end) a mover is `t` seconds into its trip. Pure; the simulation and the editor share it. */
export function progressAt(m: Mover, t: number): number {
  if (t < m.pause) return 0;
  t -= m.pause;
  if (t < m.time) return m.time > 0 ? ease(m, t / m.time) : 1;
  t -= m.time;
  if (t < m.pauseBack || m.motion === 'oneway' || m.motion === 'loop') return 1;
  t -= m.pauseBack;
  return t < m.back ? 1 - (m.back > 0 ? ease(m, t / m.back) : 1) : 0;
}

/** End a physics step at a corner before starting the next straight leg. */
export function limitStep(m: Mover, current: number, next: number): number {
  const crosses = (a: number, b: number, x: number) => (a < x - 0.00001 && b > x) || (a > x + 0.00001 && b < x);
  for (const boundary of [m.pause, m.pause + m.time, m.pause + m.time + m.pauseBack])
    if (crosses(current, next, boundary)) next = boundary;
  if (m.smooth) return next;
  const a = progressAt(m, current), b = progressAt(m, next), pts = routePoints(m), length = distance(m);
  if (length <= 0 || a === b) return next;
  let total = 0, target = b;
  for (let i = 1; i < pts.length - 1; i++) {
    total += stepLen(pts[i - 1], pts[i]);
    const ax = pts[i][0] - pts[i - 1][0], ay = pts[i][1] - pts[i - 1][1];
    const bx = pts[i + 1][0] - pts[i][0], by = pts[i + 1][1] - pts[i][1];
    if (Math.abs(ax * by - ay * bx) <= 0.000001 && ax * bx + ay * by > 0) continue;
    const corner = total / length;
    if (crosses(a, target, corner)) target = corner;
  }
  if (target === b) return next;
  let lo = 0, hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2, at = progressAt(m, current + (next - current) * mid);
    if ((at < target) === (a < b)) lo = mid; else hi = mid;
  }
  return current + (next - current) * (lo + hi) / 2;
}

/** Preserve both speeds when a creator edits the geometry. */
export function withRoute(m: Mover, path: PathPt[]): Mover {
  const last = path[path.length - 1];
  // A checkpoint path with just a start and end is still a checkpoint path.
  const next = { ...m, dx: last[0], dy: last[1], path: path.length > 2 || isDrawn(m) ? path : undefined, smooth: false };
  const old = distance(m), ratio = old > 0 ? distance(next) / old : 1;
  return { ...next, time: Math.max(0.05, round(m.time * ratio, 3)), back: Math.max(0.05, round(m.back * ratio, 3)) };
}

const round = (n: number, d = 2): number => Math.round(n * 10 ** d) / 10 ** d;

/** Changing the movement pattern can change the route length, so retain its speed. */
function changeMotion(m: Mover, motion: NonNullable<Mover['motion']>): Mover {
  const next = configured(m, { motion });
  const length = distance(m), ratio = length > 0 ? distance(next) / length : 1;
  return { ...next, time: m.time * ratio, back: m.back * ratio };
}

function closeLoop(m: Mover, closed: boolean): Mover {
  if ((m.motion === 'loop') === closed) return m;
  if (closed) return { ...changeMotion(m, 'loop'), openMotion: m.motion === 'oneway' ? 'oneway' : 'pingpong' };
  const { openMotion, ...next } = changeMotion(m, m.openMotion ?? 'pingpong');
  return next;
}

/** The zip sprite: 96 x 96 of three-band rows/columns (caps and rails at the border, the quilted core in the middle) meant to be 9-sliced as one connected texture. */
const ZIP_BORDER = 32; // one third: a tile takes exactly one third of the sprite

/** The platform's body. The zip look draws the sprite's thirds per tile, chosen from the tile's position in the shape, so the
 * platform reads as one connected sprite (caps at the ends, the core repeating between them) - and painting tiles anywhere extends it.
 * Tile-set looks stay the autotiled block they were. */
function body(env: DrawEnv, x: number, y: number, m: Mover, size: number, alpha: number): void {
  const ctx = env.ctx;
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * alpha;
  const tiles = tilesOf(m), { minX, maxX, minY, maxY } = tileBounds(m);
  const ts = m.look !== 'zip' ? tileSet(m.look) : null;
  const set = ts && ts.id === m.look ? ts : null; // an unknown look falls back to the zip art, like before
  const src = set ? null : env.atlas.source('obj_zipmover');
  if (set) {
    // a tile-set look: the autotiled block, one resolved cell per tile over the shape
    const has = (tx: number, ty: number): boolean => tiles.some(([a, b]) => a === tx && b === ty);
    for (const [tx, ty] of tiles) {
      const px = Math.round(x + (tx - minX) * size), py = Math.round(y + (maxY - ty) * size), s = Math.round(x + (tx - minX + 1) * size) - px;
      const r = resolveCell(set, (dx, dy) => has(tx + dx, ty + dy));
      drawResolved(env.atlas, ctx, r, px, py, s);
    }
  } else if (src) {
    // one connected texture: each tile takes the sprite's matching third, chosen by tile adjacency (like a 9-slice),
    // so caps land on the shape's edges and the quilted core fills runs in between - and a plain 3x3 is the sprite 1:1
    const gw = src.w / 3, gh = src.h / 3;
    const has = (tx: number, ty: number): boolean => tiles.some(([a, b]) => a === tx && b === ty);
    for (const [tx, ty] of tiles) {
      const px = Math.round(x + (tx - minX) * size), py = Math.round(y + (maxY - ty) * size), s = Math.round(x + (tx - minX + 1) * size) - px;
      const west = has(tx - 1, ty), east = has(tx + 1, ty), north = has(tx, ty + 1), south = has(tx, ty - 1);
      const cx3 = west && east ? 1 : west ? 2 : east ? 0 : 1; // column thirds: left cap, run, right cap, middle when alone
      const cy3 = north && south ? 1 : north ? 2 : south ? 0 : 1; // row thirds: top cap, run, bottom cap, middle when alone
      ctx.drawImage(src.img, src.x + cx3 * gw, src.y + cy3 * gh, gw, gh, px, py, s, s);
    }
  } else if (src) {
    for (const [tx, ty] of tiles) {
      const px = Math.round(x + (tx - minX) * size), py = Math.round(y + (maxY - ty) * size), s = Math.round(x + (tx - minX + 1) * size) - px;
      env.atlas.stretch(ctx, 'obj_zipmover', px, py, s, s);
    }
  } else {
    for (const [tx, ty] of tiles) {
      const px = Math.round(x + (tx - minX) * size), py = Math.round(y + (maxY - ty) * size), s = Math.round(x + (tx - minX + 1) * size) - px;
      ctx.fillStyle = '#8b8d86'; ctx.fillRect(px, py, s, s);
    }
  }
  ctx.globalAlpha = prev;
}

/** Draw a mover's platform with its top-left at (x, y) pixels - also how the playtest draws it in motion. */
export const drawMoverBody = body;

/** Reuse the same autotiler as the editor's platform body for in-game art. */
function platformArt(m: Mover): Json[] | undefined {
  const set = TILESETS.find(t => t.id === m.look);
  if (!set || (!m.motion && !m.tilesetArt)) return undefined;
  const tiles = tilesOf(m);
  const has = (x: number, y: number) => tiles.some(([a, b]) => a === x && b === y);
  return tiles.map(([x, y]) => {
    const r = resolveCell(set, (dx, dy) => has(x + dx, y + dy));
    const tile = 'tile' in r ? r.tile : quarterTileName(set.family, r.quarters);
    return { x: x * CELL, y: y * CELL, tilemap: set.tilemap, tileName: tile,
      ...('parts' in r ? { spriteFrom: { ref: r.base, base: r.base, pixels: r.parts } }
        : 'quarters' in r ? { spriteFrom: { ref: r.ref, quarters: r.quarters } } : {}) };
  });
}

/** The zip's route strip: the art's riveted rail edge repeated along the line - the game's own track look. */
function drawStrip(env: DrawEnv, x1: number, y1: number, x2: number, y2: number, size: number, alpha: number): void {
  const ctx = env.ctx;
  const src = env.atlas.source('obj_zipmover');
  if (!src) {
    ctx.strokeStyle = 'rgba(220,114,236,' + alpha + ')';
    ctx.lineWidth = Math.max(1, size / 12);
    ctx.setLineDash([size / 3, size / 4]);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.setLineDash([]);
    return;
  }
  const pw = 12 * (size / 32), ph = 8 * (size / 32); // each riveted band of the rail edge, scaled with the view
  const prev = ctx.globalAlpha;
  ctx.save();
  ctx.globalAlpha = prev * alpha;
  ctx.imageSmoothingEnabled = false;
  ctx.translate(x1, y1);
  ctx.rotate(Math.atan2(y2 - y1, x2 - x1));
  for (let t = pw / 2, len = Math.hypot(x2 - x1, y2 - y1) + pw / 2; t < len; t += pw) {
    ctx.drawImage(src.img, src.x + 42, src.y + src.h - 8, 12, 8, t - pw / 2, -ph / 2, pw, ph);
  }
  ctx.restore();
}

/** The zip track, tiling the game's own track sprite along the line (one 32px unit = one cell). */
function drawTrack(env: DrawEnv, x1: number, y1: number, x2: number, y2: number, size: number, alpha: number): void {
  const ctx = env.ctx;
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len < 0.5) return;
  const prev = ctx.globalAlpha;
  ctx.save();
  ctx.globalAlpha = prev * alpha;
  ctx.translate(x1, y1);
  ctx.rotate(Math.atan2(y2 - y1, x2 - x1));
  const src = env.atlas.source('obj_ziptrack');
  if (src) {
    ctx.imageSmoothingEnabled = false;
    const uw = src.w * (size / 32), uh = src.h * (size / 32);
    for (let t = 0; t < len; t += uw) {
      const w = Math.min(uw, len - t);
      ctx.drawImage(src.img, src.x, src.y, src.w * (w / uw), src.h, t, -uh / 2, w, uh);
    }
  } else {
    ctx.fillStyle = '#48586a';
    ctx.fillRect(0, -size * 0.1, len, size * 0.2);
  }
  ctx.restore();
  ctx.globalAlpha = prev;
}

/** The zip's drive mechanism as the prefab builds it: a mount circle at the centre and four gears one tile out (top/bottom/left/right). */
function drawMechanism(env: DrawEnv, cx: number, cy: number, size: number): void {
  drawCog(env, cx - size, cy, size * 0.9);
  drawCog(env, cx + size, cy, size * 0.9);
  drawCog(env, cx, cy - size, size * 0.9);
  drawCog(env, cx, cy + size, size * 0.9);
  drawPoint(env, cx, cy, size * 0.95);
}

/** The mount circle at a track end, the game's own track-point sprite. */
function drawPoint(env: DrawEnv, x: number, y: number, size: number, alpha = 1): void {
  const ctx = env.ctx;
  const d = size * 1.05;
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * alpha;
  const src = env.atlas.source('obj_zippoint');
  if (src) { ctx.imageSmoothingEnabled = false; ctx.drawImage(src.img, src.x, src.y, src.w, src.h, x - d / 2, y - d / 2, d, d); }
  else { ctx.fillStyle = 'rgba(140,140,150,' + alpha + ')'; ctx.beginPath(); ctx.arc(x, y, size * 0.36, 0, Math.PI * 2); ctx.fill(); }
  ctx.globalAlpha = prev;
}

/** The zip's cog node, drawn big like the game does: the mount the platform rides out to. */
function drawCog(env: DrawEnv, x: number, y: number, size: number, alpha = 1): void {
  const ctx = env.ctx;
  const cog = size * 1.05;
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * alpha;
  const src = env.atlas.source('obj_zipnode');
  if (src) {
    // the gear sprite, like the game: crop its own box inside the 96 x 96 so it fills the mount
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src.img, src.x + 25, src.y + 25, 48, 46, x - cog / 2, y - cog / 2, cog, cog);
  } else {
    ctx.fillStyle = 'rgba(160,160,160,' + alpha + ')';
    ctx.beginPath(); ctx.arc(x, y, size * 0.42, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = prev;
}

/** All types use the same brush and can be changed on an existing platform. */
const ZIP_BRUSH: Brush = { id: 'zip', label: 'Zip mover', group: 'Moving', thumb: { mover: MOVER_DEFAULT } };

function moverType(m: Mover): string {
  const activation = activationOf(m);
  return activation === 'auto' && m.elevator !== false && verticalRoute(m) ? 'elevator' : activation;
}

const verticalRoute = (m: Mover): boolean => distance(m) > 0 && routePoints(m).every(([x]) => x === 0);

function setType(m: Mover, type: string): Mover {
  if (type !== 'elevator') return configured(m, { activation: type as Mover['activation'], elevator: false });
  let next = m;
  if (!verticalRoute(m)) {
    const path = m.path ?? [[0, 0], [m.dx, m.dy]] as PathPt[];
    // Keep every checkpoint and its spacing when turning a route vertical.
    let length = 0;
    const sign = Math.sign(m.dy) || 1;
    const vertical = path.map((p, i): PathPt => {
      if (i) length += stepLen(path[i - 1], p);
      return [0, Math.round(length) * sign];
    });
    if (!length) vertical[vertical.length - 1] = [0, 8 * sign];
    next = withRoute(m, vertical);
  }
  return configured(next, { activation: 'auto', elevator: true, matchReturn: true, back: next.time });
}

function checkpointPath(m: Mover): Mover {
  return m.path && m.path.length >= 2 ? m : configured(m, { path: [[0, 0], [m.dx, m.dy]], smooth: false });
}

const move = (m: Mover, patch: Partial<Mover>): Mover => ({ ...m, ...patch });
const set = (key: keyof Mover, label: string, def: number, extra: Partial<OptionDef>): OptionDef => ({
  ...numberOption(key, label, def, extra),
  get: (v) => norm(v)[key] ?? def,
  set: (v, x) => move(norm(v), { [key]: Number(x) } as Partial<Mover>),
});

export const movers: ContentType = {
  id: 'movers',
  label: 'Moving platforms',
  layer: MOVERS,
  roles: ['main'],
  exclusive: false,
  live: true,
  brushes: [ZIP_BRUSH],
  place: () => configured(MOVER_DEFAULT),
  brushOf(value) {
    return value ? { brush: ZIP_BRUSH } : null;
  },
  options(value?: unknown, ctx?: OptionCtx): OptionDef[] {
    const m = norm(value), drawn = isDrawn(value), mode = m.motion ?? 'pingpong';
    const choose = (key: string, label: string, choices: Array<[string, string]>, get: OptionDef['get'], set: OptionDef['set'], hint?: string): OptionDef =>
      ({ key, label, type: 'select', choices: choices.map(([value, label]) => ({ value, label })), get, set, hint });
    const check = (key: keyof Mover, label: string, def: boolean, hint?: string): OptionDef => ({
      key, label, type: 'bool', hint, get: (v) => norm(v)[key] ?? def,
      set: (v, x) => configured(norm(v), { [key]: !!x }),
    });
    const momentumCheck = (key: keyof ZipMomentumOptions, label: string, def: boolean): OptionDef => ({
      ...check(key, label, def), set: (v, x) => move(norm(v), { [key]: !!x }),
    });
    const timing = (key: 'time' | 'back', label: string, speed: boolean): OptionDef => ({
      key: key + (speed ? 'Speed' : 'Time'), label, type: 'number', min: speed ? 0.1 : 0.05, max: speed ? 100 : 600,
      step: speed ? 0.5 : 0.25, unit: speed ? 'cells/s' : 's',
      get: (v) => { const p = norm(v); return round(speed ? distance(p) / Math.max(0.05, p[key]) : p[key], 3); },
      set: (v, x) => {
        const p = norm(v), seconds = Math.max(0.05, speed ? distance(p) / Number(x) : Number(x));
        return configured(p, { [key]: seconds, ...(key === 'time' && p.matchReturn ? { back: seconds } : {}) });
      },
    });
    const relocate = (v: unknown, x: number, y: number, c: OptionCtx, replacement: Mover = norm(v)) => {
      if (!c.layer || !c.key) return [];
      const key = cellKey(x, y);
      if (key === c.key) return [{ layer: c.layer, key, value: replacement }];
      if (c.map.get(c.layer, key) !== undefined) return [];
      return [{ layer: c.layer, key: c.key, value: undefined }, { layer: c.layer, key, value: replacement }];
    };
    const position = (axis: 'x' | 'y'): OptionDef => ({
      key: 'position' + axis, label: 'Position ' + axis.toUpperCase(), type: 'number', unit: 'cells', min: -100000, max: 100000,
      get: (_v, c) => c?.key ? parseKey(c.key)[axis] : 0, set: (v) => v,
      edits(v, x, c) { const p = parseKey(c.key!); return relocate(v, axis === 'x' ? Number(x) : p.x, axis === 'y' ? Number(x) : p.y, c); },
    });
    const reverse: OptionDef = {
      key: 'reverseRoute', label: 'Reverse start and end', type: 'button',
      hint: 'Move the platform to the end and reverse the order of its waypoints. The destination must be free.', get: () => '', set: (v) => v,
      edits(v, _x, c) {
        const p = norm(v), o = parseKey(c.key!);
        if (!p.dx && !p.dy && !p.path) return [];
        const x = Math.round(p.dx), y = Math.round(p.dy);
        const path = (p.path ?? [[0, 0], [p.dx, p.dy]] as PathPt[]).slice().reverse().map(([px, py], i): PathPt => i === 0 ? [0, 0] : [px - x, py - y]);
        const next = { ...p, dx: -x, dy: -y, path: p.path ? path : undefined };
        return relocate(v, o.x + x, o.y + y, c, next);
      },
    };
    return [
      ...group('Platform', [
        choose('type', 'Type', [['auto', 'Automatic'], ['elevator', 'Elevator'], ['player', 'Touch activated'], ['box', 'Box activated'],
          ['either', 'Player or box'], ['trigger', 'Trigger activated'], ['occupied', 'While occupied']],
          (v) => moverType(norm(v)), (v, x) => setType(norm(v), String(x)),
          'Elevator turns the route vertical and matches the return speed. Other types set how the platform starts.'),
        { ...groupOption(), hint: 'Use the same group name on a Start zip mover trigger to activate this mover. Show, hide and move triggers also use this name.' },
        { key: 'look', label: 'Appearance', type: 'select', choices: LOOKS, get: (v) => norm(v).look, set: (v, x) => move(norm(v), { look: String(x), tilesetArt: true }) },
        ...(ctx?.key ? [position('x'), position('y')] : []),
        { key: 'tiles', label: 'Painted tiles', type: 'readout', get: (v) => tilesOf(norm(v)).length, set: (v) => v, hint: 'Paint or erase tiles on the platform to change its shape.' },
      ]),
      ...group('Path', [
        { ...choose('pathType', 'Path type', [['straight', 'Straight'], ['checkpoints', 'Checkpoint path']],
          (v) => isDrawn(v) ? 'checkpoints' : 'straight', (v, x) => {
            const p = norm(v);
            if (x === 'checkpoints') return checkpointPath(p);
            if (!isDrawn(v)) return p;
            const end: PathPt = p.dx || p.dy ? [p.dx, p.dy] : p.path!.find(([px, py]) => px || py) ?? [8, 0];
            return { ...withRoute(p, [[0, 0], end]), path: undefined };
          }, 'A checkpoint path follows the waypoints you place on the map.'), tool: (x) => x === 'checkpoints' ? 'zippath' : undefined },
        { key: 'editCheckpoints', label: 'Edit checkpoint path (C)', type: 'button', tool: 'zippath',
          hint: 'Click empty space to add a checkpoint, drag its handle to move it, or Ctrl-click to remove it.',
          get: () => '', set: (v) => checkpointPath(norm(v)) },
        ...(drawn ? [{ key: 'checkpointCount', label: 'Checkpoints', type: 'readout' as const, get: (v: unknown) => norm(v).path?.length ?? 2, set: (v: unknown) => v }] : []),
        ...(drawn ? [] : [
          choose('dir', 'Direction', [['horizontal', 'Horizontal'], ['vertical', 'Vertical'], ['diagonal', 'Diagonal']],
            (v) => { const p = norm(v); return p.dy === 0 ? 'horizontal' : p.dx === 0 ? 'vertical' : 'diagonal'; },
            (v, x) => {
              const p = norm(v), d = Math.max(1, Math.round(Math.hypot(p.dx, p.dy)));
              const sx = Math.sign(p.dx) || 1, sy = Math.sign(p.dy) || 1;
              const diag = Math.max(1, Math.round(d / Math.SQRT2));
              const end: PathPt = x === 'horizontal' ? [sx * d, 0] : x === 'vertical' ? [0, sy * d] : [sx * diag, sy * diag];
              return withRoute(p, [[0, 0], end]);
            }),
          { ...set('dx', 'End offset X', MOVER_DEFAULT.dx, { min: -400, max: 400, step: 1, unit: 'cells' }), set: (v, x) => withRoute(norm(v), [[0, 0], [Number(x), norm(v).dy]]) },
          { ...set('dy', 'End offset Y', MOVER_DEFAULT.dy, { min: -400, max: 400, step: 1, unit: 'cells' }), set: (v, y) => withRoute(norm(v), [[0, 0], [norm(v).dx, Number(y)]]) },
        ]),
        { key: 'length', label: 'Length', type: 'readout', get: (v) => round(distance(norm(v))) + ' cells', set: (v) => v },
        { key: 'closedLoop', label: 'Closed loop', type: 'bool',
          hint: 'Connect the last checkpoint directly to the start. The platform follows the closed route instead of reversing at the end.',
          get: (v) => norm(v).motion === 'loop', set: (v, x) => closeLoop(norm(v), !!x) },
        ...(ctx?.key ? [reverse] : []),
        ...(mode === 'loop' ? [] : [choose('motion', 'Movement', [['pingpong', 'Back and forth'], ['oneway', 'One way']],
          (v) => norm(v).motion ?? 'pingpong', (v, x) => changeMotion(norm(v), x as 'pingpong' | 'oneway'))]),
      ]),
      ...group('Speed and timing', [
        timing('time', mode === 'loop' ? 'Loop speed' : 'Forward speed', true), timing('time', mode === 'loop' ? 'Lap time' : 'Travel time', false),
        ...(mode === 'pingpong' ? [
          { ...check('matchReturn', 'Match return speed', false), set: (v, x) => configured(norm(v), { matchReturn: !!x, ...(x ? { back: norm(v).time } : {}) }) },
          ...(m.matchReturn ? [] : [timing('back', 'Return speed', true), timing('back', 'Return time', false)]),
        ] : []),
        { ...set('pause', 'Start delay', MOVER_DEFAULT.pause, { min: 0, max: 30, step: 0.25, unit: 's' }), set: (v, x) => configured(norm(v), { pause: Number(x) }) },
        ...(mode !== 'oneway' ? [{ ...set('pauseBack', 'End delay', MOVER_DEFAULT.pauseBack, { min: 0, max: 30, step: 0.25, unit: 's' }), set: (v: unknown, x: unknown) => configured(norm(v), { pauseBack: Number(x) }) }] : []),
        check('accelerate', 'Gradual acceleration', false), check('decelerate', 'Gradual deceleration', false),
        { ...numberOption('startProgress', 'Starting position', 0, { min: 0, max: 100, unit: '%' }), set: (v, x) => configured(norm(v), { startProgress: Number(x) }) },
      ]),
      ...group('Physics', [
        check('carryBoxes', 'Carry boxes', true, 'If off, a box resting on top obstructs the mover.'),
        check('pushBoxes', 'Push boxes', true, 'If off, a box in its path obstructs the mover.'),
        check('refreshAbilities', 'Refresh player abilities', true),
        choose('obstruction', 'Box obstruction', [['stop', 'Wait until clear'], ['reverse', 'Reverse direction']],
          v => norm(v).obstruction ?? 'stop', (v, x) => configured(norm(v), { obstruction: x as Mover['obstruction'] })),
      ]),
      ...group('Player momentum', [
        momentumCheck('inheritPlayer', 'Inherit momentum', true),
        set('inheritHorizontal', 'Horizontal inheritance', 100, { min: 0, max: 300, step: 10, unit: '%', hint: '100% uses the game’s normal horizontal momentum transfer.' }),
        set('inheritVertical', 'Vertical inheritance', 100, { min: 0, max: 300, step: 10, unit: '%', hint: '100% uses the game’s normal vertical momentum transfer.' }),
        momentumCheck('inheritJump', 'On jump', true),
        momentumCheck('inheritWallJump', 'On wall jump', true),
        momentumCheck('inheritWalkOff', 'On leaving platform', true),
        momentumCheck('launchPlayer', 'Launch on impact', false),
        set('playerImpactStrength', 'Impact strength', 100, { min: 0, max: 300, step: 10, unit: '%' }),
      ]),
      ...group('Box momentum', [
        momentumCheck('inheritBox', 'Inherit when leaving platform', false),
        set('boxInheritStrength', 'Inheritance strength', 100, { min: 0, max: 300, step: 10, unit: '%' }),
        momentumCheck('launchBox', 'Launch on impact', false),
        set('boxImpactStrength', 'Impact strength', 100, { min: 0, max: 300, step: 10, unit: '%' }),
      ]),
      ...group('Advanced', [check('resetDeath', 'Reset on death', false), check('resetCourse', 'Reset on course restart', false)]),
    ];
  },
  draw(env: DrawEnv, _map, _x, _y, value, sx, sy, size) {
    const m = norm(value);
    const ctx = env.ctx;
    // the platform is centred on its anchor cell: its tiles sit around it (body and box agree through tileBounds)
    const cx = sx + size / 2, cy = sy + size / 2;
    const b = tileBounds(m);
    const x0 = cx + b.minX * size - size / 2, y0 = cy - (b.maxY + 0.5) * size;
    ctx.save();
    if (isDrawn(value) || m.motion === 'loop') {
      // the game's beam track along the drawn route (segment by segment), the ghost platform, the mount cog at the end
      const pts = routePoints(m);
      for (let i = 1; i < pts.length; i++) drawTrack(env, cx + pts[i - 1][0] * size, cy - pts[i - 1][1] * size, cx + pts[i][0] * size, cy - pts[i][1] * size, size, 1);
      body(env, x0 + m.dx * size, y0 - m.dy * size, m, size, 0.3);
      const last = pts[pts.length - 1];
      drawPoint(env, cx + last[0] * size, cy - last[1] * size, size);
    } else {
      // the game's beam track from the platform to the end, the ghost platform, the mount point at the end
      const ex = cx + m.dx * size, ey = cy - m.dy * size;
      drawTrack(env, cx, cy, ex, ey, size, 1);
      body(env, x0 + m.dx * size, y0 - m.dy * size, m, size, 0.3);
      drawPoint(env, ex, ey, size);
    }
    ctx.restore();
    if (m.motion && m.startProgress) {
      const [ix, iy] = offsetAlong(m, m.startProgress / 100);
      body(env, x0 + ix * size, y0 - iy * size, m, size, 0.45);
    }
    body(env, x0, y0, m, size, 1);
    drawMechanism(env, cx, cy, size); // the drive mechanism (centre mount + four gears), like the prefab
    ctx.strokeStyle = m.auto ? '#dc72ec' : '#ffd24a';
    ctx.lineWidth = Math.max(1, size / 16);
    ctx.strokeRect(x0, y0, (b.maxX - b.minX + 1) * size, (b.maxY - b.minY + 1) * size);
  },
  toJson(map, sink: JsonSink) {
    for (const { data } of eachLayer(map, MOVERS)) {
      for (const [key, value] of [...data].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        const m = norm(value);
        const c = parseKey(key);
        const drawn = isDrawn(m);
        const bounds = tileBounds(m);
        const tiles = tilesOf(m);
      const art = platformArt(m);
        sink.objects.push({
          type: 'clone', ...ZIP_SOURCE, x: c.x * CELL + CELL / 2, y: c.y * CELL + CELL / 2, order: 0,
          zip: {
            // a drawn mover carries its route (level units) and its corner/curve choice; end mirrors the route's end so older
            // loaders (and the fallback) move the platform straight the same way
            ...(drawn ? { path: m.path!.map(([px, py]) => [px * CELL, py * CELL]), smooth: m.smooth !== false } : {}),
            end: drawn ? [m.path![m.path!.length - 1][0] * CELL, m.path![m.path!.length - 1][1] * CELL] : [m.dx * CELL, m.dy * CELL],
            time: m.time, backTime: m.back, size: [(bounds.maxX - bounds.minX + 1) * CELL, (bounds.maxY - bounds.minY + 1) * CELL],
            // one rectangle per platform tile, from the anchor out (the loader hangs a sprite slice + collider per tile)
            rects: tiles.map(([tx, ty]) => [tx * CELL, ty * CELL, CELL, CELL]),
            ...(m.auto ? { auto: true, pauseMove: m.pause, pauseReturn: m.pauseBack } : {}),
            ...(!m.auto && m.boxStarts === true ? { boxStarts: true, pauseMove: m.pause } : {}),
            ...(m.motion ? {
              control: {
                motion: m.motion, activation: activationOf(m), startProgress: m.startProgress ?? 0,
                accelerate: !!m.accelerate, decelerate: !!m.decelerate,
                carryBoxes: m.carryBoxes !== false, pushBoxes: m.pushBoxes !== false,
                refreshAbilities: m.refreshAbilities !== false, obstruction: m.obstruction ?? 'stop',
                resetDeath: !!m.resetDeath, resetCourse: !!m.resetCourse,
              },
              pauseMove: m.pause, pauseReturn: m.pauseBack,
            } : {}),
            momentum: zipMomentum(m),
            ...(art ? { art } : {}),
          },
          ...(m.group ? { group: m.group } : {}),
          amp: true,
        });
        // the player rule that makes zip movers work
        sink.player.zipMovers = true;
      }
    }
  },
  fromJson(json: Json, map: AmpMap) {
    const pairs = ampLayer(json, MOVERS);
    if (pairs) for (const [k, v] of pairs) if (v && typeof v === 'object') map.layer(MOVERS).set(k, v);
  },
  /** A mover is hit anywhere along its platform or (a drawn one) its route, so erasing and picking find its anchor that way. */
  cellOf(x, y, map, dl) {
    if (!map || !dl) return null;
    const tile = tileMoverAt(map, dl, x, y);
    if (tile) return parseKey(tile.key);
    return moverAt(map, dl, x, y);
  },
  /** Erasing one tile shortens the platform; erasing its anchor (or a drawn route) removes the whole mover. */
  eraseAt(x, y, map, dl) {
    if (!map || !dl) return null;
    const tile = tileMoverAt(map, dl, x, y);
    if (!tile) return null;
    const o = parseKey(tile.key);
    if (o.x === x && o.y === y) return { key: tile.key, value: undefined };
    const rest = tilesOf(tile.mover).filter(([a, b]) => o.x + a !== x || o.y + b !== y);
    if (!rest.length) return { key: tile.key, value: undefined };
    return { key: tile.key, value: { ...tile.mover, tiles: rest } };
  },
};

/** A mover's platform and its end position as boxes in level units (for the simulation): start, end - the tiles' bounds. */
export function moverBoxes(key: string, value: unknown): { start: { x: number; y: number; w: number; h: number }; end: { x: number; y: number; w: number; h: number } } {
  const m = norm(value);
  const c = parseKey(key);
  const { minX, maxX, minY, maxY } = tileBounds(m);
  const x = (c.x + minX) * CELL, y = (c.y + minY) * CELL, w = (maxX - minX + 1) * CELL, h = (maxY - minY + 1) * CELL;
  return { start: { x, y, w, h }, end: { x: x + m.dx * CELL, y: y + m.dy * CELL, w, h } };
}

/** The mover whose platform tile is this cell (its key is the anchor), or null: what painting a tile onto a mover extends. */
export function tileMoverAt(map: AmpMap, dl: string, x: number, y: number): { key: string; mover: Mover } | null {
  const data = map.layers[dl];
  if (!data) return null;
  for (const [key, v] of data) {
    const m = norm(v);
    if (typeof m !== 'object' || Array.isArray(v)) continue;
    const o = parseKey(key);
    if (tilesOf(m).some(([tx, ty]) => o.x + tx === x && o.y + ty === y)) return { key, mover: m };
  }
  return null;
}

/** The drawn mover whose route is closest to this cell (within half a cell of the curve), i.e. its anchor - null otherwise. */
export function moverAt(map: AmpMap, dl: string, x: number, y: number): { x: number; y: number } | null {
  let best: { key: string; dist: number } | null = null;
  const data = map.layers[dl];
  if (!data) return null;
  for (const [key, v] of data) {
    if (!isDrawn(v)) continue;
    const o = parseKey(key);
    const pts = routePoints(v);
    for (let i = 1; i < pts.length; i++) {
      const d = segmentDistance([x - o.x, y - o.y], pts[i - 1], pts[i]);
      if (d <= 0.5 && (!best || d < best.dist)) best = { key, dist: d };
    }
  }
  return best ? parseKey(best.key) : null;
}

/** Closest distance to a route segment, including its endpoints. */
export function segmentDistance(p: PathPt, a: PathPt, b: PathPt): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy;
  const t = length > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
