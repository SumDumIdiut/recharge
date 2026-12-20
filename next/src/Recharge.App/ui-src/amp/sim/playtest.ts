/** Playtest mode: drops a simulated player at the spawn and runs it at the fixed 60 Hz step, over the editor canvas. Decoupled from the editor's tools. */
import { COURSE, GATE_LIFT, SPAWN_LIFT, gate, gatePoint } from '../content/course.js';
import type { Camera } from '../core/camera.js';
import type { AmpMap } from '../core/map.js';
import { playerRulesOf } from '../model.js';
import { CELL } from '../core/types.js';
import { emptyAtlas, type Atlas } from '../atlas.js';
import { drawMoverBody, type Mover } from '../content/mover.js';
import { boxTiles, drawBoxTiles } from '../content/physicsBoxes.js';
import { drawUpgradeBox, priceText } from '../content/upgradeBoxes.js';
import { newUpgradeState } from './upgrades.js';
import { Controller } from './controller.js';
import { CONFIDENCE, DT, physicsFor, type Physics, type PlayerRules } from './physics.js';
import { boxStates } from './physicsBoxes.js';
import { playerBox, startState, step, stateTag, type Box, type SimState, type World } from './step.js';
import { Trail } from './trail.js';
import { buildWorld } from './world.js';

export class Playtest {
  /** Playtest mode is engaged: the trail and player are drawn and the key listeners are live, whether or not the sim is ticking. */
  active = false;
  /** The sim is advancing (false while paused). */
  running = false;
  state: SimState;
  trail = new Trail();
  physics: Physics;
  deaths = 0;
  /** Frames the finish took, once won. */
  finished: number | null = null;
  private map: AmpMap;
  private world: World;
  /** The map changed under the sim (an edit while playing); the world is rebuilt before the next tick. */
  private worldDirty = false;
  private spawn: { x: number; y: number };
  private ctl = new Controller();
  private acc = 0;
  private last = 0;
  private raf = 0;
  private follow = true;
  private camera: Camera;
  /** The editor's zoom when the run began, restored on stop; a Camera-zoom trigger scales it while inside. */
  private baseZoom = 1;
  private redraw: () => void;
  private onStop: () => void;
  private onState: () => void;
  private listeners: Array<[string, (e: any) => void]> = [];

  constructor(map: AmpMap, camera: Camera, redraw: () => void, onStop: () => void, onState: () => void = () => {}) {
    this.map = map;
    this.camera = camera;
    this.redraw = redraw;
    this.onStop = onStop;
    this.onState = onState;
    this.physics = physicsFor(null);
    this.world = buildWorld(map);
    this.spawn = { x: 0, y: 0 };
    this.state = startState(0, 0);
  }

  /** Where a run begins: the spawn, else the start gate, else the world origin. */
  static spawnPoint(map: AmpMap): { x: number; y: number } {
    const sp = gate(map, 'spawn') || gate(map, 'start');
    if (!sp) return { x: CELL / 2, y: 2 * CELL };
    const [x, y] = gatePoint(sp, gate(map, 'spawn') ? SPAWN_LIFT : GATE_LIFT);
    // the spawn/gate heights are where the player's origin sits; the simulated player stands with its feet at the cell's bottom
    return { x, y: sp.y * CELL };
  }

