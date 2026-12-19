/**
 * The map's own uploaded images, placed as free scenery. Each is drawn from the map's `assets/` folder and saves as a
 * `customSprite` object the game reads (image name + a transform). The brushes are the map's images (see ../images.ts);
 * one is placed per cell, centred on it, and may be scaled, turned, flipped or faded like a scenery sprite.
 */
import type { AmpMap } from '../core/map.js';
import { dataLayer, eachLayer } from '../core/layers.js';
import { CELL, cellKey, parseKey, type Json } from '../core/types.js';
import { IMAGES, activeImages, imageByName, imageElement } from '../images.js';
import type { JsonSink } from './sink.js';
import { ampLayer, boolOption, numberOption, type Brush, type ContentType, type DrawEnv, type OptionDef } from './types.js';

export { IMAGES } from '../images.js';

/** A foreground image's draw order, above the scenery's (content/deco.ts FRONT_ORDER = 20) so it sits over decorations. */
const FRONT_ORDER = 40;

interface Img { img: string; sc?: number; r?: number; fx?: boolean; fy?: boolean; a?: number }
const val = (v: unknown): Img => (v && typeof v === 'object' ? (v as Img) : { img: '' });

const brushOfImage = (name: string, url: string): Brush => ({ id: name, label: name, group: 'Images', thumb: { image: url } });

export const images: ContentType = {
  id: 'images',
  label: 'Images',
  layer: IMAGES,
  roles: ['back', 'main', 'front'],
  exclusive: false,
  live: true,
  behind: true,
  get brushes(): Brush[] { return activeImages().map((i) => brushOfImage(i.name, i.url)); },
  place: (brush) => ({ img: brush.id }),
  brushOf: (value) => {
    const d = val(value);
    if (!d.img) return null;
    const url = activeImages().find((i) => i.name === d.img)?.url ?? '';
    return { brush: brushOfImage(d.img, url) };
  },
  options(): OptionDef[] {
    return [
      numberOption('sc', 'Scale', 1, { section: 'Transform', min: 0.05, max: 20, step: 0.05, hint: 'Size relative to the image’s own pixels (1 = one pixel per level unit).' }),
      numberOption('r', 'Rotation', 0, { section: 'Transform', min: -180, max: 180, step: 15, unit: 'deg' }),
      boolOption('fx', 'Flip left-right', false, { section: 'Transform' }),
      boolOption('fy', 'Flip up-down', false, { section: 'Transform' }),
      numberOption('a', 'Opacity', 1, { section: 'Appearance', min: 0.1, max: 1, step: 0.1 }),
    ];
  },
  rotate(value, by) {
    const d = val(value);
    return { ...d, r: ((((d.r ?? 0) + by * 90 + 180) % 360) + 360) % 360 - 180 };
  },
  draw(env: DrawEnv, map, _x, _y, value, sx, sy, size) {
    const d = val(value);
    const ctx = env.ctx;
    const cx = sx + size / 2, cy = sy + size / 2, k = size / CELL, sc = d.sc ?? 1;
    const asset = imageByName(map, d.img);
    // No bytes available (a thumbnail preview, where assets are not loaded): draw nothing rather than a placeholder.
    if (!asset || !asset.url) return;
    const img = imageElement(asset.url);
    if (img && img.naturalWidth > 0) {
      const w = img.naturalWidth * sc * k, h = img.naturalHeight * sc * k;
      ctx.save();
      ctx.translate(cx, cy);
      if (d.r) ctx.rotate((-d.r * Math.PI) / 180);
      if (d.fx || d.fy) ctx.scale(d.fx ? -1 : 1, d.fy ? -1 : 1);
      if (d.a !== undefined) ctx.globalAlpha *= d.a;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      ctx.restore();
      return;
    }
    // a placeholder while the image decodes, or if its bytes are missing
    ctx.save();
    ctx.fillStyle = 'rgba(143,208,255,0.16)';
    ctx.strokeStyle = 'rgba(143,208,255,0.7)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 3]);
    ctx.fillRect(sx + size * 0.15, sy + size * 0.15, size * 0.7, size * 0.7);
    ctx.strokeRect(sx + size * 0.15, sy + size * 0.15, size * 0.7, size * 0.7);
    ctx.setLineDash([]);
    if (size >= 16) {
      ctx.fillStyle = 'rgba(143,208,255,0.9)';
      ctx.font = Math.max(10, size * 0.3) + 'px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('IMG', cx, cy);
    }
    ctx.restore();
  },
  toJson(map: AmpMap, sink: JsonSink) {
    let order = 0;
    for (const { layer, data } of eachLayer(map, IMAGES)) {
      for (const [key, value] of [...data].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        const d = val(value);
        if (!d.img) continue;
        const c = parseKey(key);
        const sc = d.sc ?? 1;
        sink.objects.push({
          type: 'customSprite', image: d.img,
          x: Math.round(c.x * CELL + CELL / 2), y: Math.round(c.y * CELL + CELL / 2),
          scaleX: sc, scaleY: sc, rotation: d.r ?? 0,
          ...(d.a !== undefined && d.a !== 1 ? { alpha: d.a } : {}),
          ...(d.fx ? { flipX: true } : {}), ...(d.fy ? { flipY: true } : {}),
          ...(layer.role === 'back' ? { behind: true, depth: 2 } : layer.role === 'front' ? { drawOrder: FRONT_ORDER + order } : {}),
          amp: true,
        });
      }
      order++;
    }
  },
  // Only maps this editor saved carry images (they always have the `amp` block, restored directly); a foreign map's
  // customSprite objects load through the main layer here so they are at least visible and editable.
  fromJson(json: Json, map: AmpMap) {
    const pairs = ampLayer(json, IMAGES);
    if (pairs) { for (const [k, v] of pairs) if (v && typeof v === 'object' && typeof (v as Img).img === 'string') map.layer(IMAGES).set(k, v); return; }
    const group = Array.isArray(json.groups) ? (json.groups[0] as { objects?: unknown[] } | undefined) : undefined;
    const objs = group && Array.isArray(group.objects) ? group.objects : [];
    for (const o of objs) {
      if (!o || typeof o !== 'object') continue;
      const obj = o as Record<string, unknown>;
      if (obj.type !== 'customSprite' || typeof obj.image !== 'string') continue;
      const x = Number(obj.x), y = Number(obj.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const v: Img = { img: obj.image };
      const sc = Number(obj.scaleX ?? obj.scale ?? 1);
      if (Number.isFinite(sc) && sc !== 1) v.sc = sc;
      if (typeof obj.rotation === 'number' && obj.rotation) v.r = obj.rotation;
      if (obj.flipX === true) v.fx = true;
      if (obj.flipY === true) v.fy = true;
      if (typeof obj.alpha === 'number') v.a = obj.alpha;
      const role = obj.behind === true ? 'back' : typeof obj.drawOrder === 'number' ? 'front' : 'main';
      map.layer(dataLayer(IMAGES, role)).set(cellKey(Math.round((x - CELL / 2) / CELL), Math.round((y - CELL / 2) / CELL)), v);
    }
  },
};
