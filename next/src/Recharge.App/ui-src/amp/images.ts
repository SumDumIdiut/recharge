/**
 * The map's own uploaded images: the asset list (names + data URLs) and the decoded <img> elements the editor draws.
 * An image is placed by the `images` content type as a `customSprite` object the game reads from the map's assets/ folder.
 * The bytes travel over the bridge (see pages/amp.ts and AmpService); map.json carries only the names (the `images` list).
 */
import type { AmpMap, ImageAsset } from './core/map.js';
import { contentLayerOf } from './core/layers.js';

export type { ImageAsset } from './core/map.js';

/** The content type's layer id (one editor instance edits one map, so the picker's dynamic image brushes read the active map). */
export const IMAGES = 'images';
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

// The map whose images the picker's dynamic brushes come from (set by the editor when it opens a map).
let active: AmpMap | null = null;
export function setActiveImageMap(map: AmpMap | null): void { active = map; }
export function activeImages(): ImageAsset[] { return active?.images ?? []; }
/** The map the editor has open (null when none). */
export function activeMap(): AmpMap | null { return active; }

export function imageByName(map: AmpMap, name: string): ImageAsset | undefined {
  return map.images.find((i) => i.name === name);
}

// Decoded <img> elements by data URL (shared with the thumbnails); listeners repaint when one finishes.
const elements = new Map<string, HTMLImageElement | null>();
let listeners: Array<() => void> = [];

/** Called when an image finishes decoding (the editor and thumbnails repaint). */
export function onImageLoaded(fn: () => void): () => void {
  listeners.push(fn);
  return () => { listeners = listeners.filter((l) => l !== fn); };
}

/** The decoded element for an image's data URL, loading it on first use (null until it is ready, or when there is no DOM). */
export function imageElement(url: string): HTMLImageElement | null {
  if (!url) return null;
  if (elements.has(url)) return elements.get(url) as HTMLImageElement | null;
  if (typeof Image === 'undefined') { elements.set(url, null); return null; }
  const img = new Image();
  elements.set(url, null);
  img.onload = () => { elements.set(url, img); for (const l of listeners) l(); };
  img.onerror = () => { elements.delete(url); };
  img.src = url;
  return null;
}

const UNSAFE = /[^a-z0-9._-]+/g;
const EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'];

/** A safe, lower-case `base.ext` file name from whatever the upload was called. */
export function sanitizeName(raw: string): string {
  const dot = raw.lastIndexOf('.');
  let base = (dot > 0 ? raw.slice(0, dot) : raw).toLowerCase().replace(UNSAFE, '-').replace(/^[-.]+|[-.]+$/g, '');
  let ext = (dot > 0 ? raw.slice(dot + 1) : '').toLowerCase().replace(UNSAFE, '');
  if (!base) base = 'image';
  if (!EXTS.includes(ext)) ext = 'png';
  return base + '.' + ext;
}

/** `name`, or `name-2`, `name-3`… so it does not collide with an image the map already has. */
export function uniqueName(map: AmpMap, name: string): string {
  if (!map.images.some((i) => i.name === name)) return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; ; n++) { const t = base + '-' + n + ext; if (!map.images.some((i) => i.name === t)) return t; }
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('could not read the file'));
    r.readAsDataURL(file);
  });
}

/** Read an uploaded image file, add it to the map as a dirty asset (its bytes are saved on the next save), and return it. */
export async function addImageFile(map: AmpMap, file: File): Promise<ImageAsset> {
  if (!/^image\//.test(file.type) && !EXTS.includes(sanitizeName(file.name).split('.').pop() as string))
    throw new Error('that file is not an image');
  if (file.size > MAX_IMAGE_BYTES) throw new Error('that image is larger than 4 MB');
  const url = await readAsDataUrl(file);
  const name = uniqueName(map, sanitizeName(file.name));
  const asset: ImageAsset = { name, url, dirty: true };
  map.images = [...map.images, asset];
  imageElement(url); // start decoding so the thumbnail and canvas fill in
  return asset;
}

/** Remove an image, any placements that used it (across every editor layer) and any background trigger switching to it. */
export function removeImage(map: AmpMap, name: string): void {
  map.images = map.images.filter((i) => i.name !== name);
  for (const [id, data] of Object.entries(map.layers)) {
    if (contentLayerOf(id) !== IMAGES) continue;
    for (const [k, v] of [...data]) if ((v as { img?: string } | undefined)?.img === name) map.set(id, k, undefined);
  }
  // background triggers that switched to it go back to "No change"
  for (const [id, data] of Object.entries(map.layers)) {
    if (contentLayerOf(id) !== 'triggers') continue;
    for (const [k, v] of [...data]) {
      const t = v as { background?: unknown } | undefined;
      if (t && typeof t.background === 'object' && (t.background as { image?: string } | null)?.image === name) {
        const { background: _b, ...rest } = t as Record<string, unknown>;
        map.set(id, k, rest);
      }
    }
  }
}
