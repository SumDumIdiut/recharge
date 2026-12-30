/**
 * The map's own music files: imported with "Import music…" on a Music trigger, saved into the map's `assets/` folder, and played
 * in the game by the trigger's `asset:<name>` choice (MapMedia.PlayAsset). map.json lists them as `musicFiles`. Only the file's
 * path travels over the bridge (the app copies it on save), so a long song never has to fit in a page message.
 */
import type { AmpMap, MusicAsset } from './core/map.js';
import { activeMap } from './images.js';

export type { MusicAsset } from './core/map.js';

/** What the game can decode from a map's assets (MapMedia picks the AudioType by extension). */
export const MUSIC_EXTENSIONS = ['ogg', 'mp3', 'wav'];

const UNSAFE = /[^a-z0-9._-]+/g;

/** The map's imported music (of the map the editor has open). */
export function activeMusic(): MusicAsset[] { return activeMap()?.musicFiles ?? []; }

/** A safe, lower-case `base.ext` file name from a picked file's path (either OS), or null when it isn't a music file. */
export function musicFileName(path: string): string | null {
  const raw = path.split(/[\\/]/).pop() || '';
  const dot = raw.lastIndexOf('.');
  const ext = (dot > 0 ? raw.slice(dot + 1) : '').toLowerCase();
  if (!MUSIC_EXTENSIONS.includes(ext)) return null;
  const base = raw.slice(0, dot).toLowerCase().replace(UNSAFE, '-').replace(/^[-.]+|[-.]+$/g, '') || 'music';
  return base + '.' + ext;
}

/** `name`, or `name-2`, `name-3`… so it collides with nothing already in the map's assets folder (images share it). */
export function uniqueMusicName(map: AmpMap, name: string): string {
  const taken = (n: string): boolean => map.musicFiles.some((m) => m.name === n) || map.images.some((i) => i.name === n);
  if (!taken(name)) return name;
  const dot = name.lastIndexOf('.');
  const base = name.slice(0, dot), ext = name.slice(dot);
  for (let n = 2; ; n++) { const t = base + '-' + n + ext; if (!taken(t)) return t; }
}

/** Add a picked file to the map as an import to copy on the next save; returns it. A file already imported from the same path is reused. */
export function addMusicFile(map: AmpMap, path: string): MusicAsset {
  const same = map.musicFiles.find((m) => m.source === path);
  if (same) return same;
  const name = musicFileName(path);
  if (!name) throw new Error('Choose an .ogg, .mp3 or .wav file.');
  const asset: MusicAsset = { name: uniqueMusicName(map, name), source: path };
  map.musicFiles = [...map.musicFiles, asset];
  return asset;
}

/** The trigger choice label for an imported file. */
export function musicLabel(name: string): string { return 'Imported: ' + name; }

// The page (pages/amp.ts) supplies the picker: it chooses a file, adds it, and points the selected trigger (or the brush) at it.
let importer: (() => void) | null = null;
export function setMusicImporter(fn: (() => void) | null): void { importer = fn; }
/** Start an import (the "Import music…" button). Does nothing when no page is attached (tests). */
export function importMusic(): void { importer?.(); }
