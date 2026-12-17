import type { PhysicsBox } from './physicsBoxes.js';
import type { Box } from './step.js';

const CONTACT = 0.1;
const TIE = 0.001;

export function ridesMover(box: PhysicsBox, tile: Box): boolean {
  const support = Math.min(box.x + box.w, tile.x + tile.w) - Math.max(box.x, tile.x);
  return box.vy <= CONTACT && support > CONTACT
    && Math.abs(box.y - tile.y - tile.h) <= CONTACT;
}

// An existing overlap belongs to the nearest contact face. Only move a
// side-pushed box if this step closes that contact.
function pushesContact(from: Box, to: Box, dx: number, dy: number): boolean {
  const overlapX = Math.min(from.x + from.w - to.x, to.x + to.w - from.x);
  const overlapY = Math.min(from.y + from.h - to.y, to.y + to.h - from.y);
  const towardX = dx * (to.x + to.w / 2 - from.x - from.w / 2) > 0;
  const towardY = dy * (to.y + to.h / 2 - from.y - from.h / 2) > 0;
  if (Math.abs(overlapX - overlapY) <= TIE) return towardX && towardY;
  return overlapX < overlapY ? towardX : towardY;
}

// Fraction of a step at which a moving rectangle first touches another.
function sweep(from: Box, to: Box, dx: number, dy: number): number {
  let enter = 0, leave = 1;
  for (const [a, b, d, size] of [[from.x, to.x, dx, 'w'], [from.y, to.y, dy, 'h']] as const) {
    if (d === 0) {
      if (a >= b + to[size] || b >= a + from[size]) return 1;
      continue;
    }
    const near = (b - a - from[size]) / d, far = (b + to[size] - a) / d;
    enter = Math.max(enter, Math.min(near, far));
    leave = Math.min(leave, Math.max(near, far));
    if (enter >= leave) return 1;
  }
  return enter === 0 && !pushesContact(from, to, dx, dy) ? 1 : enter;
}

/** Test the entire move before changing a box. A jam leaves both the boxes and the mover's clock where they were. */
export function moveBoxesWithMover(boxes: readonly PhysicsBox[], before: readonly Box[], after: readonly Box[], blocked: (box: Box) => boolean): boolean {
  if (!boxes.length || !before.length) return true;
  const dx = after[0].x - before[0].x, dy = after[0].y - before[0].y;
  if (dx === 0 && dy === 0) return true;
  const start = boxes.map(box => before.reduce((hit, tile) => Math.min(hit, ridesMover(box, tile) ? 0 : sweep(tile, box, dx, dy)), 1));
  // Carry stacked boxes and propagate a push through boxes that touch each other.
  for (let pass = 1; pass < boxes.length; pass++) {
    let changed = false;
    for (let i = 0; i < boxes.length; i++) {
      const t = start[i], a = boxes[i];
      if (t >= 1) continue;
      for (let j = 0; j < boxes.length; j++) {
        if (start[j] <= t) continue;
        const b = boxes[j];
        const hit = ridesMover(b, a) ? 0 : sweep(a, b, dx * (1 - t), dy * (1 - t));
        const at = t + (1 - t) * hit;
        if (at >= start[j]) continue;
        start[j] = at;
        changed = true;
      }
    }
    if (!changed) break;
  }
  const steps = Math.ceil(Math.hypot(dx, dy) / 4);
  for (let i = 0; i < boxes.length; i++) {
    if (start[i] >= 1) continue;
    for (let s = 1; s <= steps; s++) {
      const t = (1 - start[i]) * s / steps;
      const box = boxes[i];
      if (blocked({ x: box.x + dx * t, y: box.y + dy * t, w: box.w, h: box.h })) return false;
    }
  }
  for (let i = 0; i < boxes.length; i++) {
    if (start[i] >= 1) continue;
    boxes[i].x += (1 - start[i]) * dx;
    boxes[i].y += (1 - start[i]) * dy;
  }
  return true;
}
