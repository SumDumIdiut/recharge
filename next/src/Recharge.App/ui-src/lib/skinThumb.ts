// Skin previews use the same fixed templates as the in-game loader (SkinGrid.cs).
// The frame shown is the first non-empty one (row 0 left to right, then the other rows), cropped to its visible pixels.

const GUTTER = 2;
const ROWS = 6;
const MIN_PIXELS = 24; // fewer visible pixels than this is an empty frame (stray dust)
const MIN_SIDE = 0.12; // a frame narrower or shorter than this share of its cell is a stray line, not a character

export interface Rect { x: number; y: number; w: number; h: number }
interface Grid { cols: number; rows: number; cell: number; scaleX: number; scaleY: number }

/** Recognize fixed gutters and proportionally resized templates, including a one-pixel outer trim. */
function templateGrid(w: number, h: number, cols: number, rows: number, reference: number): Grid | null {
  if (w <= 0 || h <= 0) return null;
  const pitch = Math.min(Math.floor((w - 1) / cols), Math.floor((h - 1) / rows));
  const right = w - cols * pitch, bottom = h - rows * pitch;
  const templateW = cols * (reference + GUTTER) + GUTTER;
  const templateH = rows * (reference + GUTTER) + GUTTER;
  const scaleX = w / templateW, scaleY = h / templateH;
  const scaled = Math.min(scaleX, scaleY) * reference >= 4 &&
    Math.abs(w * templateH - h * templateW) <= (templateW + templateH) / 2;
  const fixedGutters = pitch >= GUTTER + 4 && right >= 1 && right <= GUTTER && bottom >= 1 && bottom <= GUTTER;
  if (fixedGutters && (!scaled || pitch === reference + GUTTER || (right === GUTTER && bottom === GUTTER))) {
    return { cols, rows, cell: pitch - GUTTER, scaleX: 1, scaleY: 1 };
  }
  return scaled ? { cols, rows, cell: reference, scaleX, scaleY } : null;
}

export function gridFor(w: number, h: number): Grid | null {
  return templateGrid(w, h, 9, ROWS, 256);
}

function dashGridFor(w: number, h: number): Grid | null {
  return templateGrid(w, h, 12, 1, 128);
}

function frameRect(g: Grid, row: number, col: number): Rect {
  const left = GUTTER + col * (g.cell + GUTTER), top = GUTTER + row * (g.cell + GUTTER);
  const x = Math.round(left * g.scaleX), y = Math.round(top * g.scaleY);
  return { x, y, w: Math.round((left + g.cell) * g.scaleX) - x, h: Math.round((top + g.cell) * g.scaleY) - y };
}

/** Makes the region of (br,bg,bb)-coloured pixels connected to the border of [x0,x1) x [y0,y1) transparent, in place. */
export function keyOut(data: Uint8ClampedArray, w: number, x0: number, y0: number, x1: number, y1: number, br: number, bg: number, bb: number, tol = 30): void {
  const cw = x1 - x0, ch = y1 - y0;
  const seen = new Uint8Array(cw * ch);
  const stack: number[] = [];
  const near = (x: number, y: number): boolean => {
    const i = (y * w + x) * 4;
    return data[i + 3] > 0 && Math.abs(data[i] - br) + Math.abs(data[i + 1] - bg) + Math.abs(data[i + 2] - bb) <= tol;
  };
  const push = (x: number, y: number): void => {
    const k = (y - y0) * cw + (x - x0);
    if (!seen[k] && near(x, y)) { seen[k] = 1; stack.push(x, y); }
  };
  for (let x = x0; x < x1; x++) { push(x, y0); push(x, y1 - 1); }
  for (let y = y0; y < y1; y++) { push(x0, y); push(x1 - 1, y); }
  while (stack.length) {
    const y = stack.pop() as number, x = stack.pop() as number;
    data[(y * w + x) * 4 + 3] = 0;
    if (x > x0) push(x - 1, y);
    if (x < x1 - 1) push(x + 1, y);
    if (y > y0) push(x, y - 1);
    if (y < y1 - 1) push(x, y + 1);
  }
}

