import type { BoxMotionOptions, BoxTile } from '../content/physicsBoxes.js';
import { CELL, cellKey } from '../core/types.js';
import { BASE_PHYSICS } from './physics.js';
import type { Box } from './step.js';

export type PhysicsBoxSpawn = Box & BoxMotionOptions & { group?: string };
export interface PhysicsBox extends Box {
  spawn: PhysicsBoxSpawn; vx: number; vy: number; launched: boolean;
  carrier?: number; carryVx?: number; carryVy?: number; carrierMoved?: boolean;
  zipImpact?: number; playerImpact?: boolean;
}
type Blocked = (box: Box) => boolean;

// Convert the loader's units per second to the playtest's units per frame.
const PUSH_SPEED = 210 / 60;
const DASH_SPEED = 1650 / 60;
const DASH_LIFT = 285 / 60;

const rectangleOverlaps = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const rectangleCache = new WeakMap<readonly BoxTile[], Box[]>();
/** Use the same rectangular cover as the loader, cached for each immutable painted shape. */
function tileRectangles(tiles: readonly BoxTile[]): Box[] {
  const cached = rectangleCache.get(tiles);
  if (cached) return cached;
  const remaining = new Set(tiles.map(([x, y]) => cellKey(x, y)));
  const parts: Box[] = [];
  for (const [x, y] of [...tiles].sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
    if (!remaining.has(cellKey(x, y))) continue;
    let w = 1, h = 1;
    while (remaining.has(cellKey(x + w, y))) w++;
    while (Array.from({ length: w }, (_, col) => remaining.has(cellKey(x + col, y + h))).every(Boolean)) h++;
    parts.push({ x: x * CELL, y: y * CELL, w: w * CELL, h: h * CELL });
    for (let row = 0; row < h; row++) for (let col = 0; col < w; col++) remaining.delete(cellKey(x + col, y + row));
  }
  rectangleCache.set(tiles, parts);
  return parts;
}
/** Ordinary boxes keep their single rectangle; painted boxes collide only at occupied cells. */
export const boxRects = (box: Box): Box[] => box.tiles?.length
  ? tileRectangles(box.tiles).map(part => ({ ...part, x: box.x + part.x, y: box.y + part.y })) : [box];
export const overlaps = (a: Box, b: Box): boolean => rectangleOverlaps(a, b) && (!a.tiles && !b.tiles ||
  boxRects(a).some(part => boxRects(b).some(other => rectangleOverlaps(part, other))));
export const touches = (a: Box, b: Box): boolean => boxRects(a).some(part => overlaps({ x: part.x - 0.2, y: part.y - 0.2, w: part.w + 0.4, h: part.h + 0.4 }, b));

/** Find the contact point in short steps so a fast fall or dash cannot cross a collider. */
function slide(box: PhysicsBox, axis: 'x' | 'y', delta: number, blocked: Blocked): boolean {
  if (delta === 0) return false;
  const steps = Math.ceil(Math.abs(delta) / 8);
  const amount = delta / steps;
  for (let i = 0; i < steps; i++) {
    const start = box[axis];
    box[axis] += amount;
    if (!blocked(box)) continue;
    let lo = 0, hi = 1;
    for (let j = 0; j < 12; j++) {
      const mid = (lo + hi) / 2;
      box[axis] = start + amount * mid;
      if (blocked(box)) hi = mid;
      else lo = mid;
    }
    box[axis] = start + amount * lo;
    return true;
  }
  return false;
}

/** A run owns its boxes; the map's placements and the previous frame stay untouched. */
export function boxStates(spawns: readonly PhysicsBoxSpawn[], previous: readonly PhysicsBox[], continuingDash: boolean, restarting = false): PhysicsBox[] {
  return spawns.map((spawn, i): PhysicsBox => previous[i]?.spawn === spawn && !(restarting && spawn.respawnOnRestart === true)
    ? { ...previous[i], carrierMoved: false, launched: continuingDash && previous[i].launched }
    : { ...spawn, spawn, vx: 0, vy: 0, launched: false });
}

