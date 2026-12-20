/** Dedicated native game objects. Their runtime copies retain the game's scripts, sprites and animation. */
import type { AmpMap } from '../core/map.js';
import { dataLayer, eachLayer } from '../core/layers.js';
import { CELL, cellKey, parseKey, type Json } from '../core/types.js';
import { foreignObjects } from '../core/foreign.js';
import { drawNativeArt, nativeArtBounds } from '../native-art.js';
import { boolOption, groupOption, numberOption, sectionOptions, selectOption, type Brush, type ContentType, type OptionCtx, type OptionDef } from './types.js';

export const NATIVE_OBJECTS = 'nativeObjects';
export const CAMERA_ZONES = 'cameraZones';
export const ANIMATED_DECORATIONS = 'animatedDecorations';

export interface NativeObject { kind: 'dash' | 'jump' | 'full' | 'teleporter'; id?: string; partner?: string; requireDiscovery?: boolean; group?: string }
export interface CameraZone { width?: number; height?: number; offsetX?: number; offsetY?: number; group?: string }
interface Decoration { variant: string; scale?: number; rotation?: number; speed?: number; group?: string }
interface Endpoint { layer: string; key: string; value: NativeObject }

const newId = (): string => 'teleporter-' + (globalThis.crypto?.randomUUID?.() ?? (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)));
const centre = (key: string) => { const c = parseKey(key); return { x: (c.x + 0.5) * CELL, y: (c.y + 0.5) * CELL }; };
const keyOf = (o: Json) => cellKey(Math.floor(Number(o.x) / CELL), Math.floor(Number(o.y) / CELL));
const validPosition = (o: Json) => typeof o.x === 'number' && Number.isFinite(o.x) && typeof o.y === 'number' && Number.isFinite(o.y);
const groupOf = (o: Json) => typeof o.group === 'string' && o.group ? { group: o.group } : {};
const numberOf = (v: unknown, fallback: number) => typeof v === 'number' && Number.isFinite(v) ? v : fallback;

export function endpoints(map: AmpMap): Endpoint[] {
  const found: Endpoint[] = [];
  const counts = new Map<string, number>();
  for (const { id, data } of eachLayer(map, NATIVE_OBJECTS))
    for (const [key, value] of data) {
      const o = value as NativeObject;
      if (o.kind === 'teleporter' && o.id) {
        found.push({ layer: id, key, value: o });
        counts.set(o.id, (counts.get(o.id) ?? 0) + 1);
      }
    }
  // Ambiguous ids from hand-edited files are never connected.
  return found.filter(e => counts.get(e.value.id!) === 1);
}

export function pairedEndpoint(value: NativeObject, all: Endpoint[]): Endpoint | undefined {
  if (!value.id || !value.partner || value.id === value.partner) return undefined;
  if (!all.some(e => e.value.id === value.id)) return undefined;
  return all.find(e => e.value.id === value.partner && e.value.partner === value.id);
}

function partnerOption(ctx: OptionCtx): OptionDef {
  const all = endpoints(ctx.map);
  const selected = all.find(e => e.layer === ctx.layer && e.key === ctx.key);
  const current = selected && pairedEndpoint(selected.value, all);
  const choices = all.filter(e => e !== selected && (!pairedEndpoint(e.value, all) || e === current));
  return {
    key: 'partner', label: 'Destination', section: 'Teleporter', type: 'select',
    hint: 'Select an unlinked endpoint. Both ends are connected automatically; each teleporter has exactly one destination.',
    choices: [{ value: '', label: 'Unlinked' }, ...choices.map(e => {
      const c = parseKey(e.key);
      return { value: e.value.id!, label: `Teleporter (${c.x}, ${c.y})` + (e.layer === NATIVE_OBJECTS ? '' : ' - ' + e.layer.split('@')[1]) };
    })],
    get: () => current?.value.id ?? '', set: v => v,
    edits(value, next, editCtx) {
      if (!editCtx.layer || !editCtx.key) return [];
      const self = value as NativeObject;
      const other = choices.find(e => e.value.id === next);
      if (next && !other) return [];
      const edits = [{ layer: editCtx.layer, key: editCtx.key, value: { ...self, partner: other?.value.id } }];
      if (current && current !== other) edits.push({ layer: current.layer, key: current.key, value: { ...current.value, partner: undefined } });
      if (other) edits.push({ layer: other.layer, key: other.key, value: { ...other.value, partner: self.id } });
      return edits;
    },
  };
}

