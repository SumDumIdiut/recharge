/** Currency and purchases in the editor playtest. The game uses its own course and clone simulation. */
import { CURRENCIES, completeCourses, END_BOX, END_LIFT, START_BOX, START_LIFT, RESET_BOX, RESET_LIFT, gatePoint } from '../content/coursedata.js';
import { UPGRADE_BOXES, priceFor, upgradeBoxOf, upgradeKind, upgradeLabel, type UpgradeBox } from '../content/upgradeBoxes.js';
import { tradeAbility } from '../content/trade.js';
import { eachLayer } from '../core/layers.js';
import type { AmpMap } from '../core/map.js';
import { CELL, parseKey } from '../core/types.js';
import { playerRulesOf } from '../model.js';
import { overlaps } from './physicsBoxes.js';
import type { Physics } from './physics.js';
import { applyPlayerZone, type Box, type SimState, type SimZone } from './step.js';

export interface SimUpgrade { id: string; x: number; y: number; value: UpgradeBox; linked: boolean }
export interface SimUpgradeCourse { id: string; start: Box; end: Box; resets: Box[]; currency: string; reward: number }
export interface UpgradeWorld { boxes: SimUpgrade[]; courses: SimUpgradeCourse[]; currencies: Record<string, number>; startingUnlocks: Record<string, boolean>; signals: SimZone[]; hiddenGroups: string[] }
export interface UpgradeState {
  currencies: Record<string, number>; bought: Record<string, number>; nextBuy: Record<string, number>;
  activeCourse?: string; startFrame?: number; earned: Record<string, boolean>; completed?: string; lastRunFrames?: number;
  courseUpgrades: Record<string, Record<string, number>>; unlocks: Record<string, boolean>;
  groups: Record<string, boolean>; firedReceivers: Record<string, boolean>;
}

export function buildUpgrades(map: AmpMap, signals: SimZone[] = []): UpgradeWorld | undefined {
  const cs = completeCourses(map);
  const allBoxes = eachLayer(map, UPGRADE_BOXES).flatMap(({ id, data }) => [...data].map(([key, value]) => {
    const b = upgradeBoxOf(value), c = parseKey(key);
    return { id: b.id || id + ':' + key, x: c.x * CELL + CELL / 2, y: c.y * CELL + CELL / 2, value: b, linked: cs.some(c => c.id === b.course) };
  }));
  const trading = allBoxes.some(b => b.value.kind === 'trade');
  const boxes = trading ? allBoxes : allBoxes.filter(b => !b.value.group || !map.hiddenGroups.includes(b.value.group));
  if (!boxes.length) return undefined;
  const rules = playerRulesOf(map), stored = rules.currencies as Record<string, unknown> | undefined;
  const indices = [0, 1, 2, 4, 5, 6];
  const currencies: Record<string, number> = {};
  CURRENCIES.forEach(([name], i) => {
    const entry = stored && Object.keys(stored).filter(k => k.toLowerCase() === name.toLowerCase() || k === String(indices[i])).at(-1);
    const value = entry ? stored![entry] : name === 'Cash' ? rules.cash : 0;
    currencies[name] = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
  });
  const gateBox = (cell: { x: number; y: number }, lift: number, b: typeof START_BOX): Box => {
    const [x, y] = gatePoint(cell, lift); return { x: x + b.dx - b.w / 2, y: y + b.dy - b.h / 2, w: b.w, h: b.h };
  };
  const startingUnlocks = Object.fromEntries(['blockSwap', 'omniDash', 'zipMovers', 'refreshers', 'teleporters', 'personalLight'].map(k => [k, rules[k] === true]));
  return { boxes, currencies, startingUnlocks, signals, hiddenGroups: trading ? map.hiddenGroups : [], courses: cs.map(c => ({ id: c.id, start: gateBox(c.start!, START_LIFT, START_BOX), end: gateBox(c.end!, END_LIFT, END_BOX), resets: c.resets.map(r => gateBox(r.cell, RESET_LIFT, RESET_BOX)), reward: c.reward.amount, currency: c.reward.currency })) };
}

export function newUpgradeState(world: UpgradeWorld): UpgradeState {
  return { currencies: { ...world.currencies }, bought: {}, nextBuy: {}, earned: {}, courseUpgrades: {}, unlocks: {}, groups: Object.fromEntries(world.hiddenGroups.map(g => [g, false])), firedReceivers: {} };
}