  start(): void {
    if (this.active) return;
    this.world = buildWorld(this.map);
    this.worldDirty = false;
    this.physics = physicsFor(playerRulesOf(this.map) as PlayerRules);
    this.spawn = Playtest.spawnPoint(this.map);
    this.baseZoom = this.camera.zoom;
    this.reset(true);
    this.active = true;
    this.running = true;
    const on = (type: string, fn: (e: any) => void): void => { window.addEventListener(type, fn, true); this.listeners.push([type, fn]); };
    on('keydown', (e: KeyboardEvent) => this.key(e, true));
    on('keyup', (e: KeyboardEvent) => this.key(e, false));
    on('blur', () => this.ctl.clear());
    this.last = performance.now();
    this.acc = 0;
    this.raf = requestAnimationFrame((t) => this.frame(t));
    this.onState();
    this.redraw();
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const [t, f] of this.listeners) window.removeEventListener(t, f, true);
    this.listeners = [];
    this.ctl.clear();
    this.camera.zoom = this.baseZoom; // undo any Camera-zoom trigger
    this.onStop();
    this.redraw();
  }

  /** Freeze the sim but keep playtest mode on: the trail and player stay on screen and the listeners stay live, so it can resume. */
  pause(): void {
    if (!this.active || !this.running) return;
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.ctl.clear();
    this.onState();
    this.redraw();
  }

  /** Continue a paused run from where it froze. */
  resume(): void {
    if (!this.active || this.running) return;
    this.running = true;
    this.last = performance.now();
    this.acc = 0;
    this.raf = requestAnimationFrame((t) => this.frame(t));
    this.onState();
    this.redraw();
  }

  togglePause(): void { if (this.running) this.pause(); else this.resume(); }

  /** Note that the map was edited while playing; the collision world is rebuilt before the next tick. */
  markDirty(): void { this.worldDirty = true; }

  /** Back to the spawn. `clearTrail` also wipes the path. */
  reset(clearTrail = false, died = false): void {
    const old = this.state;
    this.state = startState(this.spawn.x, this.spawn.y, this.physics);
    if (this.world.upgrades) {
      this.state.upgrades = !clearTrail && old.upgrades ? { ...old.upgrades, activeCourse: undefined, completed: undefined, nextBuy: {} } : newUpgradeState(this.world.upgrades);
      if (!clearTrail && old.upgrades) {
        this.state.maxAirJumps = old.maxAirJumps; this.state.maxAirDashes = old.maxAirDashes; this.state.dashOn = old.dashOn; this.state.wallOn = old.wallOn;
        this.state.airJumps = old.maxAirJumps ?? this.physics.airJumps; this.state.airDashes = old.maxAirDashes ?? this.physics.airDashes;
      }
    }
    if (!clearTrail) {
      this.state.visitedTeleporters = old.visitedTeleporters;
      if (old.orbReady) this.state.orbReady = Object.fromEntries(Object.entries(old.orbReady).map(([id, ready]) => [id, Math.max(0, ready - old.f)]));
      if (this.world.physicsBoxes?.length) this.state.boxes = boxStates(this.world.physicsBoxes, old.boxes ?? [], false, true);
      const platforms = this.world.platforms ?? [];
      const keep = (i: number) => platforms[i].motion && !(died ? platforms[i].resetDeath : platforms[i].resetCourse);
      for (const box of this.state.boxes ?? []) {
        if (box.carrier !== undefined && !keep(box.carrier)) { delete box.carrier; box.carryVx = box.carryVy = 0; }
        if (box.zipImpact !== undefined && !keep(box.zipImpact)) delete box.zipImpact;
      }
      this.state.mt = platforms.map((p, i) => keep(i) ? old.mt?.[i] ?? p.initial ?? 0 : p.initial ?? 0);
      this.state.moverDirection = platforms.map((_p, i) => keep(i) ? old.moverDirection?.[i] ?? 1 : 1);
      this.state.moverActive = platforms.map((_p, i) => keep(i) && old.moverActive?.[i] === true || false);
      this.state.moverFinished = platforms.map((_p, i) => keep(i) && old.moverFinished?.[i] === true || false);
      this.state.moverReverseWait = platforms.map((_p, i) => keep(i) ? old.moverReverseWait?.[i] ?? 0 : 0);
      this.state.moverInitialWait = platforms.map((p, i) => keep(i) ? old.moverInitialWait?.[i] ?? p.initialWait ?? 0 : p.initialWait ?? 0);
      this.state.moverUsedZones = old.moverUsedZones;
    }
    this.finished = null;
    if (clearTrail) { this.trail.clear(); this.deaths = 0; }
  }

  private key(e: KeyboardEvent, down: boolean): void {
    if (!this.active) return;
    // typing in a field (editing a placed thing's options while playing) is not a game input
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (down) {
      if (e.code === 'Escape') { e.preventDefault(); e.stopPropagation(); this.stop(); return; }
      if (e.code === 'KeyT') { e.preventDefault(); e.stopPropagation(); this.togglePause(); return; }
      if (e.code === 'KeyR') { e.preventDefault(); e.stopPropagation(); this.reset(false); if (!this.running) this.resume(); else this.redraw(); return; }
      if (e.code === 'KeyC') { e.preventDefault(); e.stopPropagation(); this.trail.clear(); this.redraw(); return; }
      if (e.code === 'KeyF') { e.preventDefault(); e.stopPropagation(); this.follow = !this.follow; return; }
      if (this.ctl.down(e.code)) { e.preventDefault(); e.stopPropagation(); }
    } else this.ctl.up(e.code);
  }

  private frame(now: number): void {
    if (!this.active || !this.running) return;
    if (this.worldDirty) { this.world = buildWorld(this.map); this.worldDirty = false; }
    this.acc += Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    while (this.acc >= DT) { this.tick(this.ctl.mask()); this.acc -= DT; }
    // a Camera-zoom trigger pulls the view out (size>1 = see further); 1 restores the editor's zoom
    this.camera.zoom = this.baseZoom / Math.max(0.1, this.state.zoom ?? 1);
    if (this.follow) {
      const target = this.state.cameraTarget ?? [this.state.x, this.state.y + 40];
      this.camera.x += (target[0] - this.camera.x) * 0.12;
      this.camera.y += (target[1] - this.camera.y) * 0.12;
    }
    this.redraw();
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  /** One fixed frame with an input mask (also how tests and replays drive it). */
  tick(input: number): void {
    if (this.state.won) return;
    this.state = step(this.state, input, this.world, this.physics);
    this.trail.add(this.state.x, this.state.y, stateTag(this.state));
    if (this.state.dead) { this.trail.die(this.state.x, this.state.y); this.deaths++; this.reset(false, true); }
    else if (this.state.won && this.finished === null) this.finished = this.state.f;
  }

  /** The moving platforms where they are right now: one entry per mover (a body + its tile boxes). */
  platformsAt(): Array<{ boxes: Box[]; look: unknown }> {
    return (this.world.platforms ?? []).map((p, i) => ({ boxes: p.group && this.state.upgrades?.groups?.[p.group] === false ? [] : p.boxAt(this.state.mt?.[i] ?? p.initial ?? 0), look: p.look }));
  }

  draw(ctx: CanvasRenderingContext2D, cam: Camera, atlas?: Atlas): void {
    if (atlas) {
      for (const box of this.world.upgrades?.boxes ?? []) {
        if (box.value.group && this.state.upgrades?.groups?.[box.value.group] === false) continue;
        const [x, y] = cam.toScreen(box.x, box.y);
        drawUpgradeBox({ ctx, atlas }, box.value, x, y, cam.zoom, this.state.upgrades?.bought[box.id] ?? 0);
      }
      for (const p of this.platformsAt()) {
        if (!p.boxes.length) continue;
        // the body renders from its bounds: the tiles' lowest x and their highest top
        const x = Math.min(...p.boxes.map((b) => b.x)), top = Math.max(...p.boxes.map((b) => b.y + b.h));
        const [x0, y0] = cam.toScreen(x, top);
        drawMoverBody({ ctx, atlas }, x0, y0, p.look as Mover, CELL * cam.zoom, 1);
      }
    }
    for (const box of this.state.boxes ?? this.world.physicsBoxes ?? []) {
      const group = 'spawn' in box ? box.spawn.group : box.group;
      if (group && this.state.upgrades?.groups?.[group] === false) continue;
      const [x, y] = cam.toScreen(box.x, box.y + box.h);
      drawBoxTiles(ctx, atlas ?? emptyAtlas, x, y, CELL * cam.zoom, box.tiles ?? boxTiles({ widthTiles: box.w / CELL, heightTiles: box.h / CELL }));
    }
    this.trail.draw(ctx, cam);
    const b = playerBox(this.state, this.physics);
    const [x0, y0] = cam.toScreen(b.x, b.y + b.h), [x1, y1] = cam.toScreen(b.x + b.w, b.y);
    ctx.fillStyle = this.state.dashFrames > 0 ? '#dc72ec' : '#f9ffe4';
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 2;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    // a Message trigger's text, centred near the top while it lasts
    if (this.state.msg && (this.state.msgUntil === undefined || this.state.f < this.state.msgUntil)) {
      ctx.font = '700 20px system-ui, sans-serif';
      ctx.textAlign = 'center';
      const tw = ctx.measureText(this.state.msg).width;
      ctx.fillStyle = 'rgba(16,18,20,0.82)';
      ctx.fillRect(cam.width / 2 - tw / 2 - 16, 24, tw + 32, 36);
      ctx.fillStyle = '#f9ffe4';
      ctx.fillText(this.state.msg, cam.width / 2, 48);
      ctx.textAlign = 'left';
    }
    // HUD
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(16,18,20,0.8)';
    ctx.fillRect(12, cam.height - 70, 520, 58);
    ctx.fillStyle = '#f9ffe4';
    const courseFinish = this.state.upgrades?.completed ? this.state.upgrades.lastRunFrames : undefined;
    const t = ((this.finished ?? courseFinish ?? this.state.f) / 60).toFixed(2);
    const label = this.finished !== null || courseFinish !== undefined ? 'FINISHED ' : this.running ? 'PLAYTEST ' : 'PAUSED ';
    const wallJumps = (this.state.wallOn ?? this.physics.wallJumpUnlocked) ? this.state.wallJumps : 0;
    ctx.fillText(label + t + 's   deaths ' + this.deaths + '   air jumps ' + this.state.airJumps + '   wall jumps ' + wallJumps + '   dashes ' + this.state.airDashes, 22, cam.height - 48);
    ctx.fillStyle = 'rgba(249,255,228,0.65)';
    ctx.fillText('Arrows/WASD move · Space/Z jump · Shift/X dash · T pause · R reset · C clear trail · F follow · Esc stop', 22, cam.height - 28);
    ctx.fillText('physics: ' + (Object.values(CONFIDENCE).includes('uncalibrated') ? 'approximate (uncalibrated)' : 'calibrated') + '; abilities from the map rules', 22, cam.height - 14);
    if (this.state.upgrades) {
      ctx.fillStyle = 'rgba(16,18,20,0.8)'; ctx.fillRect(12, cam.height - 100, 520, 26);
      ctx.fillStyle = '#ffb347'; ctx.fillText(Object.entries(this.state.upgrades.currencies).map(([name, value]) => name + ' ' + priceText(value)).join('  ·  '), 22, cam.height - 82, 500);
    }
  }

  has(layer: string): boolean { return layer === COURSE; }
}
