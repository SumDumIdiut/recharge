/** Build the simulation world from the editor's map: solid cells, spike boxes, the end gate. */
import { solidAt } from '../content/blocks.js';
import { COURSE, END_BOX, END_LIFT, START_BOX, START_LIFT, RESET_BOX, RESET_LIFT, courses, gate, gatePoint } from '../content/course.js';
import { MOVERS, activationOf, cycleSeconds, initialSeconds, limitStep, norm, offsetAlong, progressAt, tilesOf, zipMomentum } from '../content/mover.js';
import { boxMotion, PHYSICS_BOXES, physicsBoxAt } from '../content/physicsBoxes.js';
import { eachLayer } from '../core/layers.js';
import { VINE, parseVine, vineBoxes } from '../content/vines.js';
import { SPIKES, foreignSpike, parseSpike, spikeBox, spikeTurn } from '../content/spikes.js';
import { NATIVE_TILES, type NativeTile } from '../content/nativeTiles.js';
import { SPIKE_TILEMAPS } from '../core/foreign.js';
import { TRIGGERS } from '../content/triggers.js';
import { CAMERA_ZONES, NATIVE_OBJECTS, cameraZoneOf, endpoints, pairedEndpoint, type NativeObject } from '../content/nativeObjects.js';
import { NODES } from '../nodes/content.js';
import { nodeById } from '../nodes/registry.js';
import { behaviorDef } from '../nodes/behaviors.js';
import type { BehaviorSpec, NodeManifest, ParamValue } from '../nodes/manifest.js';
import type { AmpMap } from '../core/map.js';
import { CELL, parseKey } from '../core/types.js';
import { mapBounds, playerRulesOf } from '../model.js';
import type { Box, Platform, SimZone, World } from './step.js';
import { buildUpgrades } from './upgrades.js';
import { TRADE_TRIGGERS, canTradeNode, signalName } from '../content/trade.js';

/** game units/sec -> sim units/frame (60 fps). */
const VEL = 1 / 60;
/** a wind push (game u/s^2, added each frame) -> sim units/frame velocity delta. */
const WIND = 1 / 3600;

const numOf = (v: unknown, def = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : def);

interface Getters { num: (k: string, d?: number) => number; bool: (k: string) => boolean; str: (k: string, d?: string) => string }

/** Fold one effect (a trigger kind or a node behaviour) onto a zone, centred at (cx, cy). Returns false if the effect has no player-physics meaning in the sim (music, groups, swap-blocks...). */
function applyEffect(z: SimZone, id: string, cx: number, cy: number, g: Getters): boolean {
  switch (id) {
    case 'startZip': z.enterMoverGroup = g.str('group'); return true;
    case 'launch': case 'setVelocity': z.enterVel = [g.num('vx') * VEL, g.num('vy') * VEL]; return true;
    case 'wind': z.insideWind = [g.num('vx') * WIND, g.num('vy') * WIND]; return true;
    case 'boost': case 'scaleStats': {
      const s = z.insideScale ?? { speed: 1, jump: 1, gravity: 1, dash: 1 };
      z.insideScale = { speed: s.speed * g.num('speed', 1), jump: s.jump * g.num('jump', 1), gravity: s.gravity * g.num('gravity', 1), dash: s.dash * g.num('dash', 1) };
      return true;
    }
    case 'teleport': z.enterTeleport = [cx + g.num('tx'), cy + g.num('ty')]; return true;
    case 'refill': z.enterRefill = true; return true;
    case 'kill': z.insideKill = true; return true;
    case 'abilities': case 'setAbilities':
      z.enterAbilities = { setJumps: g.bool('setJumps'), airJumps: g.num('airJumps', 1), setDashes: g.bool('setDashes'), airDashes: g.num('airDashes', 1), giveDash: g.bool('giveDash'), giveDoubleJump: g.bool('giveDoubleJump'), giveWallJump: g.bool('giveWallJump') };
      return true;
    case 'slowmo': z.insideSlow = g.num('timeScale', 0.5); return true;
    case 'zoom': z.insideZoom = g.num('size', 1.5); return true;
    case 'message': z.enterMessage = { text: g.str('text', 'Hello!'), seconds: g.num('seconds', 3) }; return true;
    case 'show': case 'hide': case 'toggle': case 'showGroup': case 'hideGroup': case 'toggleGroup':
      if (!z.tradeSignal) return false;
      z.enterGroupAction = { group: g.str('group'), action: id.startsWith('show') ? 'show' : id.startsWith('hide') ? 'hide' : 'toggle' }; return true;
    default: return false;
  }
}