/** True when every pixel of [x0,x1) x [y0,y1) is (nearly) the given opaque colour. */
function isSolid(data: Uint8ClampedArray, w: number, x0: number, y0: number, x1: number, y1: number, br: number, bg: number, bb: number): boolean {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4;
      if (data[i + 3] < 250 || Math.abs(data[i] - br) + Math.abs(data[i + 1] - bg) + Math.abs(data[i + 2] - bb) > 12) return false;
    }
  }
  return true;
}

/** Preview artwork inside one frame. Leave a pixel at the edges for resized or compressed sheets. */
function cellArt(data: Uint8ClampedArray, w: number, cell: Rect): Rect | null {
  const x0 = cell.x + 1, y0 = cell.y + 1;
  const x1 = cell.x + cell.w - 1, y1 = cell.y + cell.h - 1;
  const px = (x: number, y: number): number[] => { const i = (y * w + x) * 4; return [data[i], data[i + 1], data[i + 2], data[i + 3]]; };
  const corners = [px(x0, y0), px(x1 - 1, y0), px(x0, y1 - 1), px(x1 - 1, y1 - 1)];
  const [br, bg, bb, ba] = corners[0];
  // An opaque flat background (some skins are painted on white) is keyed out from the frame's border only,
  // so the same colour inside the character stays.
  const flat = ba >= 250 &&
    corners.every((c) => Math.abs(c[0] - br) + Math.abs(c[1] - bg) + Math.abs(c[2] - bb) <= 12 && c[3] >= 250);
  // A cell that is one opaque colour edge to edge is a solid-block skin (the Box skin is a plain black square), not a background:
  // the whole cell is the character.
  if (flat && isSolid(data, w, x0, y0, x1, y1, br, bg, bb)) return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  if (flat) keyOut(data, w, x0, y0, x1, y1, br, bg, bb);
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1, n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4;
      if (data[i + 3] < 8) continue;
      n++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (n < MIN_PIXELS) return null;
  // A sliver (a stray line across the cell) isn't a character either.
  if (maxX - minX + 1 < MIN_SIDE * (x1 - x0) || maxY - minY + 1 < MIN_SIDE * (y1 - y0)) return null;
  // Art filling the whole cell edge to edge is a picture or screenshot, not a character frame.
  // (Tightly-drawn characters can nearly fill a cell, so only a near-total fill counts as a picture.)
  if (maxX - minX + 1 >= 0.985 * (x1 - x0) && maxY - minY + 1 >= 0.985 * (y1 - y0)) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

export function findSkinFrame(data: Uint8ClampedArray, w: number, h: number, margin = 4): Rect | null {
  const g = gridFor(w, h);
  if (!g) return null;
  for (let row = 0; row < g.rows; row++) {
    for (let col = 0; col < g.cols; col++) {
      const cell = frameRect(g, row, col);
      const art = cellArt(data, w, cell);
      if (!art) continue;
      const x0 = cell.x + 1, y0 = cell.y + 1;
      const x1 = cell.x + cell.w - 1, y1 = cell.y + cell.h - 1;
      const rx = Math.max(x0, art.x - margin), ry = Math.max(y0, art.y - margin);
      return { x: rx, y: ry, w: Math.min(x1, art.x + art.w + margin) - rx, h: Math.min(y1, art.y + art.h + margin) - ry };
    }
  }
  return null;
}

/** The sheet's rows, in the template's order. */
export const SKIN_ROWS = ['Idle', 'Run', 'Fall', 'Jump', 'Wall', 'Dash'] as const;

/**
 * One animation row as frames that line up: every non-empty cell, all cut with the same box (the union of their art, relative to
 * the cell), so the character doesn't jitter between frames. Keys flat backgrounds in `data` as it goes. Empty rows give [].
 */
export function rowFrames(data: Uint8ClampedArray, w: number, h: number, row: number, margin = 2): Rect[] {
  const g = gridFor(w, h);
  if (!g || row < 0 || row >= g.rows) return [];
  const found: Array<{ cell: Rect; art: Rect }> = [];
  for (let col = 0; col < g.cols; col++) {
    const cell = frameRect(g, row, col);
    const art = cellArt(data, w, cell);
    if (art) found.push({ cell, art });
  }
  if (found.length === 0) return [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const f of found) {
    minX = Math.min(minX, f.art.x - f.cell.x); minY = Math.min(minY, f.art.y - f.cell.y);
    maxX = Math.max(maxX, f.art.x + f.art.w - f.cell.x); maxY = Math.max(maxY, f.art.y + f.art.h - f.cell.y);
  }
  minX = Math.max(1, minX - margin); minY = Math.max(1, minY - margin);
  maxX = Math.min(...found.map((f) => f.cell.w - 1), maxX + margin);
  maxY = Math.min(...found.map((f) => f.cell.h - 1), maxY + margin);
  return found.map((f) => ({ x: f.cell.x + minX, y: f.cell.y + minY, w: maxX - minX, h: maxY - minY }));
}

/** Keeps empty player or dash sheets on the placeholder instead of exposing the whole image. */
export function looksLikeSheet(img: HTMLImageElement): boolean {
  const w = img.naturalWidth, h = img.naturalHeight;
  return !!(gridFor(w, h) || dashGridFor(w, h));
}

/** The source rect fitted into a boxW × boxH box (aspect kept, centred), shrunk by `pad` on each side. */
export function fitRect(src: Rect, boxW: number, boxH: number, pad = 0): { dx: number; dy: number; dw: number; dh: number } {
  const s = Math.min((boxW - 2 * pad) / src.w, (boxH - 2 * pad) / src.h);
  const dw = src.w * s, dh = src.h * s;
  return { dx: (boxW - dw) / 2, dy: (boxH - dh) / 2, dw, dh };
}

export interface SkinAnim { canvas: HTMLCanvasElement; stop: () => void }

/**
 * An ANIMATED skin preview: plays the liveliest animation row (the one with the most frames - usually Run or Idle)
 * by cycling its aligned frames on a boxW × boxH canvas, crisp and nearest-neighbour. Returns { canvas, stop } -
 * call stop() to cancel the loop when the view closes - or null when the sheet has no readable character frames.
 */
export function skinAnimator(img: HTMLImageElement, boxW: number, boxH: number, fps = 7): SkinAnim | null {
  const w = img.naturalWidth, h = img.naturalHeight;
  if (!gridFor(w, h)) return null;
  const work = document.createElement('canvas');
  work.width = w; work.height = h;
  const wctx = work.getContext('2d', { willReadFrequently: true });
  if (!wctx) return null;
  wctx.drawImage(img, 0, 0);
  let frames: Rect[] = [];
  try {
    const px = wctx.getImageData(0, 0, w, h);
    for (let r = 0; r < ROWS; r++) {
      const rf = rowFrames(px.data, w, h, r); // keys flat backgrounds out of px.data in place
      if (rf.length > frames.length) frames = rf;
    }
    if (frames.length) wctx.putImageData(px, 0, 0); // keep the keyed-out (transparent) background
  } catch {
    return null; // tainted canvas
  }
  if (!frames.length) return null;
  const dpr = window.devicePixelRatio || 1;
  const out = document.createElement('canvas');
  out.width = Math.round(boxW * dpr);
  out.height = Math.round(boxH * dpr);
  out.className = 'skin-canvas';
  const octx = out.getContext('2d');
  if (!octx) return null;
  octx.imageSmoothingEnabled = false;
  // rowFrames gives every frame the same w/h (the row's union), so one fit box keeps the character steady.
  const fit = fitRect({ x: 0, y: 0, w: frames[0].w, h: frames[0].h }, out.width, out.height, Math.round(out.height * 0.08));
  const paint = (f: Rect): void => {
    octx.clearRect(0, 0, out.width, out.height);
    octx.drawImage(work, f.x, f.y, f.w, f.h, Math.round(fit.dx), Math.round(fit.dy), Math.round(fit.dw), Math.round(fit.dh));
  };
  if (frames.length < 2) { paint(frames[0]); return { canvas: out, stop: () => {} }; }
  let i = 0, raf = 0, last = 0;
  const interval = 1000 / Math.max(1, fps);
  const tick = (t: number): void => {
    if (!last || t - last >= interval) { last = t; paint(frames[i % frames.length]); i++; }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return { canvas: out, stop: () => { if (raf) cancelAnimationFrame(raf); } };
}

/** Animates a 12-frame dash indicator sheet, excluding the gutters from each drawn frame. */
export function filmStrip(img: HTMLImageElement, boxW: number, boxH: number, fps = 12): SkinAnim | null {
  const grid = dashGridFor(img.naturalWidth, img.naturalHeight);
  if (!grid) return null;
  const dpr = window.devicePixelRatio || 1;
  const out = document.createElement('canvas');
  out.width = Math.round(boxW * dpr);
  out.height = Math.round(boxH * dpr);
  out.className = 'skin-canvas';
  const ctx = out.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = false;
  const fit = fitRect(frameRect(grid, 0, 0), out.width, out.height, Math.round(out.height * 0.06));
  const paint = (i: number): void => {
    const f = frameRect(grid, 0, i);
    ctx.clearRect(0, 0, out.width, out.height);
    ctx.drawImage(img, f.x, f.y, f.w, f.h, Math.round(fit.dx), Math.round(fit.dy), Math.round(fit.dw), Math.round(fit.dh));
  };
  let i = 0, last = 0, raf = 0;
  const interval = 1000 / fps;
  const tick = (t: number): void => {
    if (!last || t - last >= interval) { last = t; paint(i % grid.cols); i++; }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return { canvas: out, stop: () => { if (raf) cancelAnimationFrame(raf); } };
}

/**
 * Draws the skin's first real frame from a loaded sheet onto a new canvas of boxW × boxH CSS pixels (crisp, nearest-neighbour).
 * Returns null when the sheet has no character art or its pixels can't be read (a tainted canvas).
 * When it returns null, the caller should keep the original image as a fallback.
 */
export function skinCanvas(img: HTMLImageElement, boxW: number, boxH: number): HTMLCanvasElement | null {
  const w = img.naturalWidth, h = img.naturalHeight;
  if (!gridFor(w, h)) return null;
  const work = document.createElement('canvas');
  work.width = w; work.height = h;
  const wctx = work.getContext('2d', { willReadFrequently: true });
  if (!wctx) return null;
  wctx.drawImage(img, 0, 0);
  let frame: Rect | null;
  try {
    const px = wctx.getImageData(0, 0, w, h);
    frame = findSkinFrame(px.data, w, h);
    if (frame) wctx.putImageData(px, 0, 0);
  } catch {
    return null; // tainted canvas: no pixel access
  }
  if (!frame) return null;
  const dpr = window.devicePixelRatio || 1;
  const out = document.createElement('canvas');
  out.width = Math.round(boxW * dpr);
  out.height = Math.round(boxH * dpr);
  out.className = 'skin-canvas';
  const octx = out.getContext('2d');
  if (!octx) return null;
  octx.imageSmoothingEnabled = false; // pixel art stays sharp
  const f = fitRect(frame, out.width, out.height, Math.round(out.height * 0.08));
  octx.drawImage(work, frame.x, frame.y, frame.w, frame.h, Math.round(f.dx), Math.round(f.dy), Math.round(f.dw), Math.round(f.dh));
  return out;
}
