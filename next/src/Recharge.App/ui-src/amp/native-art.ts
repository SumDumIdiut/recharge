/** Preview frames captured from the installed game by MapNativeArt. The art stays in the game's local cache. */
import { call } from '../bridge.js';

interface FramePart {
  image: string;
  x: number; y: number; width: number; height: number; rotation: number;
  flipX: boolean; flipY: boolean; color: number[];
}
interface Part extends FramePart { picture: CanvasImageSource }

const art = new Map<string, Part[]>();
let pending: Promise<void> | null = null;
let listeners: Array<() => void> = [];

export function onNativeArtLoaded(fn: () => void): () => void {
  listeners.push(fn);
  return () => { listeners = listeners.filter(l => l !== fn); };
}

function loadPart(part: FramePart): Promise<Part | null> {
  return new Promise(resolve => {
    const img = new Image();
    img.onerror = () => resolve(null);
    img.onload = () => {
      let picture: CanvasImageSource = img;
      const [r, g, b] = part.color;
      if (r !== 1 || g !== 1 || b !== 1) {
        // SpriteRenderer colour multiplies the original sprite, including its
        // transparent outline. Cache the tinted pixels once, not every frame.
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0);
          ctx.globalCompositeOperation = 'multiply';
          ctx.fillStyle = `rgb(${r * 255},${g * 255},${b * 255})`;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.globalCompositeOperation = 'destination-in';
          ctx.drawImage(img, 0, 0);
          picture = canvas;
        }
      }
      resolve({ ...part, picture });
    };
    img.src = part.image;
  });
}

/** No cache yet is fine: the next gameplay scene exports it, and the next
 * editor load or Test in Game tries again. */
export function loadNativeArt(): Promise<void> {
  if (typeof Image === 'undefined' || art.size === 10) return Promise.resolve();
  if (!pending) pending = (async () => {
    try {
      const text = await call<string | null>('amp.nativeArt');
      if (!text) return;
      const manifest = JSON.parse(text) as Record<string, FramePart[]>;
      await Promise.all(Object.entries(manifest).map(async ([name, frames]) => {
        if (art.has(name) || !Array.isArray(frames)) return;
        const parts = (await Promise.all(frames.map(loadPart))).filter((p): p is Part => p !== null);
        if (parts.length) art.set(name, parts);
      }));
      listeners.forEach(fn => fn());
    } catch { /* local cache is optional; the editor's visible markers remain */ }
  })().finally(() => { pending = null; });
  return pending;
}

/** World-space bounds around the object's placement point, y up. */
export function nativeArtBounds(name: string, scale = 1, rotation = 0): { x0: number; y0: number; x1: number; y1: number } | null {
  const parts = art.get(name);
  if (!parts?.length) return null;
  const a = rotation * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of parts) {
    const b = (rotation + p.rotation) * Math.PI / 180;
    const x = (p.x * cos - p.y * sin) * scale, y = (p.x * sin + p.y * cos) * scale;
    const w = (Math.abs(Math.cos(b)) * p.width + Math.abs(Math.sin(b)) * p.height) * scale / 2;
    const h = (Math.abs(Math.sin(b)) * p.width + Math.abs(Math.cos(b)) * p.height) * scale / 2;
    x0 = Math.min(x0, x - w); y0 = Math.min(y0, y - h);
    x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + h);
  }
  return { x0, y0, x1, y1 };
}

/** Draw the original sprites at their native world size and pivot. */
export function drawNativeArt(ctx: CanvasRenderingContext2D, name: string, cx: number, cy: number, zoom: number, scale = 1, rotation = 0): boolean {
  const parts = art.get(name);
  if (!parts?.length) return false;
  const k = zoom * scale;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-rotation * Math.PI / 180);
  for (const p of parts) {
    ctx.save();
    ctx.translate(p.x * k, -p.y * k);
    ctx.rotate(-p.rotation * Math.PI / 180);
    ctx.scale(p.flipX ? -1 : 1, p.flipY ? -1 : 1);
    ctx.globalAlpha *= p.color[3] ?? 1;
    ctx.drawImage(p.picture, -p.width * k / 2, -p.height * k / 2, p.width * k, p.height * k);
    ctx.restore();
  }
  ctx.restore();
  return true;
}

export function drawNativeThumb(ctx: CanvasRenderingContext2D, name: string, size: number): boolean {
  const b = nativeArtBounds(name);
  if (!b) return false;
  const k = (size - 4) / Math.max(b.x1 - b.x0, b.y1 - b.y0, 1);
  return drawNativeArt(ctx, name, size / 2 - (b.x0 + b.x1) * k / 2, size / 2 + (b.y0 + b.y1) * k / 2, k);
}