/** The trigger zones and node zones that act on the player, as sim boxes with pre-converted effects. */
function buildZones(map: AmpMap): SimZone[] {
  const out: SimZone[] = [];
  const links = endpoints(map);
  for (const { id, data } of eachLayer(map, NATIVE_OBJECTS)) for (const [key, value] of data) {
    const o = value as NativeObject, c = parseKey(key), cx = (c.x + 0.5) * CELL, cy = (c.y + 0.5) * CELL;
    const box = { x: cx - CELL / 2, y: cy - CELL / 2, w: CELL, h: CELL };
    if (o.kind === 'teleporter') {
      const partner = pairedEndpoint(o, links);
      if (!partner) continue;
      const p = parseKey(partner.key);
      const up = p.y !== c.y ? p.y > c.y : p.x !== c.x ? p.x > c.x : o.id! < partner.value.id!;
      out.push({ box, nativeGroup: o.group, nativeTeleport: { id: o.id!, partner: partner.value.id!, requireDiscovery: partner.value.requireDiscovery === true, group: partner.value.group, up, dx: (p.x - c.x) * CELL, dy: (p.y - c.y) * CELL } });
    } else out.push({ box, nativeGroup: o.group, nativeOrb: { id: id + ':' + key, dash: o.kind !== 'jump', jump: o.kind !== 'dash' } });
  }
  for (const { data } of eachLayer(map, CAMERA_ZONES)) for (const [key, value] of data) {
    const z = cameraZoneOf(value), c = parseKey(key), cx = (c.x + 0.5) * CELL, cy = (c.y + 0.5) * CELL;
    out.push({ box: { x: cx - z.width / 2, y: cy - z.height / 2, w: z.width, h: z.height }, nativeGroup: z.group, insideCamera: [cx + z.offsetX, cy + z.offsetY] });
  }
  for (const course of courses(map)) {
    const gates = [...(course.start ? [{ cell: course.start, shape: START_BOX, lift: START_LIFT }] : []),
      ...course.resets.map(r => ({ cell: r.cell, shape: RESET_BOX, lift: RESET_LIFT }))];
    for (const { cell, shape, lift } of gates) {
      const [x, y] = gatePoint(cell, lift);
      out.push({ box: { x: x + shape.dx - shape.w / 2, y: y + shape.dy - shape.h / 2, w: shape.w, h: shape.h }, resetMovers: true });
    }
  }
  // triggers: wind uses wx/wy, the rest use their own field names mapped to the shared vx/vy/tx/ty/speed... keys
  for (const { data, id } of eachLayer(map, TRIGGERS)) {
    for (const [key, value] of data) {
      const t = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
      const kind = typeof t.kind === 'string' ? t.kind : '';
      const c = parseKey(key), cx = c.x * CELL + CELL / 2, cy = c.y * CELL + CELL / 2;
      const w = numOf(t.w, 256), h = numOf(t.h, 256);
      const signal = TRADE_TRIGGERS.has(kind) ? signalName(t.tradeSignal) : '';
      const z: SimZone = { box: { x: cx - w / 2, y: cy - h / 2, w, h }, ...(kind === 'startZip' && t.once === true ? { moverOnce: true } : {}), ...(signal ? { tradeSignal: signal, tradeReceiver: id + ':' + key, tradeOnce: t.once === true || kind === 'move' } : {}) };
      const g: Getters = {
        num: (k, d = 0) => (kind === 'wind' && k === 'vx' ? numOf(t.wx, d) : kind === 'wind' && k === 'vy' ? numOf(t.wy, d) : numOf(t[k], d)),
        bool: (k) => t[k] === true,
        str: (k, d = '') => (typeof t[k] === 'string' ? (t[k] as string) : d),
      };
      if (applyEffect(z, kind, cx, cy, g) || signal) out.push(z);
    }
  }
  // node zones: each behaviour the sim understands, with its params resolved (option-bound or literal)
  for (const { data, id } of eachLayer(map, NODES)) {
    for (const [key, value] of data) {
      const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
      const m: NodeManifest | undefined = typeof v.nodeId === 'string' ? nodeById(v.nodeId) : undefined;
      const col = m?.build.collider;
      const signal = canTradeNode(m) ? signalName(v._tradeSignal) : '';
      if (!m || (!signal && (!col || col.trigger === false || col.shape === 'none')) || !m.build.behaviors.length) continue;
      const c = parseKey(key), cx = c.x * CELL + CELL / 2, cy = c.y * CELL + CELL / 2;
      const w = m.place === 'zone' ? numOf(v.w, 192) : CELL, h = m.place === 'zone' ? numOf(v.h, 192) : CELL;
      const z: SimZone = { box: { x: cx - w / 2, y: cy - h / 2, w, h } };
      let any = false;
      for (const bspec of m.build.behaviors as BehaviorSpec[]) {
        const def = behaviorDef(bspec.behavior);
        // resolve a behaviour param: an option-bound value reads the node's option, else the literal, else the behaviour's default
        const raw = (k: string): ParamValue | number | string | boolean | undefined => {
          const pv: ParamValue | undefined = bspec.params[k];
          const fb = def?.params.find((p) => p.key === k)?.def;
          if (pv && typeof pv === 'object' && 'option' in pv) return v[pv.option] ?? fb;
          return pv ?? fb;
        };
        const g: Getters = {
          num: (k, d = 0) => { const r = raw(k); return typeof r === 'number' && Number.isFinite(r) ? r : d; },
          bool: (k) => raw(k) === true,
          str: (k, d = '') => { const r = raw(k); return typeof r === 'string' ? r : d; },
        };
        if (signal) {
          const effect: SimZone = { box: z.box, tradeSignal: signal, tradeReceiver: id + ':' + key };
          applyEffect(effect, bspec.behavior, 0, 0, g);
          out.push(effect);
        } else if (applyEffect(z, bspec.behavior, cx, cy, g)) any = true;
      }
      if (any) out.push(z);
    }
  }
  return out;
}