const ORBS: Brush[] = [
  { id: 'dash', label: 'Dash orb', group: 'Orbs', thumb: { native: 'dash', glyph: 'D', color: '#62ccff' } },
  { id: 'jump', label: 'Jump orb', group: 'Orbs', thumb: { native: 'jump', glyph: 'J', color: '#ffcb63' } },
  { id: 'full', label: 'Full orb', group: 'Orbs', thumb: { native: 'full', glyph: '+', color: '#79e38c' } },
  { id: 'teleporter', label: 'Teleporter', group: 'Teleporters', thumb: { native: 'teleporter', glyph: 'T', color: '#bc9aff' } },
];

function drawMarker(ctx: CanvasRenderingContext2D, brush: Brush, x: number, y: number, size: number, round = false): void {
  size = Math.max(14, size);
  ctx.save();
  ctx.fillStyle = '#303d3b';
  ctx.strokeStyle = brush.thumb.color || '#aeb6ad';
  ctx.lineWidth = Math.max(1, size * 0.06);
  if (round) { ctx.beginPath(); ctx.arc(x, y, size * 0.4, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
  else { ctx.fillRect(x - size * 0.4, y - size * 0.4, size * 0.8, size * 0.8); ctx.strokeRect(x - size * 0.4, y - size * 0.4, size * 0.8, size * 0.8); }
  ctx.fillStyle = ctx.strokeStyle;
  ctx.font = 'bold ' + Math.max(8, size * 0.53) + 'px monospace';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(brush.thumb.glyph || '', x, y);
  ctx.restore();
}

function objectBounds(x: number, y: number, name: string, scale = 1, rotation = 0) {
  const b = nativeArtBounds(name, scale, rotation), cx = (x + 0.5) * CELL, cy = (y + 0.5) * CELL;
  return b ? { x0: cx + b.x0, y0: cy + b.y0, x1: cx + b.x1, y1: cy + b.y1 } : { x0: x * CELL, y0: y * CELL, x1: (x + 1) * CELL, y1: (y + 1) * CELL };
}

export const nativeObjects: ContentType = {
  id: NATIVE_OBJECTS, label: 'Native objects', layer: NATIVE_OBJECTS, roles: ['main'], exclusive: true, live: true,
  brushes: ORBS,
  bounds: (x, y, v) => objectBounds(x, y, (v as NativeObject).kind),
  place: brush => ({ kind: brush.id }),
  copyForPlacement(value) {
    const o = value as NativeObject;
    return o.kind === 'teleporter' ? { ...o, id: newId(), partner: undefined } : { ...o };
  },
  brushOf(value) { const brush = ORBS.find(b => b.id === (value as NativeObject)?.kind); return brush ? { brush } : null; },
  options(value, ctx) {
    if ((value as NativeObject)?.kind !== 'teleporter') return [groupOption()];
    return [
      ...(ctx?.layer && ctx.key ? [partnerOption(ctx)] : []),
      boolOption('requireDiscovery', 'Require discovery', false, { section: 'Teleporter', hint: 'The player must visit this endpoint before it can be used as a destination.' }),
      groupOption(),
    ];
  },
  cleanup(map, edit) {
    const all = endpoints(map);
    for (const e of all) if (e.value.partner && !pairedEndpoint(e.value, all)) edit(e.layer, e.key, { ...e.value, partner: undefined });
  },
  draw({ ctx }, map, x, y, value, sx, sy, size) {
    const o = value as NativeObject, brush = ORBS.find(b => b.id === o.kind);
    if (!brush) return;
    const cx = sx + size / 2, cy = sy + size / 2;
    if (o.kind === 'teleporter') {
      const partner = pairedEndpoint(o, endpoints(map));
      if (partner && o.id! < partner.value.id!) {
        const c = parseKey(partner.key);
        ctx.save(); ctx.strokeStyle = '#bc9aff'; ctx.lineWidth = Math.max(1, size * 0.06); ctx.setLineDash([size * 0.25, size * 0.15]);
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + (c.x - x) * size, cy - (c.y - y) * size); ctx.stroke(); ctx.restore();
      }
      if (!drawNativeArt(ctx, o.kind, cx, cy, size / CELL)) drawMarker(ctx, partner ? brush : { ...brush, thumb: { ...brush.thumb, color: '#e0ad65' } }, cx, cy, size);
      else if (!partner) {
        ctx.save(); ctx.strokeStyle = '#e0ad65'; ctx.lineWidth = 2;
        ctx.strokeRect(cx - Math.max(5, size / 2), cy - Math.max(5, size / 2), Math.max(10, size), Math.max(10, size)); ctx.restore();
      }
    } else if (!drawNativeArt(ctx, o.kind, cx, cy, size / CELL)) drawMarker(ctx, brush, cx, cy, size, true);
  },
  toJson(map, sink) {
    const all = endpoints(map);
    for (const { data } of eachLayer(map, NATIVE_OBJECTS)) for (const [key, value] of data) {
      const o = value as NativeObject;
      if (o.kind === 'teleporter') {
        sink.player.teleporters = true;
        sink.objects.push({ type: 'nativeTeleporter', ...centre(key), id: o.id, partner: pairedEndpoint(o, all)?.value.id, requireDiscovery: o.requireDiscovery ?? false, ...(o.group ? { group: o.group } : {}), amp: true });
      } else {
        sink.player.refreshers = true;
        sink.objects.push({ type: 'nativeOrb', ...centre(key), variant: o.kind, ...(o.group ? { group: o.group } : {}), amp: true });
      }
    }
  },
  fromJson(json, map) {
    for (const o of foreignObjects(json)) {
      if (!validPosition(o)) continue;
      if (o.type === 'nativeOrb' && ORBS.some(b => b.id === o.variant && b.id !== 'teleporter')) map.layer(NATIVE_OBJECTS).set(keyOf(o), { kind: o.variant, ...groupOf(o) });
      if (o.type === 'nativeTeleporter') map.layer(NATIVE_OBJECTS).set(keyOf(o), { kind: 'teleporter', id: typeof o.id === 'string' ? o.id : newId(), partner: o.partner, requireDiscovery: o.requireDiscovery === true, ...groupOf(o) });
    }
  },
};

export const cameraZoneOf = (v: unknown) => ({ width: 640, height: 360, offsetX: 0, offsetY: 0, ...(v as CameraZone) });
const cameraBrush: Brush = { id: 'staticCamera', label: 'Static camera zone', group: 'Camera', thumb: { glyph: 'C', color: '#7ad7f0' } };
export const cameraZones: ContentType = {
  id: CAMERA_ZONES, label: 'Camera zones', layer: CAMERA_ZONES, roles: ['main'], exclusive: false, live: true,
  brushes: [cameraBrush], place: () => cameraZoneOf({}), brushOf: () => ({ brush: cameraBrush }),
  options: () => [...sectionOptions('Camera zone', [
    numberOption('width', 'Width', 640, { min: 32, max: 4000, step: 32, unit: 'units' }),
    numberOption('height', 'Height', 360, { min: 32, max: 4000, step: 32, unit: 'units' }),
    numberOption('offsetX', 'Camera offset X', 0, { min: -4000, max: 4000, step: 16, unit: 'units' }),
    numberOption('offsetY', 'Camera offset Y', 0, { min: -4000, max: 4000, step: 16, unit: 'units' }),
  ]), groupOption()],
  bounds(x, y, value) {
    const z = cameraZoneOf(value), cx = (x + 0.5) * CELL, cy = (y + 0.5) * CELL;
    return { x0: cx - z.width / 2, y0: cy - z.height / 2, x1: cx + z.width / 2, y1: cy + z.height / 2 };
  },
  cellOf(x, y, map, dl) {
    if (!map || !dl) return null;
    const px = (x + 0.5) * CELL, py = (y + 0.5) * CELL;
    let best: { x: number; y: number; dist: number } | null = null;
    for (const [key, value] of map.layers[dl] || []) {
      const c = parseKey(key), box = cameraZones.bounds!(c.x, c.y, value);
      if (px < box.x0 || px > box.x1 || py < box.y0 || py > box.y1) continue;
      const dist = Math.hypot(c.x - x, c.y - y);
      if (!best || dist < best.dist) best = { ...c, dist };
    }
    return best ? { x: best.x, y: best.y } : null;
  },
  draw({ ctx }, _map, _x, _y, value, sx, sy, size) {
    const z = cameraZoneOf(value), k = size / CELL, cx = sx + size / 2, cy = sy + size / 2;
    const w = z.width * k, h = z.height * k;
    ctx.save(); ctx.fillStyle = 'rgba(122,215,240,0.12)'; ctx.strokeStyle = '#7ad7f0';
    ctx.fillRect(cx - w / 2, cy - h / 2, w, h); ctx.strokeRect(cx - w / 2, cy - h / 2, w, h);
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + z.offsetX * k, cy - z.offsetY * k); ctx.stroke(); ctx.restore();
    drawMarker(ctx, cameraBrush, cx + z.offsetX * k, cy - z.offsetY * k, size);
  },
  toJson(map, sink) { for (const { data } of eachLayer(map, CAMERA_ZONES)) for (const [key, v] of data) sink.objects.push({ type: 'cameraZone', ...centre(key), ...cameraZoneOf(v), amp: true }); },
  fromJson(json, map) {
    for (const o of foreignObjects(json)) if (o.type === 'cameraZone' && validPosition(o)) map.layer(CAMERA_ZONES).set(keyOf(o), { width: numberOf(o.width, 640), height: numberOf(o.height, 360), offsetX: numberOf(o.offsetX, 0), offsetY: numberOf(o.offsetY, 0), ...groupOf(o) });
  },
};

