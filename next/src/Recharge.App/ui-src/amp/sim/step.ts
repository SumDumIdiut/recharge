/** The integrator: step(state, input, world) -> state, exactly one fixed frame, pure and deterministic. No DOM, no clocks. */
import { BASE_PHYSICS, type Physics } from './physics.js';
import { boxRects, boxStates, launchBox, overlaps, pushBox, stepBoxes, touches, type PhysicsBox, type PhysicsBoxSpawn } from './physicsBoxes.js';
import { moveBoxesWithMover, ridesMover } from './moverBoxes.js';
import { stepUpgrades, type UpgradeWorld, type UpgradeState } from './upgrades.js';
import type { ZipMomentumOptions } from '../content/mover.js';
import type { BoxTile } from '../content/physicsBoxes.js';

const CELL = 32;

/** Buttons as a bitmask. */
export const BUTTON = { LEFT: 1, RIGHT: 2, UP: 4, DOWN: 8, JUMP: 16, DASH: 32 } as const;

export interface Box { x: number; y: number; w: number; h: number; tiles?: readonly BoxTile[] }

/** A platform that moves on a timetable (a mover). `boxAt(clock)` is where its tiles are `clock` frames into its trip (one box per tile); `cycle` is one whole trip. */
export interface Platform {
  boxAt(clock: number): Box[]; auto: boolean; boxStarts?: boolean; cycle: number; look?: unknown;
  motion?: 'pingpong' | 'oneway' | 'loop'; activation?: 'auto' | 'player' | 'box' | 'either' | 'trigger' | 'occupied';
  group?: string; initial?: number; initialWait?: number; carryBoxes?: boolean; pushBoxes?: boolean; refreshAbilities?: boolean;
  reverse?: boolean; resetDeath?: boolean; resetCourse?: boolean;
  momentum?: ZipMomentumOptions;
  limitClock?(from: number, to: number): number;
}

/**
 * A trigger / node zone's effect on the player, pre-converted to the sim's units (velocities already /60).
 * `enter*` fire once as the player crosses in; `inside*` apply every frame the player is within.
 */
export interface SimZone {
  box: Box;
  tradeSignal?: string; tradeReceiver?: string; tradeOnce?: boolean;
  enterGroupAction?: { group: string; action: 'show' | 'hide' | 'toggle' };
  enterMoverGroup?: string;
  moverOnce?: boolean;
  resetMovers?: boolean;
  /** launch / setVelocity: the velocity to set on entering. */
  enterVel?: [number, number];
  /** teleport: the absolute level-unit point to jump to on entering. */
  enterTeleport?: [number, number];
  /** refill: top the air jumps / dashes back up on entering. */
  enterRefill?: boolean;
  /** wind: a push added every frame inside. */
  insideWind?: [number, number];
  /** boost / scaleStats: multipliers applied to the physics while inside. */
  insideScale?: { speed: number; jump: number; gravity: number; dash: number };
  /** kill: death while inside. */
  insideKill?: boolean;
  /** abilities / setAbilities: set air-jump / air-dash counts and unlock abilities on entering. */
  enterAbilities?: { setJumps?: boolean; airJumps?: number; setDashes?: boolean; airDashes?: number; giveDash?: boolean; giveDoubleJump?: boolean; giveWallJump?: boolean };
  /** slowmo: a time-scale (<1 slows, >1 speeds) applied to the player's motion while inside. */
  insideSlow?: number;
  /** zoom: the camera-distance factor while inside (1 = normal, 2 = see twice as far). */
  insideZoom?: number;
  insideCamera?: [number, number];
  nativeGroup?: string;
  nativeOrb?: { id: string; dash: boolean; jump: boolean };
  nativeTeleport?: { id: string; partner: string; requireDiscovery: boolean; group?: string; up: boolean; dx: number; dy: number };
  /** message: text to show for `seconds` on entering. */
  enterMessage?: { text: string; seconds: number };
}

export interface World {
  /** Moving platforms: solid, and they carry a player standing on them. */
  platforms?: Platform[];
  zipMoversUnlocked?: boolean;
  nativeOrbsUnlocked?: boolean;
  nativeTeleportersUnlocked?: boolean;
  hiddenGroups?: string[];
  upgrades?: UpgradeWorld;
  /** Physics boxes at their starting positions. */
  physicsBoxes?: PhysicsBoxSpawn[];
  /** Whether the box overlaps any solid cell. */
  solidHits(x: number, y: number, w: number, h: number): boolean;
  hazards: Box[];
  end: Box | null;
  /** Falling below this is death. */
  deathY?: number;
  /** Trigger / node zones that act on the player (launch, boost, wind, kill, teleport, refill). */
  zones?: SimZone[];
}