/** The end gate's box: the game's own (END_BOX, a flat plate on the floor of its cell). */
export const END_HALF_WIDTH = END_BOX.w / 2;

export function buildWorld(map: AmpMap): World {
  const hazards: Box[] = [];
  const addSpike = (x: number, y: number, turn: number): void => {
    const b = spikeBox(turn);
    const mx = x * CELL + CELL / 2, my = y * CELL + CELL / 2;
    hazards.push({ x: mx + b.x0, y: my + b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 });
  };
  for (const [key, value] of map.layer(SPIKES)) {
    const s = parseSpike(value);
    if (!s) continue;
    const c = parseKey(key);
    addSpike(c.x, c.y, spikeTurn(map, SPIKES, c.x, c.y, s));
  }
  for (const { data } of eachLayer(map, NATIVE_TILES)) {
    for (const [key, value] of data) {
      const tile = value as NativeTile;
      if (!SPIKE_TILEMAPS.has(tile.tilemap)) continue;
      const c = parseKey(key);
      addSpike(c.x, c.y, foreignSpike(tile).turn);
    }
  }
  // thorn vines are deadly inside their outline (boxes from the cell's middle)
  for (const { data } of eachLayer(map, VINE)) {
    for (const [key, value] of data) {
      const v = parseVine(value);
      if (!v) continue;
      const c = parseKey(key), mx = c.x * CELL + CELL / 2, my = c.y * CELL + CELL / 2;
      for (const b of vineBoxes(v.sprite, v.turn)) hazards.push({ x: mx + b.x0, y: my + b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 });
    }
  }
  const platforms: Platform[] = [];
  for (const { data } of eachLayer(map, MOVERS)) {
    for (const [key, value] of [...data].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const m = norm(value);
      const o = parseKey(key);
      platforms.push({
        auto: m.auto, boxStarts: m.boxStarts === true, look: m, momentum: zipMomentum(m),
        ...(m.motion ? {
          motion: m.motion, activation: activationOf(m), group: m.group,
          initial: initialSeconds(m) * 60, initialWait: m.startProgress ? m.pause * 60 : 0, carryBoxes: m.carryBoxes !== false, pushBoxes: m.pushBoxes !== false,
          refreshAbilities: m.refreshAbilities !== false, reverse: m.obstruction === 'reverse',
          resetDeath: !!m.resetDeath, resetCourse: !!m.resetCourse,
          limitClock: (from: number, to: number) => limitStep(m, from / 60, to / 60) * 60,
        } : {}),
        cycle: Math.max(1, m.motion ? cycleSeconds(m) * 60 : Math.round(cycleSeconds(m) * 60)),
        // one box per platform tile, all translated together along the mover's path
        boxAt(clock) {
          const k = progressAt(m, clock / 60);
          const [px, py] = offsetAlong(m, k), dx = px * CELL, dy = py * CELL;
          return tilesOf(m).map(([tx, ty]) => ({ x: (o.x + tx) * CELL + dx, y: (o.y + ty) * CELL + dy, w: CELL, h: CELL }));
        },
      });
    }
  }
  const endCell = gate(map, 'end');
  let end: Box | null = null;
  if (endCell) {
    const [ex, ey] = gatePoint(endCell, END_LIFT);
    end = { x: ex + END_BOX.dx - END_BOX.w / 2, y: ey + END_BOX.dy - END_BOX.h / 2, w: END_BOX.w, h: END_BOX.h };
  }
  const b = mapBounds(map);
  const deathY = b ? (b.y0 - 12) * CELL : -100 * CELL;
  const physicsBoxes = eachLayer(map, PHYSICS_BOXES).flatMap(({ data }) =>
    [...data].map(([key, value]) => {
      const { x, y } = parseKey(key);
      const group = (value as { group?: string })?.group;
      return { ...physicsBoxAt(x, y, value), ...boxMotion(value), ...(group ? { group } : {}) };
    }));
  const zones = buildZones(map);
  return {
    hazards, end, deathY, platforms, physicsBoxes, zones: zones.filter(z => !z.tradeSignal), zipMoversUnlocked: playerRulesOf(map).zipMovers !== false, upgrades: buildUpgrades(map, zones.filter(z => z.tradeSignal)),
    nativeOrbsUnlocked: playerRulesOf(map).refreshers === true || (!map.raw?.player && zones.some(z => z.nativeOrb)), nativeTeleportersUnlocked: playerRulesOf(map).teleporters !== false, hiddenGroups: map.hiddenGroups,
    solidHits(x, y, w, h) {
      const x0 = Math.floor(x / CELL), x1 = Math.floor((x + w - 1e-6) / CELL), y0 = Math.floor(y / CELL), y1 = Math.floor((y + h - 1e-6) / CELL);
      for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) if (solidAt(map, cx, cy)) return true;
      return false;
    },
  };
}

export const hasCourse = (map: AmpMap): boolean => map.has(COURSE, 'spawn') || map.has(COURSE, 'start');
