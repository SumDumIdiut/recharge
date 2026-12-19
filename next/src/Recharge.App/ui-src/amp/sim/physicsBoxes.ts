import type { BoxMotionOptions } from '../content/physicsBoxes.js';
import { BASE_PHYSICS } from './physics.js';
import type { Box } from './step.js';

export type PhysicsBoxSpawn = Box & BoxMotionOptions & { group?: string };
export interface PhysicsBox extends Box { spawn: PhysicsBoxSpawn; vx: number; vy: number; launched: boolean }
type Blocked = (box: Box) => boolean;

// Convert the loader's units per second to the playtest's units per frame.
const PUSH_SPEED = 210 / 60;
const DASH_SPEED = 1650 / 60;
const DASH_LIFT = 285 / 60;

export const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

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
    ? { ...previous[i], launched: continuingDash && previous[i].launched }
    : { ...spawn, spawn, vx: 0, vy: 0, launched: false });
}

export function stepBoxes(boxes: readonly PhysicsBox[], blocked: Blocked, player: Box, timeScale: number): void {
  // Settle lower boxes before the boxes resting on them.
  for (const box of [...boxes].sort((a, b) => a.y - b.y)) {
    const hits = (b: Box): boolean => blocked(b) || overlaps(b, player) || boxes.some((o) => o !== box && overlaps(b, o));
    if (slide(box, 'x', box.vx * timeScale, hits)) box.vx = 0;
    box.vx /= 1 + timeScale / 60;
    box.vy = Math.max(-BASE_PHYSICS.fallMax, box.vy - BASE_PHYSICS.gravity * timeScale);
    if (slide(box, 'y', box.vy * timeScale, hits)) {
      if (box.vy < 0) box.vx = Math.sign(box.vx) * Math.max(0, Math.abs(box.vx) - BASE_PHYSICS.gravity * timeScale * 0.4);
      box.vy = 0;
    }
  }
}

export function pushBox(box: PhysicsBox, delta: number, boxes: readonly PhysicsBox[], blocked: Blocked, timeScale: number, dashing: boolean, wallSliding = false): void {
  if ((dashing ? box.spawn.dashLaunch : box.spawn.walkPush) === false) return;
  if (!dashing && wallSliding && box.spawn.wallSlidePush !== true) return;
  const dir = Math.sign(delta);
  const limit = dashing ? DASH_SPEED * (box.spawn.launchForce ?? 100) / 100 : PUSH_SPEED * (box.spawn.pushSpeed ?? 100) / 100;
  slide(box, 'x', dir * Math.min(Math.abs(delta), limit * timeScale), (b) => blocked(b) || boxes.some((o) => o !== box && overlaps(b, o)));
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