export interface SimState {
  x: number; y: number; vx: number; vy: number;
  onGround: boolean;
  /** Ground contact from the previous frame refills abilities unless it is a non-refilling box. */
  groundRefills?: boolean;
  coyote: number; jumpBuffer: number; jumpHeld: boolean;
  airDashes: number; airJumps: number; wallJumps: number;
  dashFrames: number; dashCooldown: number;
  /** Frames left of the wall-jump input lock (the game's wallJumpMovementLockFrames): horizontal input is ignored while it runs. */
  wallLock: number;
  wall: -1 | 0 | 1;
  facing: -1 | 1;
  dead: boolean; won: boolean;
  /** Frames since the run began. */
  f: number;
  /** Where each moving platform is in its trip, in frames (an on-touch one rests at 0 until touched). */
  mt: number[];
  /** Which on-touch movers had a box on top last frame. */
  moverBoxTouch?: boolean[];
  moverTouch?: boolean[];
  moverActive?: boolean[];
  moverDirection?: number[];
  moverFinished?: boolean[];
  moverReverseWait?: number[];
  moverInitialWait?: number[];
  moverUsedZones?: boolean[];
  moverSignals?: string[];
  momentumX?: number; momentumY?: number;
  platformHistory?: { index: number; x: number; y: number; frame: number }[];
  inheritedPlatform?: { x: number; y: number; frame: number };
  moverImpact?: boolean[];
  /** Physics boxes after this frame's collisions. */
  boxes?: PhysicsBox[];
  /** Which zones the player was inside last frame, so a crossing-in fires an enter effect once (indexed by world.zones). */
  zin?: boolean[];
  /** Ability overrides set by a Set-abilities zone (undefined = use the map rules in P). */
  maxAirJumps?: number; maxAirDashes?: number; dashOn?: boolean; wallOn?: boolean;
  upgrades?: UpgradeState;
  /** The camera-distance factor the player is currently under (1 = normal), for the playtest camera. */
  zoom?: number;
  cameraTarget?: [number, number];
  orbReady?: Record<string, number>;
  visitedTeleporters?: string[];
  teleportHeld?: boolean;
  /** An on-screen message and the frame it clears at (for the playtest HUD). */
  msg?: string; msgUntil?: number;
}

