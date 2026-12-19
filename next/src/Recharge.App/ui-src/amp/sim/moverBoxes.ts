import type { PhysicsBox } from './physicsBoxes.js';
import { boxRects, touches } from './physicsBoxes.js';
import type { Box } from './step.js';
import type { ZipMomentumOptions } from '../content/mover.js';

const CONTACT = 0.1;
const TIE = 0.001;

export function ridesMover(box: PhysicsBox, tile: Box): boolean {
  return box.vy <= CONTACT && boxRects(box).some(part => boxRects(tile).some(surface =>
    Math.min(part.x + part.w, surface.x + surface.w) - Math.max(part.x, surface.x) > CONTACT
    && Math.abs(part.y - surface.y - surface.h) <= CONTACT));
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
function sweepRect(from: Box, to: Box, dx: number, dy: number): number {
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

function sweep(from: Box, to: Box, dx: number, dy: number): number {
  const targets = boxRects(to);
  let first = 1;
  for (const part of boxRects(from)) for (const target of targets) first = Math.min(first, sweepRect(part, target, dx, dy));
  return first;
}

/** Test the entire move before changing a box. A jam leaves both the boxes and the mover's clock where they were. */
export function moveBoxesWithMover(boxes: readonly PhysicsBox[], before: readonly Box[], after: readonly Box[], blocked: (box: Box) => boolean, carry = true, push = true,
  momentum?: ZipMomentumOptions, index = -1): boolean {
  if (!boxes.length || !before.length) return true;
  for (const box of boxes) if (box.zipImpact === index && !before.some(tile => touches(tile, box))) delete box.zipImpact;
  const dx = after[0].x - before[0].x, dy = after[0].y - before[0].y;
  if (dx === 0 && dy === 0) return true;
  const riding = boxes.map(box => before.some(tile => ridesMover(box, tile)));
  const start = boxes.map((box, i) => riding[i] ? 0 : before.reduce((hit, tile) => Math.min(hit, sweep(tile, box, dx, dy)), 1));
  const direct = [...start];
  if (start.some((t, i) => t < 1 && (riding[i] ? !carry : !push))) return false;
  // Carry stacked boxes and propagate a push through boxes that touch each other.
  for (let pass = 1; pass < boxes.length; pass++) {
    let changed = false;
    for (let i = 0; i < boxes.length; i++) {
      const t = start[i], a = boxes[i];
      if (t >= 1) continue;
      for (let j = 0; j < boxes.length; j++) {
        if (start[j] <= t) continue;
        const b = boxes[j];
        const rider = ridesMover(b, a);
        const hit = rider ? 0 : sweep(a, b, dx * (1 - t), dy * (1 - t));
        if (hit < 1 && (rider ? !carry : !push)) return false;
        const at = t + (1 - t) * hit;
        if (at >= start[j]) continue;
        start[j] = at;
        if (rider) riding[j] = true;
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
      if (boxRects({ ...box, x: box.x + dx * t, y: box.y + dy * t }).some(blocked)) return false;
    }
  }
  for (let i = 0; i < boxes.length; i++) {
    if (start[i] >= 1) continue;
    boxes[i].x += (1 - start[i]) * dx;
    boxes[i].y += (1 - start[i]) * dy;
    const box = boxes[i];
    if (riding[i] && index >= 0) {
      box.carrier = index; box.carrierMoved = true;
      box.carryVx = (1 - start[i]) * dx; box.carryVy = (1 - start[i]) * dy;
    } else if (momentum?.launchBox && direct[i] < 1 && box.zipImpact !== index) {
      const length = Math.hypot(dx, dy), x = dx / length, y = dy / length;
      const speed = Math.max(0, length - box.vx * x - box.vy * y) * (momentum.boxImpactStrength ?? 100) / 100;
      box.vx += x * speed; box.vy += y * speed; box.zipImpact = index;
    }
  }
  return true;
}