function hasAbility(n: SimState, p: Physics, u: UpgradeState, world: UpgradeWorld, kind: string): boolean {
  switch (kind) {
    case 'dash': return n.dashOn ?? p.dashUnlocked;
    case 'doubleJump': return (n.maxAirJumps ?? p.airJumps) > 0;
    case 'wallJump': return n.wallOn ?? p.wallJumpUnlocked;
    default: return u.unlocks[kind] ?? world.startingUnlocks[kind] ?? false;
  }
}

function validTrade(n: SimState, p: Physics, u: UpgradeState, world: UpgradeWorld, b: UpgradeBox): boolean {
  const take = b.takeAbility ?? '', give = b.giveAbility ?? '', signal = b.tradeSignal ?? '';
  if (!tradeAbility(take) || (give && !tradeAbility(give)) || take === give || (!give && !signal)) return false;
  if (signal && !world.signals.some(z => z.tradeSignal === signal && (!z.tradeOnce || !u.firedReceivers[z.tradeReceiver!]))) return false;
  if (!signal && !tradeAbility(give)?.counted && hasAbility(n, p, u, world, give)) return false;
  if (!hasAbility(n, p, u, world, take)) return false;
  if (b.takeAll) return true;
  const amount = b.takeAmount ?? 1;
  return take === 'dash' ? (n.maxAirDashes ?? p.airDashes) >= amount : take === 'doubleJump' ? (n.maxAirJumps ?? p.airJumps) >= amount : true;
}

function takeAbility(n: SimState, p: Physics, u: UpgradeState, b: UpgradeBox): void {
  switch (b.takeAbility) {
    case 'dash':
      n.maxAirDashes = b.takeAll ? 0 : Math.max(0, (n.maxAirDashes ?? p.airDashes) - (b.takeAmount ?? 1));
      n.airDashes = Math.min(n.airDashes, n.maxAirDashes); n.dashOn = n.maxAirDashes > 0; break;
    case 'doubleJump':
      n.maxAirJumps = b.takeAll ? 0 : Math.max(0, (n.maxAirJumps ?? p.airJumps) - (b.takeAmount ?? 1));
      n.airJumps = Math.min(n.airJumps, n.maxAirJumps); break;
    case 'wallJump': n.wallOn = false; break;
    default: u.unlocks[b.takeAbility!] = false; break;
  }
}

function grantAbility(n: SimState, p: Physics, u: UpgradeState, kind: string, amount: number): void {
  switch (kind) {
    case 'dash': n.maxAirDashes = (n.maxAirDashes ?? p.airDashes) + amount; n.airDashes = Math.min(n.maxAirDashes, n.airDashes + amount); n.dashOn = true; break;
    case 'doubleJump': n.maxAirJumps = (n.maxAirJumps ?? p.airJumps) + amount; n.airJumps = Math.min(n.maxAirJumps, n.airJumps + amount); break;
    case 'wallJump': n.wallOn = true; break;
    default: u.unlocks[kind] = true; break;
  }
}

function fireTrade(n: SimState, p: Physics, u: UpgradeState, world: UpgradeWorld, signal: string): void {
  for (const z of world.signals) {
    if (z.tradeSignal !== signal || (z.tradeOnce && u.firedReceivers[z.tradeReceiver!])) continue;
    if (z.tradeOnce && z.tradeReceiver) u.firedReceivers[z.tradeReceiver] = true;
    const group = z.enterGroupAction;
    if (group?.group) u.groups[group.group] = group.action === 'show' || (group.action === 'toggle' && u.groups[group.group] === false);
    if (z.enterMoverGroup) (n.moverSignals ||= []).push(z.enterMoverGroup);
    applyPlayerZone(n, z, n.maxAirJumps ?? p.airJumps, n.maxAirDashes ?? p.airDashes);
    if (z.enterAbilities?.setDashes && (z.enterAbilities.airDashes ?? 0) > 0) n.dashOn = true;
  }
}