export function startState(x: number, y: number, P: Physics = BASE_PHYSICS): SimState {
  return {
    x, y, vx: 0, vy: 0, onGround: false, coyote: 0, jumpBuffer: 0, jumpHeld: false,
    airDashes: P.airDashes, airJumps: P.airJumps, wallJumps: P.wallJumps, dashFrames: 0, dashCooldown: 0, wallLock: 0, wall: 0, facing: 1, dead: false, won: false, f: 0, mt: [], zin: [],
  };
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
/** What the player is doing (colours the trail). */
export type Tag = 'ground' | 'jump' | 'air' | 'wall' | 'dash';
export function stateTag(s: SimState): Tag {
  if (s.dashFrames > 0) return 'dash';
  if (s.onGround) return 'ground';
  if (s.vy > 0) return 'jump';
  if (s.wall !== 0) return 'wall';
  return 'air';
}

export const playerBox = (s: SimState, P: Physics = BASE_PHYSICS): Box => ({ x: s.x - P.width / 2, y: s.y, w: P.width, h: P.height });

/** Player effects shared by touch zones and one-shot trade receivers. */
export function applyPlayerZone(n: SimState, z: SimZone, maxAirJumps: number, maxAirDashes: number): void {
  if (z.enterVel) { n.vx = z.enterVel[0]; n.vy = z.enterVel[1]; }
  if (z.enterTeleport) { n.x = z.enterTeleport[0]; n.y = z.enterTeleport[1]; n.vx = 0; n.vy = 0; }
  if (z.enterRefill) { n.airJumps = maxAirJumps; n.airDashes = maxAirDashes; }
  if (z.enterAbilities) {
    const a = z.enterAbilities;
    if (a.setJumps) { n.maxAirJumps = a.airJumps ?? 0; n.airJumps = a.airJumps ?? 0; }
    if (a.setDashes) { n.maxAirDashes = a.airDashes ?? 0; n.airDashes = a.airDashes ?? 0; }
    if (a.giveDash) n.dashOn = true;
    if (a.giveWallJump) n.wallOn = true;
    if (a.giveDoubleJump) { n.maxAirJumps = Math.max(n.maxAirJumps ?? maxAirJumps, 1); n.airJumps = Math.max(n.airJumps, 1); }
  }
  if (z.enterMessage) { n.msg = z.enterMessage.text; n.msgUntil = n.f + Math.round(z.enterMessage.seconds * 60); }
}

export function step(s: SimState, input: number, world: World, P: Physics = BASE_PHYSICS): SimState {
  const n: SimState = { ...s, f: s.f + 1 };
  if (s.dead || s.won) return n;

  // zones the player is inside at the start of the frame: a boost scales this frame's physics; wind / kill / enter
  // effects are applied after the move. Enter effects fire the frame the player first overlaps a zone.
  const P0 = P;
  const zones = world.zones ?? [];
  const startBox = playerBox(s, P0);
  const inside = zones.map((z) => overlaps(startBox, z.box));
  let slow = 1, zoom = 1;
  if (zones.length) {
    let sp = 1, jp = 1, gv = 1, dsh = 1;
    for (let i = 0; i < zones.length; i++) {
      if (!inside[i]) continue;
      const z = zones[i];
      if (z.insideScale) { const f = z.insideScale; sp *= f.speed; jp *= f.jump; gv *= f.gravity; dsh *= f.dash; }
      if (z.insideSlow !== undefined) slow *= z.insideSlow;
      if (z.insideZoom !== undefined) zoom = Math.max(zoom, z.insideZoom);
    }
    if (sp !== 1 || jp !== 1 || gv !== 1 || dsh !== 1) {
      P = { ...P, runMax: P.runMax * sp, runAccel: P.runAccel * sp, airAccel: P.airAccel * sp, friction: P.friction * sp, jumpVel: P.jumpVel * jp, airJumpVel: P.airJumpVel * jp, gravity: P.gravity * gv, dashSpeed: P.dashSpeed * dsh };
    }
  }
  n.zoom = zoom;
  // effective abilities: a Set-abilities zone can override the map's counts and unlocks
  const maxAirJumps = s.maxAirJumps ?? P.airJumps, maxAirDashes = s.maxAirDashes ?? P.airDashes;
  const dashUnlocked = s.dashOn ?? P.dashUnlocked, wallJumpUnlocked = s.wallOn ?? P.wallJumpUnlocked;
  const groundRefill = s.onGround && s.groundRefills !== false;
  n.wallJumps = s.wallJumps ?? P.wallJumps;

  const left = !!(input & BUTTON.LEFT), right = !!(input & BUTTON.RIGHT), up = !!(input & BUTTON.UP), down = !!(input & BUTTON.DOWN);
  const jump = !!(input & BUTTON.JUMP), dash = !!(input & BUTTON.DASH);
  const jumpPressed = jump && !s.jumpHeld;
  const jumpReleased = s.jumpHeld && !jump;
  n.jumpHeld = jump;
  n.jumpBuffer = jumpPressed ? P.jumpBuffer : Math.max(0, s.jumpBuffer - 1);
  let jumpKind: 'jump' | 'wall' | undefined;
  let momentumX = (s.momentumX ?? 0) * 0.96, momentumY = (s.momentumY ?? 0) * 0.96;
  n.coyote = s.onGround ? P.coyote : Math.max(0, s.coyote - 1);
  // the wall-jump input lock runs down every frame; while it is active, horizontal input is ignored so the kick carries
  const wallLocked = s.wallLock > 0;
  n.wallLock = Math.max(0, s.wallLock - 1);

  const dir = (right ? 1 : 0) - (left ? 1 : 0);
  if (dir) n.facing = dir as -1 | 1;

  // dash: a timed burst; the ground dash needs the ability, an air dash needs a charge
  if (n.dashCooldown > 0) n.dashCooldown--;
  const startedDash = dash && dashUnlocked && s.dashCooldown === 0 && s.dashFrames === 0 && (groundRefill || s.airDashes > 0);
  if (startedDash) {
    n.dashCooldown = P.dashFrames + P.dashCooldown;
    if (!groundRefill) n.airDashes = s.airDashes - 1;
    const ay = (s.upgrades?.unlocks.omniDash ?? P.omniDashUnlocked) ? (up ? 1 : 0) - (down ? 1 : 0) : 0;
    if (dir === 0 && ay === 0) { n.vx = n.facing * P.dashSpeed; n.vy = 0; }
    else { const m = Math.hypot(dir, ay); n.vx = (dir / m) * P.dashSpeed; n.vy = (ay / m) * P.dashSpeed; }
  }

  if (startedDash || s.dashFrames > 0) {
    n.dashFrames = (startedDash ? P.dashFrames : s.dashFrames) - 1;
  } else {
    // the game's apex band (Velocity.y in (-50, 200) u/s): a floatier pull and a little extra top speed up here
    const atApex = !s.onGround && s.vy < P.apexWindow && s.vy > -P.apexWindow * 0.25;
    // horizontal: the game accelerates to the cap at the same rate on the ground and in the air (full air control),
    // and decelerates at that rate on the ground; the wall-jump lock freezes input so the kick carries.
    const cap = P.runMax + (atApex ? P.apexSpeedBonus : 0);
    if (wallLocked) {
      // keep the wall-jump horizontal velocity (no input, no friction) while the lock runs
    } else if (dir) {
      const acc = s.onGround ? P.runAccel : P.airAccel;
      n.vx = clamp(s.vx + dir * acc, -cap, cap);
    } else {
      const f = Math.sign(s.vx) * (s.onGround ? P.friction : P.airDrag);
      n.vx = Math.abs(s.vx) <= Math.abs(f) ? 0 : s.vx - f;
    }
    // a dash's burst does not outlive the dash
    if (!wallLocked && Math.abs(s.vx) > cap) n.vx = clamp(n.vx, -cap, cap);

    // gravity: the game multiplies it by fastFallMod once falling faster than fastFallThreshold, and lightens it near
    // the apex (jumpApexAntiGrav); terminal fall is clamped at fallMax.
    let g = P.gravity;
    if (!s.onGround) {
      if (s.vy < P.fastFallThreshold) g *= P.fastFallMod;
      else if (atApex) g *= 1 - P.apexAntiGrav;
    }
    n.vy = Math.max(-P.fallMax, s.vy - g);
    if (wallJumpUnlocked && !s.onGround && s.wall !== 0 && s.vy < 0 && ((s.wall < 0 && left) || (s.wall > 0 && right))) n.vy = Math.max(n.vy, -P.wallSlide);

    if (n.jumpBuffer > 0) {
      if (s.onGround || s.coyote > 0) { n.vy = P.jumpVel; n.jumpBuffer = 0; n.coyote = 0; n.onGround = false; jumpKind = 'jump'; }
      else if (wallJumpUnlocked && s.wall !== 0 && n.wallJumps > 0) {
        // the game kicks off the wall at full run speed, with a modest upward boost and an input lock
        n.vy = P.wallJumpY; n.vx = -s.wall * P.wallJumpX; n.facing = (-s.wall) as -1 | 1; n.jumpBuffer = 0; n.wallLock = P.wallLockFrames; jumpKind = 'wall';
        n.wallJumps--;
      }
      // air jump (the game zeroes a downward Velocity.y first, then sets it toward airJumpForce; lerps halfway when already rising)
      else if (s.airJumps > 0) { n.vy = s.vy < 0 ? P.airJumpVel : s.vy + (P.airJumpVel - s.vy) * 0.5; n.airJumps = s.airJumps - 1; n.jumpBuffer = 0; }
    }
    if (jumpReleased && n.vy > 0) n.vy *= P.jumpCut;
  }

  // A non-refilling box is still ground for movement and normal jumps.
  if (groundRefill) { n.airJumps = maxAirJumps; n.airDashes = maxAirDashes; n.wallJumps = P.wallJumps; }

  // Advance each platform only after its boxes can move, then carry the player.
  const plats = world.platforms ?? [];
  const hw = P.width / 2, H = P.height;
  const jumpBox = jumpKind && s.boxes?.find(box => box.spawn.inheritJump && (jumpKind === 'jump'
    ? boxRects(box).some(part => Math.abs(s.y - part.y - part.h) <= 1.5 && s.x + hw > part.x && s.x - hw < part.x + part.w)
    : touches(box, startBox)));
  let bx = s.x, by = s.y;
  const groupVisible = (group?: string): boolean => !group || (s.upgrades?.groups?.[group] ?? !world.upgrades?.hiddenGroups.includes(group));
  const allBoxes = world.physicsBoxes?.length ? boxStates(world.physicsBoxes, s.boxes ?? [], s.dashFrames > 0) : undefined;
  const boxes = allBoxes?.filter(b => groupVisible(b.spawn.group));
  let pb: Box[][] = [];
  let ridingPlatform = -1;
  let platformDelta: [number, number] = [0, 0];
  const history = (s.platformHistory ?? []).filter(sample => n.f - sample.frame <= 9);
  const inheritPlatform = (index: number, x: number, y: number, kind: 'jump' | 'wall' | 'walk'): void => {
    const config = plats[index]?.momentum;
    if (config?.inheritPlayer === false || (kind === 'jump' && config?.inheritJump === false)
      || (kind === 'wall' && config?.inheritWallJump === false) || (kind === 'walk' && config?.inheritWalkOff === false)) return;
    x *= (config?.inheritHorizontal ?? 100) / 100; y *= (config?.inheritVertical ?? 100) / 100;
    const previous = n.inheritedPlatform;
    if (previous && n.f - previous.frame < 30) {
      if (Math.hypot(previous.x, previous.y) >= Math.hypot(x, y)) return;
      momentumX -= previous.x; momentumY -= previous.y;
    }
    momentumX += x; momentumY += y;
    n.inheritedPlatform = { x, y, frame: n.f };
  };
  if (plats.length) {
    const old = plats.map((p, i) => s.mt?.[i] ?? p.initial ?? 0);
    const mt: number[] = [], boxTouch: boolean[] = [], touch: boolean[] = [];
    const active: boolean[] = [], direction: number[] = [], finished: boolean[] = [], reverseWait: number[] = [], initialWait: number[] = [];
    const before = plats.map((p, i) => groupVisible(p.group) ? p.boxAt(old[i]) : []);
    pb = [...before];
    const onBox = (b: Box): boolean => s.onGround && Math.abs(s.y - (b.y + b.h)) <= 1.5 && s.x + hw > b.x && s.x - hw < b.x + b.w;
    plats.forEach((p, i) => {
      let c = old[i], running = s.moverActive?.[i] ?? false, dir = s.moverDirection?.[i] ?? 1;
      let done = s.moverFinished?.[i] ?? false, wait = s.moverReverseWait?.[i] ?? 0;
      let firstWait = s.moverInitialWait?.[i] ?? p.initialWait ?? 0;
      const riding = before[i].some(onBox);
      const touching = before[i].some(b => s.x + hw >= b.x - 0.5 && s.x - hw <= b.x + b.w + 0.5 && s.y <= b.y + b.h + 0.5 && s.y + H >= b.y - 0.5);
      const boxOnTop = boxes?.some(box => before[i].some(tile => ridesMover(box, tile))) === true;
      let boxTouchHandled = boxOnTop;
      if (!groupVisible(p.group) || (s.upgrades?.unlocks.zipMovers ?? world.zipMoversUnlocked) === false) running = false;
      else if (p.motion) {
        const mode = p.activation;
        if (mode === 'auto' || (mode === 'trigger' && !!p.group && s.moverSignals?.includes(p.group))
          || ((mode === 'player' || mode === 'either') && touching && !s.moverTouch?.[i])
          || ((mode === 'box' || mode === 'either') && boxOnTop && !s.moverBoxTouch?.[i])) running = true;
        if (mode === 'occupied') running = riding || boxOnTop;
        if (wait > 0) wait--;
        else if (running && !done) {
          if (firstWait > 0) firstWait--;
          else {
            const next = clamp(c + dir, 0, p.cycle);
            c = p.limitClock?.(c, next) ?? next;
          }
        }
      } else {
        if (p.auto) c = (c + 1) % p.cycle;
        else if (c > 0) c = c + 1 >= p.cycle ? 0 : c + 1;
        else if (riding || (p.boxStarts && boxOnTop && !s.moverBoxTouch?.[i])) c = 1;
      }
      if (c !== old[i]) {
        const after = p.boxAt(c);
        const blocked = (box: Box): boolean => world.solidHits(box.x, box.y, box.w, box.h)
          || pb.some((tiles, j) => j !== i && tiles.some(tile => overlaps(box, tile)));
        if (!boxes || moveBoxesWithMover(boxes, before[i], after, blocked, p.carryBoxes !== false, p.pushBoxes !== false, p.momentum, i)) {
          pb[i] = after;
          if (p.motion && ((dir > 0 && c >= p.cycle) || (dir < 0 && c <= 0))) {
            if (p.motion === 'oneway') { running = false; done = true; }
            else { c = dir > 0 ? 0 : p.cycle; running = p.activation === 'auto' || p.activation === 'occupied'; }
          }
        } else {
          c = old[i];
          if (p.motion && p.reverse) { dir = -dir; wait = 6; }
          if (!p.motion && c === 0 && !s.moverBoxTouch?.[i]) boxTouchHandled = false;
        }
      }
      mt.push(c); boxTouch.push(boxTouchHandled); touch.push(touching);
      active.push(running); direction.push(dir); finished.push(done); reverseWait.push(wait); initialWait.push(firstWait);
    });
    n.mt = mt;
    n.moverBoxTouch = boxTouch;
    n.moverTouch = touch;
    n.moverActive = active;
    n.moverDirection = direction;
    n.moverFinished = finished;
    n.moverReverseWait = reverseWait;
    n.moverInitialWait = initialWait;
    n.moverImpact = [];
    for (let i = 0; i < plats.length; i++) {
      const b = before[i][0], a = pb[i][0];
      if (!a || !b) continue;
      const dx = a.x - b.x, dy = a.y - b.y;
      const riding = before[i].some(onBox);
      const wall = s.wall !== 0 && before[i].some(tile => touches(tile, startBox));
      if (riding || wall) history.push({ index: i, x: dx, y: dy, frame: n.f });
      const contact = pb[i].some(tile => touches(tile, startBox));
      n.moverImpact[i] = contact;
      if (!contact || s.moverImpact?.[i] || riding || !plats[i].momentum?.launchPlayer) continue;
      // The leading face of a moving platform supplies the impact, once per contact.
      const tile = pb[i].find(t => touches(t, startBox))!;
      const gapX = Math.min(tile.x + tile.w - startBox.x, startBox.x + startBox.w - tile.x);
      const gapY = Math.min(tile.y + tile.h - startBox.y, startBox.y + startBox.h - tile.y);
      const strength = (plats[i].momentum?.playerImpactStrength ?? 100) / 100;
      if (gapX < gapY && dx * (s.x - tile.x - tile.w / 2) > 0) momentumX += dx * strength;
      else if (gapY <= gapX && dy * (s.y + H / 2 - tile.y - tile.h / 2) > 0) momentumY += dy * strength;
    }
    for (let i = 0; i < plats.length; i++) {
      // the platform the player rides: every tile of it moves as one, so one tile's delta carries the player
      const bi = before[i].findIndex(onBox);
      if (bi < 0) continue;
      const b = before[i][Math.max(0, bi)], a = pb[i][Math.max(0, bi)];
      ridingPlatform = i; platformDelta = [a.x - b.x, a.y - b.y];
      const cx = s.x + (a.x - b.x), cy = a.y + a.h;
      if (!world.solidHits(cx - hw, cy, P.width, H)) { bx = cx; by = cy; }
      break;
    }
  }
  n.platformHistory = history;
  if (jumpKind && history.length && !(jumpBox && ridingPlatform < 0)) {
    const latest = history[history.length - 1];
    const best = history.filter(sample => sample.index === latest.index).reduce((a, b) => Math.hypot(a.x, a.y) >= Math.hypot(b.x, b.y) ? a : b);
    inheritPlatform(best.index, best.x, best.y, jumpKind);
  }
  const platHit = (x: number, y: number, w: number, h: number): Box | null => {
    for (const boxes of pb) for (const b of boxes) if (x < b.x + b.w && b.x < x + w && y < b.y + b.h && b.y < y + h) return b;
    return null;
  };
  const platRefills = (tile: Box | null): boolean => tile !== null && plats[pb.findIndex(tiles => tiles.includes(tile))]?.refreshAbilities !== false;
  const blocked = (b: Box): boolean => world.solidHits(b.x, b.y, b.w, b.h) || platHit(b.x, b.y, b.w, b.h) !== null;
  if (boxes) {
    const supports = (box: PhysicsBox, index: number): boolean => pb[index]?.some(tile => ridesMover(box, tile)) === true ||
      boxes.some(other => other !== box && other.y < box.y && ridesMover(box, other) && supports(other, index));
    for (const box of boxes) {
      if (box.carrier !== undefined && !box.carrierMoved) {
        const index = box.carrier;
        if (!pb[index]?.length) { delete box.carrier; box.carryVx = box.carryVy = 0; }
        else if (supports(box, index)) box.carryVx = box.carryVy = 0;
        else {
          const config = plats[index]?.momentum;
          const scale = config?.inheritBox ? (config.boxInheritStrength ?? 100) / 100 : 0;
          box.vx += (box.carryVx ?? 0) * scale; box.vy += (box.carryVy ?? 0) * scale;
          delete box.carrier; box.carryVx = box.carryVy = 0;
        }
      }
    }
    if (jumpBox && ridingPlatform < 0) {
      const strength = (jumpBox.spawn.inheritStrength ?? 100) / 100;
      momentumX += (jumpBox.vx + (jumpBox.carryVx ?? 0)) * strength;
      momentumY += (jumpBox.vy + (jumpBox.carryVy ?? 0)) * strength;
    }
    stepBoxes(boxes, blocked, { x: bx - hw, y: by, w: P.width, h: H }, slow, (axis, velocity) => {
      if (startedDash || s.dashFrames > 0) return;
      if (axis === 'x') momentumX += velocity; else momentumY += velocity;
    }, s.onGround);
    n.boxes = allBoxes;
  }
  else if (s.boxes) delete n.boxes;
  const boxHit = (x: number, y: number, w: number, h: number): PhysicsBox | undefined =>
    boxes?.find((b) => overlaps({ x, y, w, h }, b));
  const boxContact = (x: number, y: number, w: number, h: number, axis: 'x' | 'y', velocity: number) => {
    const owner = boxHit(x, y, w, h);
    if (!owner) return undefined;
    const extent = axis === 'x' ? 'w' : 'h';
    const parts = boxRects(owner).filter(part => overlaps(part, { x, y, w, h }));
    if (!parts.length) return undefined;
    const part = parts.reduce((a, b) => velocity > 0 ? a[axis] <= b[axis] ? a : b : a[axis] + a[extent] >= b[axis] + b[extent] ? a : b);
    return { owner, part };
  };
  // move one axis at a time; on a hit, rest flush against the cell edge (falling short of it would leave a gap that grows with speed).
  // a slow-mo zone scales this frame's travel (not the stored velocity, so leaving the zone resumes full speed).
  const mvx = (n.vx + momentumX) * slow, mvy = (n.vy + momentumY) * slow;
  const dashing = startedDash || s.dashFrames > 0;
  let refillBox = false;
  let nx = bx + mvx;
  if (world.solidHits(nx - hw, by, P.width, H)) {
    const cand = mvx > 0 ? Math.floor((nx + hw) / CELL) * CELL - hw : (Math.floor((nx - hw) / CELL) + 1) * CELL + hw;
    nx = !world.solidHits(cand - hw, by, P.width, H) && Math.abs(cand - bx) <= Math.abs(mvx) ? cand : bx;
    n.vx = 0;
  }
  const side = platHit(nx - hw, by, P.width, H);
  if (side) {
    if (plats[pb.findIndex(tiles => tiles.includes(side))]?.motion) refillBox = platRefills(side);
    const toLeft = mvx > 0 || (mvx === 0 && nx < side.x + side.w / 2);
    nx = toLeft ? side.x - hw : side.x + side.w + hw;
    if (n.vx !== 0 && (n.vx > 0) === toLeft) n.vx = 0;
  }
  const sideContact = boxContact(nx - hw, by, P.width, H, 'x', nx - bx);
  if (sideContact && boxes && nx !== bx) {
    const boxSide = sideContact.owner;
    refillBox = boxSide.spawn.refreshAbilities === true;
    const right = nx > bx;
    const edge = right ? sideContact.part.x - hw : sideContact.part.x + sideContact.part.w + hw;
    const beforeX = boxSide.x;
    const direction = right ? 1 : -1;
    if ((dashing ? mvx : dir) * direction > 0) {
      if (dashing) launchBox(boxSide, mvx, mvy);
      const wallSliding = wallJumpUnlocked && !n.onGround && !wallLocked && n.vy <= P.apexWindow;
      pushBox(boxSide, nx - edge, boxes, blocked, slow, dashing, wallSliding);
    }
    const movedEdge = edge + boxSide.x - beforeX;
    const contact = right ? Math.max(bx, movedEdge) : Math.min(bx, movedEdge);
    const nextX = right ? Math.min(nx, contact) : Math.max(nx, contact);
    if (Math.abs(nextX - nx) > 1e-6) n.vx = 0;
    nx = nextX;
  }
  let ny = by + mvy;
  let onGround = false;
  let groundRefills = false;
  if (world.solidHits(nx - hw, ny, P.width, H)) {
    const cand = mvy <= 0 ? (Math.floor(ny / CELL) + 1) * CELL : Math.floor((ny + H) / CELL) * CELL - H;
    if (mvy <= 0) { onGround = true; groundRefills = true; }
    ny = !world.solidHits(nx - hw, cand, P.width, H) && Math.abs(cand - by) <= Math.abs(mvy) ? cand : by;
    n.vy = 0;
  }
  const platform = platHit(nx - hw, ny, P.width, H);
  const verticalContact = platform ? undefined : boxContact(nx - hw, ny, P.width, H, 'y', mvy);
  const verticalBox = verticalContact?.owner;
  const hit = platform ?? verticalContact?.part;
  if (hit) {
    if (dashing && verticalBox && (mvy < 0 ? by >= hit.y + hit.h - 1.5 : mvy > 0 && by + H <= hit.y + 1.5))
      launchBox(verticalBox, mvx, mvy);
    if (mvy <= 0 && by >= hit.y + hit.h - 1.5) { ny = hit.y + hit.h; onGround = true; n.vy = 0; }
    else if (mvy > 0 || by + H <= hit.y + 1.5) { ny = hit.y - H; if (n.vy > 0) n.vy = 0; }
    else { ny = hit.y + hit.h; onGround = true; n.vy = 0; }
    if (onGround && ny === hit.y + hit.h) {
      const refillTop = verticalBox?.spawn.refreshAbilities === true;
      refillBox ||= refillTop;
      groundRefills ||= platRefills(platform) || refillTop;
    }
  }
  n.x = nx; n.y = ny; n.onGround = onGround;
  if (Math.abs(nx - bx - mvx) > 0.01) momentumX = 0;
  if (Math.abs(ny - by - mvy) > 0.01) momentumY = 0;
  if (!jumpKind && !dashing) {
    const leaving = ridingPlatform >= 0 ? ridingPlatform : n.moverTouch?.findIndex((contact, i) => contact && !pb[i].some(tile => touches(tile, playerBox(n, P))) ) ?? -1;
    if (leaving >= 0 && !pb[leaving].some(tile => touches(tile, playerBox(n, P)))) {
      const sample = history.findLast(item => item.index === leaving && item.frame === n.f);
      inheritPlatform(leaving, sample?.x ?? platformDelta[0], sample?.y ?? platformDelta[1], 'walk');
    }
  }
  n.momentumX = momentumX; n.momentumY = momentumY;
  n.groundRefills = onGround && groundRefills;

  const box = playerBox(n, P);
  const leftPlatform = platHit(box.x - 1, box.y, 1, box.h), rightPlatform = platHit(box.x + box.w, box.y, 1, box.h);
  const leftSolid = world.solidHits(box.x - 1, box.y, 1, box.h), rightSolid = world.solidHits(box.x + box.w, box.y, 1, box.h);
  const leftWall = leftSolid || leftPlatform !== null, rightWall = rightSolid || rightPlatform !== null;
  const leftBox = boxHit(box.x - 1, box.y, 1, box.h), rightBox = boxHit(box.x + box.w, box.y, 1, box.h);
  n.wall = leftWall || leftBox ? -1 : rightWall || rightBox ? 1 : 0;
  if (leftSolid || rightSolid || platRefills(leftPlatform) || platRefills(rightPlatform)) n.wallJumps = P.wallJumps;
  const zipRefill = [leftPlatform, rightPlatform].some(tile => tile !== null && plats[pb.findIndex(tiles => tiles.includes(tile))]?.motion && platRefills(tile));
  if (refillBox || zipRefill || leftBox?.spawn.refreshAbilities === true || rightBox?.spawn.refreshAbilities === true) {
    n.airJumps = maxAirJumps; n.airDashes = maxAirDashes; n.wallJumps = P.wallJumps;
  }

  if (world.hazards.some((h) => overlaps(box, h))) n.dead = true;
  if (!world.upgrades && world.end && overlaps(box, world.end)) n.won = true;
  if (world.deathY !== undefined && n.y < world.deathY) n.dead = true;

  // zone effects: kill / wind every frame inside; launch / teleport / refill once as the player crosses in
  n.moverSignals = [];
  n.moverUsedZones = [...(s.moverUsedZones ?? [])];
  if (zones.length) {
    let windX = 0, windY = 0;
    for (let i = 0; i < zones.length; i++) {
      if (!inside[i]) continue;
      const z = zones[i], entered = !(s.zin?.[i]);
      if (entered && z.resetMovers) {
        if (n.boxes && world.physicsBoxes) n.boxes = boxStates(world.physicsBoxes, n.boxes, dashing, true);
        for (let j = 0; j < plats.length; j++) {
          const p = plats[j];
          if (!p.resetCourse) continue;
          for (const box of n.boxes ?? []) {
            if (box.carrier === j) { delete box.carrier; box.carryVx = box.carryVy = 0; }
            if (box.zipImpact === j) delete box.zipImpact;
          }
          n.platformHistory = n.platformHistory?.filter(sample => sample.index !== j);
          n.mt[j] = p.initial ?? 0;
          n.moverActive![j] = false;
          n.moverFinished![j] = false;
          n.moverDirection![j] = 1;
          n.moverReverseWait![j] = 0;
          n.moverInitialWait![j] = p.initialWait ?? 0;
        }
      }
      if (entered && z.enterMoverGroup && (!z.moverOnce || !n.moverUsedZones[i])) {
        n.moverSignals.push(z.enterMoverGroup);
        n.moverUsedZones[i] = true;
      }
      if (z.insideKill) n.dead = true;
      if (z.insideWind) { windX += z.insideWind[0]; windY += z.insideWind[1]; }
      if (entered) applyPlayerZone(n, z, maxAirJumps, maxAirDashes);
    }
    if (windX || windY) { n.vx += windX; n.vy += windY; }
  }
  if (n.msgUntil !== undefined && n.f >= n.msgUntil) { n.msg = undefined; n.msgUntil = undefined; }
  // The editor previews the native devices' interactions; Test in Game uses
  // the original Unity scripts, including orb animations and time stop.
  const nativeGroupVisible = (g?: string) => !g || (s.upgrades?.groups[g] ?? !world.hiddenGroups?.includes(g));
  n.cameraTarget = undefined;
  n.teleportHeld = up || down;
  let teleported = false;
  for (const z of zones) {
    if (!z.nativeOrb && !z.nativeTeleport && !z.insideCamera) continue;
    if (!nativeGroupVisible(z.nativeGroup) || !overlaps(playerBox(n, P0), z.box)) continue;
    if (z.insideCamera) n.cameraTarget = z.insideCamera;
    const orb = z.nativeOrb;
    if (orb && (s.upgrades?.unlocks.refreshers ?? world.nativeOrbsUnlocked) && (n.orbReady?.[orb.id] ?? 0) <= n.f) {
      const dash = orb.dash && n.airDashes < maxAirDashes, jump = orb.jump && n.airJumps < maxAirJumps;
      if (dash || jump) {
        if (dash) { n.airDashes = maxAirDashes; n.dashCooldown = 0; }
        if (jump) n.airJumps = maxAirJumps;
        n.wallJumps = P.wallJumps;
        n.orbReady = { ...n.orbReady, [orb.id]: n.f + 120 };
      }
    }
    const tp = z.nativeTeleport;
    if (!tp || !(s.upgrades?.unlocks.teleporters ?? world.nativeTeleportersUnlocked)) continue;
    if (!n.visitedTeleporters?.includes(tp.id)) n.visitedTeleporters = [...(n.visitedTeleporters ?? []), tp.id];
    if (!teleported && !s.teleportHeld && (tp.up ? up : down) && nativeGroupVisible(tp.group) && (!tp.requireDiscovery || n.visitedTeleporters.includes(tp.partner))) {
      n.x += tp.dx; n.y += tp.dy; teleported = true;
    }
  }
  if (world.upgrades && !n.dead) stepUpgrades(s, n, startBox, box, world.upgrades, P0);
  n.zin = inside;
  return n;
}