export function stepBoxes(boxes: readonly PhysicsBox[], blocked: Blocked, player: Box, timeScale: number,
  impactPlayer?: (axis: 'x' | 'y', velocity: number) => void, playerOnGround = false): void {
  // Settle lower boxes before the boxes resting on them.
  for (const box of [...boxes].sort((a, b) => a.y - b.y)) {
    if (!touches(box, player)) box.playerImpact = false;
    const advance = (axis: 'x' | 'y', speed: 'vx' | 'vy'): void => {
      const incoming = box[speed];
      let other: PhysicsBox | undefined, hitPlayer = false;
      const hits = (b: Box): boolean => {
        if (boxRects(b).some(blocked)) return true;
        if (overlaps(b, player)) { hitPlayer = true; return true; }
        const hit = boxes.find(o => o !== box && overlaps(b, o));
        if (hit) other = hit;
        return !!hit;
      };
      if (!slide(box, axis, incoming * timeScale, hits)) return;
      const bounce = (box.spawn.bounciness ?? 0) / 100;
      box[speed] = -incoming * bounce;
      if (other) {
        const target = other as PhysicsBox;
        const a = box.spawn.mass ?? 1, b = target.spawn.mass ?? 1;
        const relative = incoming - target[speed];
        if (relative * incoming > 0 && box.spawn.boxTransfer !== false && target.spawn.boxTransfer !== false) {
          const impulse = relative * (1 + Math.max(bounce, (target.spawn.bounciness ?? 0) / 100)) / (1 / a + 1 / b);
          box[speed] = incoming - impulse / a;
          target[speed] += impulse / b;
        }
      } else if (hitPlayer && box.spawn.launchPlayer && !box.playerImpact && !(axis === 'y' && incoming > 0 && playerOnGround)) {
        const mass = box.spawn.mass ?? 1;
        const impulse = incoming * mass / (mass + 1) * (1 + bounce) * (box.spawn.impactStrength ?? 100) / 100;
        impactPlayer?.(axis, impulse);
        box[speed] = incoming - impulse / mass;
        box.playerImpact = true;
      }
    };
    advance('x', 'vx');
    box.vx /= 1 + timeScale / 60;
    box.vy = Math.max(-BASE_PHYSICS.fallMax, box.vy - BASE_PHYSICS.gravity * timeScale);
    const falling = box.vy < 0;
    advance('y', 'vy');
    if (falling && box.vy >= 0) box.vx = Math.sign(box.vx) * Math.max(0, Math.abs(box.vx) - BASE_PHYSICS.gravity * timeScale * 0.4);
  }
}

export function pushBox(box: PhysicsBox, delta: number, boxes: readonly PhysicsBox[], blocked: Blocked, timeScale: number, dashing: boolean, wallSliding = false): void {
  if ((dashing ? box.spawn.dashLaunch : box.spawn.walkPush) === false) return;
  if (!dashing && wallSliding && box.spawn.wallSlidePush !== true) return;
  const dir = Math.sign(delta);
  const limit = dashing ? DASH_SPEED * (box.spawn.launchForce ?? 100) / 100 : PUSH_SPEED * (box.spawn.pushSpeed ?? 100) / 100;
  slide(box, 'x', dir * Math.min(Math.abs(delta), limit * timeScale), (b) => boxRects(b).some(blocked) || boxes.some((o) => o !== box && overlaps(b, o)));
}

export function launchBox(box: PhysicsBox, vx: number, vy: number): void {
  const speed = Math.hypot(vx, vy);
  if (box.spawn.dashLaunch === false || box.launched || speed === 0) return;
  const x = vx / speed, y = vy / speed;
  const force = (box.spawn.launchForce ?? 100) / 100;
  box.launched = true;
  box.vx = x * DASH_SPEED * force;
  box.vy = (y * DASH_SPEED + Math.abs(x) * DASH_LIFT) * force;
}