/** Player AABB against the rotated button, using both rectangles' axes. */
function touchesButton(player: Box, upgrade: SimUpgrade): boolean {
  const b = upgrade.value, angle = b.rotation * Math.PI / 180, ux = Math.cos(angle), uy = Math.sin(angle), vx = -uy, vy = ux;
  const bx = upgrade.x - vx * 122.1 * b.scale, by = upgrade.y - vy * 122.1 * b.scale;
  const dx = player.x + player.w / 2 - bx, dy = player.y + player.h / 2 - by;
  const hw = 72 * b.scale, hh = 22.5 * b.scale, pw = player.w / 2, ph = player.h / 2;
  return Math.abs(dx) <= pw + hw * Math.abs(ux) + hh * Math.abs(vx)
    && Math.abs(dy) <= ph + hw * Math.abs(uy) + hh * Math.abs(vy)
    && Math.abs(dx * ux + dy * uy) <= hw + pw * Math.abs(ux) + ph * Math.abs(uy)
    && Math.abs(dx * vx + dy * vy) <= hh + pw * Math.abs(vx) + ph * Math.abs(vy);
}

export function stepUpgrades(s: SimState, n: SimState, previous: Box, player: Box, world: UpgradeWorld, p: Physics): void {
  const old = s.upgrades ?? newUpgradeState(world);
  const u: UpgradeState = { ...old, currencies: { ...old.currencies }, bought: { ...old.bought }, nextBuy: { ...old.nextBuy }, earned: { ...old.earned }, courseUpgrades: { ...old.courseUpgrades }, unlocks: { ...old.unlocks }, groups: { ...old.groups }, firedReceivers: { ...old.firedReceivers } };
  n.upgrades = u;
  for (const c of world.courses) {
    if (overlaps(player, c.start) && (!overlaps(previous, c.start) || s.f === 0)) { u.activeCourse = c.id; u.startFrame = n.f; u.completed = undefined; }
    if (u.activeCourse === c.id && c.resets.some(r => overlaps(player, r))) u.activeCourse = undefined;
    if (u.activeCourse !== c.id || !overlaps(player, c.end)) continue;
    if (c.currency === 'Cash' || !u.earned[c.id]) {
      const base = u.courseUpgrades[c.id]?.baseReward ?? 0;
      u.currencies[c.currency] = (u.currencies[c.currency] ?? 0) + Math.max(0, c.reward) * (c.currency === 'Cash' ? 1 + base : 1);
      u.earned[c.id] = true;
    }
    u.activeCourse = undefined; u.completed = c.id; u.lastRunFrames = n.f - (u.startFrame ?? n.f);
  }
  for (const box of world.boxes) {
    const b = box.value, count = u.bought[box.id] ?? 0, kind = upgradeKind(b.kind);
    if (count >= b.max || (kind.local && !box.linked) || (b.group && u.groups[b.group] === false) || n.f < (u.nextBuy[box.id] ?? 0) || !touchesButton(player, box)) continue;
    if (b.kind === 'trade') {
      if (!validTrade(n, p, u, world, b)) continue;
      takeAbility(n, p, u, b);
      if (b.giveAbility) grantAbility(n, p, u, b.giveAbility, b.giveAmount ?? 1);
      u.bought[box.id] = count + 1;
      n.msg = upgradeLabel(b); n.msgUntil = n.f + 90;
      if (b.tradeSignal) fireTrade(n, p, u, world, b.tradeSignal);
      continue;
    }
    const price = priceFor(b, count);
    if ((u.currencies[b.currency] ?? 0) < price) continue;
    u.nextBuy[box.id] = n.f + 12;
    u.bought[box.id] = count + 1;
    u.currencies[b.currency] -= price;
    if (kind.local && b.course) {
      const local = { ...u.courseUpgrades[b.course] };
      local[b.kind] = (local[b.kind] ?? 0) + 1;
      u.courseUpgrades[b.course] = local;
    } else switch (b.kind) {
      case 'omniDash':
        if (!(u.unlocks.omniDash ?? p.omniDashUnlocked)) { n.maxAirJumps = Math.max(0, (n.maxAirJumps ?? p.airJumps) - 1); n.airJumps = Math.min(n.airJumps, n.maxAirJumps); }
        u.unlocks.omniDash = true; break;
      default: grantAbility(n, p, u, b.kind, 1); break;
    }
    n.msg = upgradeLabel(b); n.msgUntil = n.f + 90;
  }
}