const INDUSTRIAL: Brush[] = [
  { id: 'battery', label: 'Battery', group: 'Industrial animations', thumb: { native: 'battery', glyph: 'B', color: '#d3ba77' } },
  { id: 'piston', label: 'Piston', group: 'Industrial animations', thumb: { native: 'piston', glyph: 'P', color: '#b0b7bc' } },
  { id: 'pistonBroken1', label: 'Broken piston 1', group: 'Industrial animations', thumb: { native: 'pistonBroken1', glyph: 'P1', color: '#b0b7bc' } },
  { id: 'pistonBroken2', label: 'Broken piston 2', group: 'Industrial animations', thumb: { native: 'pistonBroken2', glyph: 'P2', color: '#b0b7bc' } },
  { id: 'flywheel', label: 'Flywheel', group: 'Industrial animations', thumb: { native: 'flywheel', glyph: 'O', color: '#b0b7bc' } },
  { id: 'machinery', label: 'Animated machinery', group: 'Industrial animations', thumb: { native: 'machinery', glyph: 'M', color: '#b0b7bc' } },
];

export const animatedDecorations: ContentType = {
  id: ANIMATED_DECORATIONS, label: 'Animated decorations', layer: ANIMATED_DECORATIONS, roles: ['back', 'main', 'front'], exclusive: false, live: true, behind: true,
  brushes: INDUSTRIAL, place: brush => ({ variant: brush.id, scale: 1, rotation: 0, speed: 1 }),
  bounds(x, y, value) { const d = value as Decoration; return objectBounds(x, y, d.variant, d.scale, d.rotation); },
  brushOf(value) { const brush = INDUSTRIAL.find(b => b.id === (value as Decoration)?.variant); return brush ? { brush } : null; },
  options: () => [
    selectOption('variant', 'Decoration', 'battery', INDUSTRIAL.map(b => ({ value: b.id, label: b.label })), { section: 'Appearance' }),
    ...sectionOptions('Transform', [numberOption('scale', 'Scale', 1, { min: 0.1, max: 8, step: 0.1 }), numberOption('rotation', 'Rotation', 0, { min: -180, max: 180, step: 15, unit: 'deg' })]),
    numberOption('speed', 'Animation speed', 1, { section: 'Animation', min: 0, max: 8, step: 0.1, hint: 'Relative to the original game animation speed.' }), groupOption(),
  ],
  rotate(value, by) { const d = value as Decoration; return { ...d, rotation: ((((d.rotation ?? 0) + by * 90 + 180) % 360) + 360) % 360 - 180 }; },
  draw({ ctx }, _map, _x, _y, value, sx, sy, size) {
    const d = value as Decoration, brush = INDUSTRIAL.find(b => b.id === d.variant);
    if (!brush) return;
    if (drawNativeArt(ctx, d.variant, sx + size / 2, sy + size / 2, size / CELL, d.scale, d.rotation)) return;
    ctx.save(); ctx.translate(sx + size / 2, sy + size / 2); ctx.rotate(-(d.rotation ?? 0) * Math.PI / 180);
    drawMarker(ctx, brush, 0, 0, size * (d.scale ?? 1), d.variant === 'flywheel'); ctx.restore();
  },
  toJson(map, sink) {
    let order = 0;
    for (const { layer, data } of eachLayer(map, ANIMATED_DECORATIONS)) {
      for (const [key, v] of data) {
        const d = v as Decoration;
        sink.objects.push({ type: 'animatedDecoration', ...centre(key), ...d, ...(layer.role === 'front' ? { order: 20 + order } : { behind: true, depth: layer.role === 'back' ? 2 : 1 }), amp: true });
      }
      order++;
    }
  },
  fromJson(json, map) {
    for (const o of foreignObjects(json)) if (o.type === 'animatedDecoration' && validPosition(o) && INDUSTRIAL.some(b => b.id === o.variant)) {
      const layer = o.depth === 2 ? 'back' : o.behind === true ? 'main' : 'front';
      map.layer(dataLayer(ANIMATED_DECORATIONS, layer)).set(keyOf(o), { variant: o.variant, scale: numberOf(o.scale, 1), rotation: numberOf(o.rotation, 0), speed: numberOf(o.speed, 1), ...groupOf(o) });
    }
  },
};
