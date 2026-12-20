/** The game's tile sprites, cut from the game's own tile atlas into one image (art/atlas.png, index in atlas-index.ts). */
import { ATLAS_INDEX } from './atlas-index.js';
import { loadNativeArt } from './native-art.js';

/** [a, b, c, d] 2x2 matrix as the game stores it ([1,0,0,1] is identity, y up). */
export type Matrix = readonly [number, number, number, number];

export interface Atlas {
  has(name: string): boolean;
  /** The sheet image and a sprite's rectangle in it, for composing tiles pixel by pixel (connectors). */
  source(name: string): { img: CanvasImageSource; x: number; y: number; w: number; h: number } | null;
  /** Draw a sprite into the square (x, y, size). `matrix` turns/mirrors it about the square's middle; `quarter` (0 TL, 1 TR, 2 BL, 3 BR) draws just that quarter. */
  draw(ctx: CanvasRenderingContext2D, name: string, x: number, y: number, size: number, opts?: { quarter?: number; matrix?: Matrix; alpha?: number }): boolean;
}

export const emptyAtlas: Atlas = { has: () => false, source: () => null, draw: () => false, size: () => null, stretch: () => false };

function make(img: CanvasImageSource | null, boxSheet: CanvasImageSource | null): Atlas {
  const source = (name: string) => {
    const box = /^physics_box_(\d+)$/.exec(name);
    if (box) {
      const i = Number(box[1]);
      return boxSheet && i < 47 ? { img: boxSheet, x: (i % 8) * 32, y: Math.floor(i / 8) * 32, w: 32, h: 32 } : null;
    }
    const r = ATLAS_INDEX[name];
    return img && r ? { img, x: r[0], y: r[1], w: r[2], h: r[3] } : null;
  };
  return {
    has: (name) => source(name) !== null,
    source,
    size: (name) => { const sprite = source(name); return sprite ? [sprite.w, sprite.h] : ATLAS_INDEX[name] ? [ATLAS_INDEX[name][2], ATLAS_INDEX[name][3]] : null; },
    stretch(ctx, name, x, y, w, h, alpha) {
      const sprite = source(name);
      if (!sprite) return false;
      const prev = ctx.globalAlpha;
      if (alpha !== undefined) ctx.globalAlpha = prev * alpha;
      ctx.drawImage(sprite.img, sprite.x, sprite.y, sprite.w, sprite.h, x, y, w, h);
      ctx.globalAlpha = prev;
      return true;
    },
    draw(ctx, name, x, y, size, opts) {
      const sprite = source(name);
      if (!sprite) return false;
      const { img, x: sx, y: sy, w: sw, h: sh } = sprite;
      const q = opts?.quarter;
      const m = opts?.matrix;
      const prevAlpha = ctx.globalAlpha;
      if (opts?.alpha !== undefined) ctx.globalAlpha = prevAlpha * opts.alpha;
      const scale = size / 32;
      if (m && (m[0] !== 1 || m[1] !== 0 || m[2] !== 0 || m[3] !== 1)) {
        ctx.save();
        // game matrices are y-up; canvas is y-down, so the rotation sense flips
        ctx.translate(x + size / 2, y + size / 2);
        ctx.transform(m[0], -m[2], -m[1], m[3], 0, 0);
        ctx.drawImage(img, sx, sy, sw, sh, -size / 2, -size / 2, sw * scale, sh * scale);
        ctx.restore();
      } else if (q === undefined) {
        ctx.drawImage(img, sx, sy, sw, sh, x, y, sw * scale, sh * scale);
      } else {
        const hw = sw / 2, hh = sh / 2, c = q % 2, r2 = q >> 1;
        ctx.drawImage(img, sx + c * hw, sy + r2 * hh, hw, hh, x + c * hw * scale, y + r2 * hh * scale, hw * scale, hh * scale);
      }
      if (opts?.alpha !== undefined) ctx.globalAlpha = prevAlpha;
      return true;
    },
  };
}

let shared: Promise<Atlas> | null = null;

/** Load the sheet once; every caller (editor, previews) shares it. Resolves with an atlas that draws nothing if the image is missing. */
export function loadAtlas(url = 'amp/art/atlas.png'): Promise<Atlas> {
  if (!shared) {
    const load = (path: string) => new Promise<CanvasImageSource | null>((resolve) => {
      if (typeof Image === 'undefined') { resolve(null); return; }
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = path;
    });
    shared = Promise.all([load(url), load('amp/art/box-tiles.png')]).then(([img, boxes]) => make(img, boxes));
  }
  return Promise.all([shared, loadNativeArt()]).then(([atlas]) => atlas);
}
