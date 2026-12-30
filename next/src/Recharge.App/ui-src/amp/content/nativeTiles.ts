/** The base-level exporter supplies exact tiles, not brushes to be autotiled. */
import type { Matrix } from '../atlas.js';
import { addLayer, dataLayer, eachLayer, type Role } from '../core/layers.js';
import type { AmpMap } from '../core/map.js';
import { cellKey, parseKey, type Json } from '../core/types.js';
import { BLOCK_TILEMAPS } from '../core/foreign.js';
import { IDENTITY } from './sink.js';
import type { ContentType } from './types.js';

export const NATIVE_TILES = 'nativeTiles';

// These tilemaps use the editor's 32-unit grid. Keep the remaining planes in
// their packed form, where their own grid and game-only uses still apply.
const GRID_LAYERS = new Map<string, Role>([
  ['Background', 'back'], ['Environmental objects_back', 'back'],
  ['ground', 'main'], ['Ilusorywalls', 'main'], ['blueBlocks', 'main'], ['orangeBlocks', 'main'],
  ['Spikes', 'main'], ['blueSpikes', 'main'], ['orangeSpikes', 'main'], ['Transition ground', 'main'],
  ['Environmental objects', 'front'], ['environmentalObjects_front', 'front'],
]);

interface PackedLayer extends Json { tilemap: string; names: string[]; runs: number[]; ampNativeLayer?: string; ampNativePassthrough?: boolean }
export interface NativeTile { tilemap: string; name: string; matrix: Matrix }

export const isBaseLevelExport = (json: Json | null): boolean => json?.source === 'base-level-export';
const hasNativeTiles = (json: Json): boolean => (json.amp as Json | undefined)?.nativeTiles === true;
const packedLayers = (json: Json): PackedLayer[] => Array.isArray(json.tileLayers) ? json.tileLayers as PackedLayer[] : [];

export function nativeMossOrigin(json: Json | null): readonly [number, number] | null {
  const origin = json?.nativeMossOrigin;
  if (!isBaseLevelExport(json) || !Array.isArray(origin) || origin.length !== 2 || !origin.every(Number.isFinite)) return null;
  return [origin[0], origin[1]];
}

export function nativeMossLayers(json: Json): PackedLayer[] {
  if (!nativeMossOrigin(json)) return [];
  return packedLayers(json).filter((layer) => layer.tilemap === 'moss' && layer.names.every((name) => name === 'Moss'));
}

export function untouchedBaseLayers(json: Json): Json[] {
  const saved = hasNativeTiles(json);
  const moss = nativeMossLayers(json);
  return packedLayers(json)
    .filter((layer) => saved ? layer.ampNativePassthrough === true : !GRID_LAYERS.has(layer.tilemap) && !moss.includes(layer))
    .map((layer) => ({ ...layer, ampNativePassthrough: true }));
}

export function readNativeTiles(json: Json, map: AmpMap): void {
  const saved = hasNativeTiles(json);
  const mats = Array.isArray(json.mats) ? json.mats as Matrix[] : [];
  for (const [tilemap, role] of GRID_LAYERS) {
    for (const layer of packedLayers(json)) {
      if (layer.tilemap !== tilemap || (saved && !layer.ampNativeLayer)) continue;
      const id = saved ? layer.ampNativeLayer! : tilemap === 'ground' ? 'main' : tilemap === 'Background' ? 'back' : addLayer(map, tilemap, role).id;
      const data = map.layer(dataLayer(NATIVE_TILES, id));
      const runs = layer.runs;
      for (let i = 0; i + 4 < runs.length; i += 5) {
        const name = layer.names[runs[i + 3]];
        if (typeof name !== 'string') continue;
        const tile: NativeTile = { tilemap, name, matrix: mats[runs[i + 4]] ?? IDENTITY as Matrix };
        for (let j = 0; j < runs[i + 2]; j++) data.set(cellKey(runs[i + 1] + j, runs[i]), tile);
      }
    }
  }
}

export function nativeSolidAt(map: AmpMap, key: string): boolean {
  if (!isBaseLevelExport(map.raw)) return false;
  for (const { layer, data } of eachLayer(map, NATIVE_TILES)) {
    const tile = data.get(key) as NativeTile | undefined;
    if (layer.role === 'main' && tile && BLOCK_TILEMAPS.has(tile.tilemap) && tile.tilemap !== 'Background' && tile.tilemap !== 'Ilusorywalls') return true;
  }
  return false;
}

export const nativeTiles: ContentType = {
  id: NATIVE_TILES,
  label: 'Native Tile',
  layer: NATIVE_TILES,
  roles: ['back', 'main', 'front'],
  exclusive: true,
  brushes: [],
  place: () => undefined,
  brushOf: () => null,
  options: () => [
    { key: 'name', label: 'Native tile', type: 'readout', get: (v) => (v as NativeTile).name, set: (v) => v },
  ],
  draw(env, _map, _x, _y, value, sx, sy, size) {
    const tile = value as NativeTile;
    env.atlas.draw(env.ctx, tile.name, sx, sy, size, { matrix: tile.matrix });
  },
  toJson(map, sink) {
    for (const { layer, data } of eachLayer(map, NATIVE_TILES)) {
      for (const [key, value] of data) {
        const { x, y } = parseKey(key);
        const tile = value as NativeTile;
        sink.tile(tile.tilemap, tile.name, x, y, tile.matrix, layer.id);
      }
    }
  },
  fromJson() {},
};
