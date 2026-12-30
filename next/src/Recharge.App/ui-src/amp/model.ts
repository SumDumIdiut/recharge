/**
 * The map file: conversion between the AmpMap document and the JSON the game's map loader reads (MapDefinition.cs).
 * Each content type writes and reads its own layer (content/*); this assembles the file around them.
 *
 * Coordinates: a cell (cx, cy) covers level x in [cx*32, cx*32+32) and y in [cy*32, cy*32+32), y up; the game paints
 * a map's tiles at exactly those cells.
 */
import { CONTENT, contentOfLayer } from './content/index.js';
import { JsonSink } from './content/sink.js';
import { registerNodeDefs } from './nodes/content.js';
import { AmpMap } from './core/map.js';
import { contentLayerOf, type EditorLayer } from './core/layers.js';
import { CELL, type Json } from './core/types.js';
import { isConsumedObject } from './core/foreign.js';
import { isBaseLevelExport, NATIVE_TILES, readNativeTiles, untouchedBaseLayers } from './content/nativeTiles.js';
import { BACKDROPS } from './backdrop.js';

export { CELL, cellKey, parseKey } from './core/types.js';
export { GATE_LIFT, SPAWN_LIFT, END_LIFT, START_LIFT } from './content/course.js';
export { AmpMap } from './core/map.js';

export const FORMAT = 3;
const DEFAULT_PLAYER: Json = { dashes: 0, airJumps: 0, wallJump: false, blockSwap: false, omniDash: false, zipMovers: true, refreshers: false, teleporters: true, cash: 100 };

// Imported maps may specify these same rules through global upgrade and
// currency dictionaries. The loader applies those entries last.
const RULE_OVERRIDES = [
  ['zipMovers', 'upgrades', 'zipMoversUnlocked', '16'], ['refreshers', 'upgrades', 'unlockJiggleDrops', '19'],
  ['teleporters', 'upgrades', 'unlockTeleporters', '26'], ['cash', 'currencies', 'Cash', '0'],
] as const;

/** Old map files can omit individual rules, which the game fills in on load. */
export function playerRulesOf(map: AmpMap): Json {
  const raw = map.raw?.player as Json | undefined;
  const defaults = raw ? { ...DEFAULT_PLAYER, dashes: 1, airJumps: 1, wallJump: true, refreshers: true, cash: 0 } : DEFAULT_PLAYER;
  const rules: Json = { ...defaults, ...raw, personalLight: raw?.personalLight ?? (map.raw?.overlay ? raw?.light === true : true) };
  for (const [key, group, name, number] of RULE_OVERRIDES) {
    const dict = raw?.[group] as Json | undefined;
    const entry = dict && Object.keys(dict).filter(k => k.toLowerCase() === name.toLowerCase() || k === number).at(-1);
    if (entry && typeof dict![entry] === 'number') rules[key] = key === 'cash' ? Math.max(0, dict![entry] as number) : dict![entry] !== 0;
  }
  return rules;
}

export function setPlayerRule(map: AmpMap, key: string, value: boolean | number): void {
  const rules = ((map.raw ||= {}).player ||= { ...DEFAULT_PLAYER }) as Json;
  rules[key] = value;
  for (const [rule, group, name, number] of RULE_OVERRIDES) {
    if (rule !== key) continue;
    const dict = rules[group] as Json | undefined;
    const entry = dict && Object.keys(dict).filter(k => k.toLowerCase() === name.toLowerCase() || k === number).at(-1);
    if (entry) dict![entry] = typeof value === 'boolean' ? (value ? Math.max(1, Number(dict![entry]) || 0) : 0) : value;
  }
}

export function emptyMap(name = 'Untitled map'): AmpMap { return new AmpMap(name); }

/**
 * The map as the game's JSON. Plain tiles go to `tileLayers` (runs of [y, x, n, name index, matrix index]); anything a name
 * alone cannot carry goes in the group's objects. `amp` holds each layer's own values so a reload is exact.
 */
