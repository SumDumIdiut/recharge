/**
 * Objects an existing game map carries that the Amplifier has no native tool for: the game's decoration sprites
 * (`gameSprite`) and its cloned objects (`clone`) - springs, resetters, checkpoints, triggers, zips, batteries and
 * the rest. They are imported so they can be seen, selected, moved and deleted, where before they were invisible and
 * unreachable. Each one is kept verbatim and saved back as the exact object it came from (its position updated only
 * if it was moved), so loading a real game level into the editor and saving it never loses or changes anything the
 * editor cannot otherwise represent.
 */
import type { AmpMap } from '../core/map.js';
import { eachLayer } from '../core/layers.js';
import { CELL, cellKey, parseKey, type Json } from '../core/types.js';
import { foreignObjects } from '../core/foreign.js';
import { decoSprite, drawDeco } from '../deco-art.js';
import type { JsonSink } from './sink.js';
import { ampLayer, type ContentType, type DrawEnv, type OptionDef } from './types.js';

export const IMPORTED = 'imported';

/** A kept game object, with sub-cell offsets so its exact position survives a round-trip and a move shifts it by whole cells. */
export interface Imported { o: Json; dx: number; dy: number }

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** A short name for a clone, from the tail of its source path (".../Spring (7)" -> "Spring"). */
function cloneLabel(o: Json): string {
  const p = typeof o.path === 'string' ? o.path : '';
  const tail = p.split('/').filter(Boolean).pop() || 'Object';
  return tail.replace(/\s*\(\d+\)\s*$/, '').trim() || 'Object';
}

/** What an imported object is, for the readout. */
function label(o: Json): string {
  if (o.type === 'gameSprite') { const d = decoSprite(String(o.sprite)); return d ? d.label : 'Decoration'; }
  if (o.type === 'clone') return cloneLabel(o);
  return 'Object';
}

export const imported: ContentType = {
  id: IMPORTED,
  label: 'Imported',
  layer: IMPORTED,
  roles: ['back', 'main', 'front'],
  exclusive: false,
  live: true,
  // drawn over the map (not behind), so even an object sitting on a platform can be seen and clicked
  behind: false,
  brushes: [], // not placeable from the picker: these only ever come in from a game map
  place: () => undefined,
  brushOf: () => null,
  options(value): OptionDef[] {
    const v = value as Imported | undefined;
    const what = v && v.o ? label(v.o) : 'Object';
    const kind = v?.o?.type === 'gameSprite' ? 'decoration' : 'game object';
    return [
      {
        key: '_what', label: 'Imported', type: 'readout',
        hint: 'A thing from the original game map that the editor has no tool for. It is kept exactly as it was - you can move it or delete it here.',
        get: () => what + ' (' + kind + ')', set: (x) => x,
      },
    ];
  },
  bounds(x, y, value) {
    const v = value as Imported;
    const d = v && v.o && v.o.type === 'gameSprite' ? decoSprite(String(v.o.sprite)) : undefined;
    const sc = d ? (num((v.o as Json).scaleX) || 1) : 1;
    const hw = d ? (d.w * sc) / 2 : CELL / 2, hh = d ? (d.h * sc) / 2 : CELL / 2;
    const px = x * CELL + (v?.dx ?? CELL / 2), py = y * CELL + (v?.dy ?? CELL / 2);
    return { x0: px - hw, y0: py - hh, x1: px + hw, y1: py + hh };
  },
  draw(env: DrawEnv, _map, x, y, value, sx, sy, size) {
    const v = value as Imported;
    const k = size / CELL;
    const cxp = sx + (v?.dx ?? CELL / 2) * k;
    const cyp = sy + size - (v?.dy ?? CELL / 2) * k;
    if (v && v.o && v.o.type === 'gameSprite') {
      const d = decoSprite(String(v.o.sprite));
      if (d) {
        const sc = num(v.o.scaleX) || 1;
        const ok = drawDeco(env.ctx, d, cxp, cyp, k, { scale: sc, flipX: !!v.o.flipX, flipY: !!v.o.flipY, rotation: num(v.o.rotation), alpha: v.o.alpha !== undefined ? num(v.o.alpha) : undefined });
        if (ok) return;
      }
    }
    // a clone or an unknown sprite: a small badge with its first letter, so it is visible and clickable
    const ctx = env.ctx;
    ctx.save();
    ctx.fillStyle = 'rgba(96,165,250,0.85)';
    ctx.strokeStyle = 'rgba(12,18,28,0.9)';
    ctx.lineWidth = 1.5;
    const r = Math.max(5, size * 0.28);
    ctx.beginPath(); ctx.arc(cxp, cyp, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#eef4ff';
    ctx.font = '700 ' + Math.max(8, Math.round(size * 0.34)) + 'px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText((v && v.o ? label(v.o) : '?').slice(0, 1).toUpperCase(), cxp, cyp + 0.5);
    ctx.restore();
  },
  toJson(map, sink: JsonSink) {
    for (const { data } of eachLayer(map, IMPORTED)) {
      for (const [key, value] of [...data].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        const v = value as Imported;
        if (!v || !v.o || typeof v.o !== 'object') continue;
        const c = parseKey(key);
        const px = c.x * CELL + num(v.dx), py = c.y * CELL + num(v.dy);
        sink.objects.push({ ...v.o, x: px, y: py, amp: true });
      }
    }
  },
  fromJson(json: Json, map: AmpMap) {
    const pairs = ampLayer(json, IMPORTED);
    if (pairs) { for (const [k, v] of pairs) if (v && typeof v === 'object' && (v as Imported).o) map.layer(IMPORTED).set(k, v); return; }
    // a game map: keep each decoration / clone exactly, at the cell its position falls in
    const data = map.layer(IMPORTED);
    for (const o of foreignObjects(json)) {
      if (o.type !== 'gameSprite' && o.type !== 'clone') continue;
      const px = num(o.x), py = num(o.y);
      const cx = Math.floor(px / CELL), cy = Math.floor(py / CELL);
      // keep the exact position; if the cell is taken, step to a free one nearby and fold the shift into the offset
      let kx = cx, ky = cy, n = 0;
      while (data.has(cellKey(kx, ky)) && n < 81) { n++; kx = cx + (n % 9) - 4; ky = cy + Math.floor(n / 9) - 4; }
      data.set(cellKey(kx, ky), { o, dx: px - kx * CELL, dy: py - ky * CELL });
    }
  },
};
