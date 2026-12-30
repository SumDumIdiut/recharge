/**
 * Reading a map file that carries no `amp` layers (made in the old editor, in the game, or downloaded): the game's own tiles and
 * objects, as cells. Content types read the pieces they own from here (their fromJson), so every kind of thing a file names opens
 * in the editor, not only what was saved by this editor.
 */
import type { Json } from './types.js';

export interface ForeignTile { tilemap: string; name: string; x: number; y: number; matrix: number[]; color?: number[] }

/** Tilemaps the blocks and spikes content types turn back into cells; the tile objects on them are re-written on save, so a load drops them from the file's own list. */
export const BLOCK_TILEMAPS = new Set(['ground', 'blueBlocks', 'orangeBlocks', 'Ilusorywalls', 'OvergrowthDestroyedGround', 'Background']);
export const SPIKE_TILEMAPS = new Set(['Spikes', 'blueSpikes', 'orangeSpikes']);
/** Object types the objects content type turns back into cells (and re-writes on save). */
export const OBJECT_TYPES = new Set(['sign', 'spring', 'checkpoint', 'physicsBox', 'upgradeBox', 'nativeOrb', 'nativeTeleporter', 'cameraZone', 'animatedDecoration']);

const IDENT = [1, 0, 0, 1];

/** Every tile a file names: runs of `tileLayers` ([y, x, n, name index, matrix index]) and `tile` objects of the first group. */
export function foreignTiles(json: Json): ForeignTile[] {
  const out: ForeignTile[] = [];
  const mats = (Array.isArray(json.mats) ? json.mats : []) as number[][];
  for (const layer of (Array.isArray(json.tileLayers) ? json.tileLayers : []) as Array<{ tilemap?: string; names?: string[]; runs?: number[] }>) {
    if (typeof layer.tilemap !== 'string') continue;
    const names = layer.names || [], r = layer.runs || [];
    for (let i = 0; i + 4 < r.length; i += 5) {
      const name = names[r[i + 3]];
      if (typeof name !== 'string') continue;
      const matrix = mats[r[i + 4]] || IDENT;
      for (let n = 0; n < r[i + 2]; n++) out.push({ tilemap: layer.tilemap, name, x: r[i + 1] + n, y: r[i], matrix });
    }
  }
  for (const o of foreignObjects(json)) {
    if (o.type !== 'tile' || typeof o.tilemap !== 'string' || typeof o.tileName !== 'string' || typeof o.cellX !== 'number' || typeof o.cellY !== 'number') continue;
    out.push({
      tilemap: o.tilemap, name: o.tileName, x: o.cellX, y: o.cellY,
      matrix: Array.isArray(o.matrix) && o.matrix.length === 4 ? (o.matrix as number[]) : IDENT,
      ...(Array.isArray(o.color) && o.color.length >= 3 ? { color: o.color as number[] } : {}),
    });
  }
  return out;
}

/** The first group's objects that this editor did not write itself. */
export function foreignObjects(json: Json): Array<Record<string, unknown>> {
  const group = (Array.isArray(json.groups) ? json.groups[0] : null) as { objects?: unknown } | null;
  const list = Array.isArray(group?.objects) ? (group!.objects as unknown[]) : [];
  return list.filter((o): o is Record<string, unknown> => !!o && typeof o === 'object' && (o as Json).amp !== true);
}

/** Whether a loaded object is one a content type has turned into cells (so it must not also stay in the file's raw object list). */
export function isConsumedObject(o: unknown): boolean {
  const x = o as Json | null;
  if (!x || typeof x !== 'object' || x.amp === true) return false;
  if (x.type === 'tile') return typeof x.tilemap === 'string' && (BLOCK_TILEMAPS.has(x.tilemap) || SPIKE_TILEMAPS.has(x.tilemap)) && typeof x.cellX === 'number' && typeof x.cellY === 'number';
  // decorations (gameSprite) and cloned game objects (clone) are imported into the editor's Imported layer, so they must
  // not also pass through the raw object list (or they would be written twice on save).
  return typeof x.type === 'string' && (OBJECT_TYPES.has(x.type) || x.type === 'gameSprite' || x.type === 'clone');
}

/** The quarter turns (counter-clockwise) a 2x2 matrix makes, or 0 when it is not a plain turn. */
export function quarterTurnsOf(m: readonly number[]): number {
  for (let q = 0; q < 4; q++) {
    const a = (q * Math.PI) / 2;
    const c = Math.round(Math.cos(a)), s = Math.round(Math.sin(a));
    if (m[0] === c && m[1] === -s && m[2] === s && m[3] === c) return q;
  }
  return 0;
}