export function toMapJson(map: AmpMap): Json {
  const raw: Json = map.raw ? (JSON.parse(JSON.stringify(map.raw)) as Json) : {};
  const native = isBaseLevelExport(raw);
  const sink = new JsonSink(native && Array.isArray(raw.mats) ? raw.mats as number[][] : []);
  for (const c of CONTENT) c.toJson(map, sink);

  const out: Json = { formatVersion: 1, ...raw, name: map.name, description: map.description };
  // the map's own uploaded images, by file name (the bytes live in the map's assets/ folder, written by the bridge on save)
  out.images = map.images.map((i) => i.name);
  // the map's own imported music, by file name (copied into the map's assets/ folder by the bridge on save)
  if (map.musicFiles.length || Array.isArray(raw.musicFiles)) out.musicFiles = map.musicFiles.map((m) => m.name);
  out.customImages = Array.isArray(raw.customImages) ? raw.customImages : [];
  out.levelOrigin = Array.isArray(raw.levelOrigin) ? raw.levelOrigin : [0, 9];
  // Content can request an unlock (e.g. a zip mover), but a map creator's
  // explicitly configured starting rules take precedence.
  out.player = { ...((raw.player as Json | undefined) ?? DEFAULT_PLAYER), ...sink.player, ...(raw.player as Json | undefined) };
  out.music = raw.music ?? 'level';
  out.background = raw.background ?? 'level';
  const { layers, mats } = sink.tileLayers();
  out.tileLayers = native ? [...untouchedBaseLayers(raw), ...layers] : layers;
  out.mats = mats;
  out.startZone = typeof raw.startZone === 'number' ? raw.startZone : 0;

  const groups = Array.isArray(raw.groups) ? (raw.groups as Json[]) : [];
  const group: Json = { ...(groups[0] || {}) };
  const keep = Array.isArray(group.objects) ? (group.objects as Json[]).filter((o) => !(o && o.amp === true)) : [];
  group.objects = [...keep, ...sink.objects];
  // the fields the course writes are rewritten in a fixed order, so the same map always writes the same file
  // (the first complete course's reward when there is one, else the file's own)
  const reward = sink.group.reward ?? group.reward ?? { currency: 'Cash', amount: 10 };
  for (const k of ['startX', 'startY', 'endX', 'endY', 'spawnX', 'spawnY', 'spawns', 'gates', 'reward', 'courses']) delete group[k];
  const { courses: courseList, reward: _reward, ...fields } = sink.group;
  Object.assign(group, fields);
  group.reward = reward;
  group.courses = courseList ?? [];
  out.groups = [group, ...groups.slice(1)];
  // groups that start hidden: only those something still belongs to (the old editor's withGroups)
  const used = new Set(sink.objects.map((o) => o.group).filter((g) => typeof g === 'string' && g));
  const hidden = map.hiddenGroups.filter((g) => used.has(g));
  delete out.hiddenGroups;
  if (hidden.length) out.hiddenGroups = hidden;

  // every data layer as [key, value] pairs, sorted so the same map always writes the same file
  const ampLayers: Record<string, Array<[string, unknown]>> = {};
  for (const [id, data] of Object.entries(map.layers)) {
    if (data.size === 0 || contentLayerOf(id) === NATIVE_TILES) continue;
    ampLayers[id] = [...data.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }
  out.amp = { version: FORMAT, layerDefs: map.layerDefs, backdrop: map.backdrop, parallax: map.parallax, ...(native ? { nativeTiles: true } : {}), ...(map.hiddenGroups.length ? { hiddenGroups: map.hiddenGroups } : {}), ...(Object.keys(sink.nodeDefs).length ? { nodeDefs: sink.nodeDefs } : {}), layers: ampLayers };
  return out;
}

/** Read a map file back. A file with no `amp` block (made elsewhere) loads the ground tiles it names. */
export function fromMapJson(json: Json): AmpMap {
  const native = isBaseLevelExport(json);
  const map = new AmpMap(typeof json.name === 'string' ? json.name : 'Untitled map');
  map.description = typeof json.description === 'string' ? json.description : '';
  map.raw = json;
  // the map's own image file names; their data URLs (for drawing) are filled in later from the map's assets/ folder (pages/amp.ts)
  if (Array.isArray(json.images)) map.images = (json.images as unknown[]).filter((n): n is string => typeof n === 'string' && n.length > 0).map((name) => ({ name, url: '' }));
  if (Array.isArray(json.musicFiles)) map.musicFiles = (json.musicFiles as unknown[]).filter((n): n is string => typeof n === 'string' && n.length > 0).map((name) => ({ name }));
  const amp = json.amp as { layerDefs?: EditorLayer[]; backdrop?: string; parallax?: boolean; hiddenGroups?: unknown; nodeDefs?: Record<string, unknown>; layers?: Record<string, Array<[string, unknown]>> } | undefined;
  if (amp?.nodeDefs) registerNodeDefs(amp.nodeDefs);
  if (amp && typeof amp.backdrop === 'string' && BACKDROPS.some((b) => b.id === amp.backdrop)) map.backdrop = amp.backdrop;
  if (amp && typeof amp.parallax === 'boolean') map.parallax = amp.parallax;
  if (amp && Array.isArray(amp.hiddenGroups)) map.hiddenGroups = amp.hiddenGroups.filter((g): g is string => typeof g === 'string' && g.length > 0);
  if (amp?.layers && typeof amp.layers === 'object') {
    // version 2 and 3: every data layer of a known content type, as saved
    if (Array.isArray(amp.layerDefs) && amp.layerDefs.length) map.layerDefs = amp.layerDefs.map((l) => ({ ...l }));
    const known = new Set(CONTENT.map((c) => c.layer));
    for (const [id, pairs] of Object.entries(amp.layers)) {
      if (!known.has(contentLayerOf(id)) || !Array.isArray(pairs)) continue;
      const data = map.layer(id);
      for (const [k, v] of pairs) data.set(k, v);
    }
  } else {
    for (const c of CONTENT) {
      if (native && ['blocks', 'spikes', 'vines', 'arrows'].includes(c.id)) continue;
      c.fromJson(json, map);
    }
    // what the content types turned into cells is written back from those cells, so drop it from the file's own object list
    // (kept, a deleted tile or sign would come back on the next save, and the rest would be written twice)
    const group = Array.isArray(json.groups) ? (json.groups[0] as Json | undefined) : undefined;
    if (group && Array.isArray(group.objects)) {
      map.raw = { ...json, groups: [{ ...group, objects: (group.objects as unknown[]).filter((o) => !isConsumedObject(o)) }, ...(json.groups as Json[]).slice(1)] };
    }
  }
  if (native) readNativeTiles(json, map);
  return map;
}

/** Same values in every layer (the round-trip check). */
export function sameMap(a: AmpMap, b: AmpMap): boolean {
  const ids = new Set([...Object.keys(a.layers), ...Object.keys(b.layers)]);
  for (const id of ids) {
    const x = a.layers[id], y = b.layers[id];
    const sx = x?.size ?? 0, sy = y?.size ?? 0;
    if (sx !== sy) return false;
    if (x) for (const [k, v] of x) if (JSON.stringify(y?.get(k)) !== JSON.stringify(v)) return false;
  }
  return true;
}

/** The cell bounds (x1/y1 exclusive) of everything painted and the course, or null for an empty map. */
export function mapBounds(map: AmpMap): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [id, data] of Object.entries(map.layers)) {
    const course = id === 'course';
    const bounds = contentOfLayer(id)?.bounds;
    for (const [k, v] of data) {
      let cx: number, cy: number;
      if (course) { const g = v as { x?: number; y?: number }; if (!Number.isFinite(g?.x) || !Number.isFinite(g?.y)) continue; cx = g.x as number; cy = g.y as number; }
      else { const i = k.indexOf(','); cx = +k.slice(0, i); cy = +k.slice(i + 1); }
      const area = bounds?.(cx, cy, v);
      x0 = Math.min(x0, area ? area.x0 / CELL : cx);
      y0 = Math.min(y0, area ? area.y0 / CELL : cy);
      x1 = Math.max(x1, area ? area.x1 / CELL : cx + 1);
      y1 = Math.max(y1, area ? area.y1 / CELL : cy + 1);
    }
  }
  return x0 === Infinity ? null : { x0, y0, x1, y1 };
}
