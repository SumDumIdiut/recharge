import { foreignObjects } from '../core/foreign.js';
import { eachLayer } from '../core/layers.js';
import { CELL, cellKey, parseKey } from '../core/types.js';
import { boolOption, groupOption, numberOption, sectionOptions, type ContentType } from './types.js';
import { BOX_TILE_MASKS } from '../box-tile-masks.js';
import type { Atlas } from '../atlas.js';
import type { AmpMap } from '../core/map.js';

export const PHYSICS_BOXES = 'physicsBoxes';
const MAX_TILES = 16;
const DEFAULT_PERCENT = 100;
const MIN_PERCENT = 25;
const MAX_PERCENT = 200;

export interface BoxMotionOptions {
  walkPush?: boolean; wallSlidePush?: boolean; pushSpeed?: number; dashLaunch?: boolean; launchForce?: number; refreshAbilities?: boolean; respawnOnRestart?: boolean;
  mass?: number; boxTransfer?: boolean; launchPlayer?: boolean; impactStrength?: number;
  inheritJump?: boolean; inheritStrength?: number; bounciness?: number;
}
export type BoxTile = [number, number];
export interface BoxSettings extends BoxMotionOptions { widthTiles?: number; heightTiles?: number; tiles?: BoxTile[]; group?: string }
type SizeKey = 'widthTiles' | 'heightTiles';
type MotionKey = 'pushSpeed' | 'launchForce';

const tiles = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(MAX_TILES, Math.max(1, Math.round(value))) : 1;
const sizeOption = (key: SizeKey, label: string) => ({
  ...numberOption(key, label, 1, { min: 1, max: MAX_TILES, unit: 'tiles' }),
  get: (value: unknown) => tiles((value as BoxSettings)?.[key]),
  set: (value: unknown, next: unknown) => ({ ...(value as BoxSettings), [key]: tiles(next) }),
});
export function boxTiles(value: unknown): BoxTile[] {
  const box = value as BoxSettings | undefined;
  if (Array.isArray(box?.tiles) && box.tiles.length) {
    const seen = new Set<string>();
    const result: BoxTile[] = [];
    for (const tile of box.tiles) {
      if (!Array.isArray(tile) || tile.length !== 2 || !tile.every(n => Number.isInteger(n) && Math.abs(n) < MAX_TILES)) continue;
      const key = cellKey(tile[0], tile[1]);
      if (seen.has(key)) continue;
      seen.add(key); result.push(tile);
    }
    if (result.length && fitsBox(result)) return result;
  }
  const result: BoxTile[] = [];
  for (let y = 0; y < tiles(box?.heightTiles); y++) for (let x = 0; x < tiles(box?.widthTiles); x++) result.push([x, y]);
  return result;
}

export function boxTileBounds(shape: readonly BoxTile[]) {
  const xs = shape.map(t => t[0]), ys = shape.map(t => t[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

export function fitsBox(shape: readonly BoxTile[]): boolean {
  const b = boxTileBounds(shape);
  return shape.length > 0 && b.maxX - b.minX < MAX_TILES && b.maxY - b.minY < MAX_TILES
    && shape.every(([x, y]) => Math.abs(x) < MAX_TILES && Math.abs(y) < MAX_TILES);
}

export function tileBoxAt(map: AmpMap, dl: string, x: number, y: number): { key: string; value: BoxSettings } | null {
  for (const [key, value] of map.layers[dl] ?? []) {
    const o = parseKey(key);
    if (boxTiles(value).some(([tx, ty]) => o.x + tx === x && o.y + ty === y)) return { key, value: (value ?? {}) as BoxSettings };
  }
  return null;
}
const percent = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(MAX_PERCENT, Math.max(MIN_PERCENT, value)) : DEFAULT_PERCENT;
const percentOption = (key: MotionKey, label: string, hint: string) => ({
  ...numberOption(key, label, DEFAULT_PERCENT, { min: MIN_PERCENT, max: MAX_PERCENT, unit: '%', hint }),
  get: (value: unknown) => percent((value as BoxSettings)?.[key]),
  set: (value: unknown, next: unknown) => ({ ...(value as BoxSettings), [key]: percent(next) }),
});
const OPTIONS = [
  ...sectionOptions('Pushing', [
    boolOption('walkPush', 'Walk can push', true),
    boolOption('wallSlidePush', 'Wall slide can push', false, { hint: 'Allows the player to push the box while sliding down its side, when walk pushing is enabled.' }),
    percentOption('pushSpeed', 'Walk push speed', 'How quickly the box moves when the player walks into its side.'),
  ]),
  ...sectionOptions('Launching', [
    boolOption('dashLaunch', 'Dash can launch', true),
    percentOption('launchForce', 'Launch force', 'Scales the launch speed and upward lift of a dash.'),
  ]),
  ...sectionOptions('Momentum', [
    numberOption('mass', 'Mass', 1, { min: 0.1, max: 100, step: 0.1 }),
    boolOption('boxTransfer', 'Transfer momentum between boxes', true, { hint: 'Both boxes must allow transfer. They remain solid when transfer is disabled.' }),
    boolOption('launchPlayer', 'Box can launch player', false),
    numberOption('impactStrength', 'Player impact strength', 100, { min: 0, max: 300, step: 10, unit: '%', hint: 'Scales the momentum transferred to the player when a moving box hits them.' }),
    boolOption('inheritJump', 'Player inherits momentum on jump', false),
    numberOption('inheritStrength', 'Jump inheritance', 100, { min: 0, max: 300, step: 10, unit: '%' }),
    numberOption('bounciness', 'Bounciness', 0, { min: 0, max: 100, step: 5, unit: '%' }),
  ]),
  ...sectionOptions('Behaviour', [
    boolOption('refreshAbilities', 'Refresh abilities', false, { hint: 'Refills wall jumps, air jumps and dashes when the player touches the side or stands on top.' }),
    boolOption('respawnOnRestart', 'Respawn on death or restart', false, { hint: 'Returns the box to its placed position when the player dies or enters a course start or reset gate.' }),
  ]),
  groupOption(),
];

export function boxMotion(value: unknown): BoxMotionOptions {
  const box = value as BoxMotionOptions | undefined;
  const pushSpeed = percent(box?.pushSpeed);
  const launchForce = percent(box?.launchForce);
  const mass = motionNumber(box?.mass, 1, 0.1, 100);
  const impactStrength = motionNumber(box?.impactStrength, 100, 0, 300);
  const inheritStrength = motionNumber(box?.inheritStrength, 100, 0, 300);
  const bounciness = motionNumber(box?.bounciness, 0, 0, 100);
  return {
    ...(box?.walkPush === false ? { walkPush: false } : {}),
    ...(box?.wallSlidePush === true ? { wallSlidePush: true } : {}),
    ...(pushSpeed !== DEFAULT_PERCENT ? { pushSpeed } : {}),
    ...(box?.dashLaunch === false ? { dashLaunch: false } : {}),
    ...(launchForce !== DEFAULT_PERCENT ? { launchForce } : {}),
    ...(box?.refreshAbilities === true ? { refreshAbilities: true } : {}),
    ...(box?.respawnOnRestart === true ? { respawnOnRestart: true } : {}),
    ...(mass !== 1 ? { mass } : {}),
    ...(box?.boxTransfer === false ? { boxTransfer: false } : {}),
    ...(box?.launchPlayer === true ? { launchPlayer: true } : {}),
    ...(impactStrength !== 100 ? { impactStrength } : {}),
    ...(box?.inheritJump === true ? { inheritJump: true } : {}),
    ...(inheritStrength !== 100 ? { inheritStrength } : {}),
    ...(bounciness !== 0 ? { bounciness } : {}),
  };
}

export function motionNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export function physicsBoxAt(x: number, y: number, value: unknown) {
  const shape = boxTiles(value), b = boxTileBounds(shape);
  return { x: (x + b.minX) * CELL, y: (y + b.minY) * CELL, w: CELL * (b.maxX - b.minX + 1), h: CELL * (b.maxY - b.minY + 1),
    ...((value as BoxSettings)?.tiles ? { tiles: shape.map(([tx, ty]): BoxTile => [tx - b.minX, ty - b.minY]) } : {}) };
}

export function drawPhysicsBox(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  ctx.fillStyle = '#533e35';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#b68152';
  ctx.fillRect(x + w * 0.1, y + h * 0.1, w * 0.8, h * 0.8);
}

/** Resolve the 47 connected tile variants from the same neighbor mask the loader uses. */
export function boxTileIndex(shape: ReadonlySet<string>, x: number, y: number): number {
  const has = (dx: number, dy: number) => shape.has(cellKey(x + dx, y + dy));
  const n = has(0, 1), e = has(1, 0), s = has(0, -1), w = has(-1, 0);
  const mask = Number(n) | (Number(e) << 1) | (Number(s) << 2) | (Number(w) << 3)
    | (Number(n && e && has(1, 1)) << 4) | (Number(e && s && has(1, -1)) << 5)
    | (Number(s && w && has(-1, -1)) << 6) | (Number(w && n && has(-1, 1)) << 7);
  return BOX_TILE_MASKS.indexOf(mask);
}

export function drawBoxTiles(ctx: CanvasRenderingContext2D, atlas: Atlas, x: number, y: number, size: number, shape: readonly BoxTile[]): void {
  const keys = new Set(shape.map(([tx, ty]) => cellKey(tx, ty)));
  const b = boxTileBounds(shape);
  ctx.imageSmoothingEnabled = false;
  for (const [tx, ty] of shape) {
    const sx = x + (tx - b.minX) * size, sy = y + (b.maxY - ty) * size;
    if (!atlas.draw(ctx, 'physics_box_' + boxTileIndex(keys, tx, ty), sx, sy, size)) drawPhysicsBox(ctx, sx, sy, size, size);
  }
}

export const physicsBoxes: ContentType = {
  id: PHYSICS_BOXES,
  label: 'Physics box',
  layer: PHYSICS_BOXES,
  roles: ['main'],
  exclusive: true,
  live: true,
  brushes: [{ id: 'physicsBox', label: 'Physics box', group: 'Physics', thumb: { sprite: 'physics_box_0' } }],
  place: () => ({}),
  brushOf: () => ({ brush: physicsBoxes.brushes[0] }),
  options: value => [
    ...sectionOptions('Dimensions', (value as BoxSettings)?.tiles ? [
      { key: 'tiles', label: 'Painted tiles', type: 'readout', get: v => boxTiles(v).length, set: v => v, hint: 'Paint or erase individual tiles to change the box shape.' },
    ] : [sizeOption('widthTiles', 'Width'), sizeOption('heightTiles', 'Height')]),
    ...OPTIONS,
  ],
  bounds(x, y, value) {
    const b = physicsBoxAt(x, y, value);
    return { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h };
  },
  cellOf(x, y, map, dl) {
    const hit = map && dl !== undefined ? tileBoxAt(map, dl, x, y) : null;
    return hit ? parseKey(hit.key) : { x, y };
  },
  eraseAt(x, y, map, dl) {
    const hit = tileBoxAt(map, dl, x, y);
    if (!hit) return null;
    const o = parseKey(hit.key);
    if (x === o.x && y === o.y) return { key: hit.key, value: undefined };
    const remaining = boxTiles(hit.value).filter(([tx, ty]) => o.x + tx !== x || o.y + ty !== y);
    return { key: hit.key, value: remaining.length ? { ...hit.value, tiles: remaining } : undefined };
  },
  draw({ ctx, atlas }, _map, _x, _y, value, sx, sy, size) {
    const shape = boxTiles(value), b = boxTileBounds(shape);
    drawBoxTiles(ctx, atlas, sx + b.minX * size, sy - b.maxY * size, size, shape);
  },
  toJson(map, sink) {
    for (const { data } of eachLayer(map, PHYSICS_BOXES)) {
      for (const key of [...data.keys()].sort()) {
        const { x, y } = parseKey(key);
        const value = data.get(key) as BoxSettings | undefined;
        const box = physicsBoxAt(x, y, value);
        const group = value?.group;
        sink.objects.push({
          type: 'physicsBox', x: box.x + box.w / 2, y: box.y + box.h / 2, w: box.w, h: box.h,
          ...(box.tiles ? { tiles: box.tiles } : {}), ...boxMotion(value), ...(group ? { group } : {}), amp: true,
        });
      }
    }
  },
  fromJson(json, map) {
    for (const o of foreignObjects(json)) {
      if (o.type !== 'physicsBox' || typeof o.x !== 'number' || typeof o.y !== 'number' ||
          !Number.isFinite(o.x) || !Number.isFinite(o.y)) continue;
      const widthTiles = tiles(typeof o.w === 'number' ? o.w / CELL : undefined);
      const heightTiles = tiles(typeof o.h === 'number' ? o.h / CELL : undefined);
      const shape = Array.isArray(o.tiles) ? boxTiles({ tiles: o.tiles, widthTiles, heightTiles }) : undefined;
      // The lower-left of a painted shape's bounding rectangle need not be occupied.
      // Anchor imported boxes to an actual tile so selecting/erasing empty space is safe.
      const [ax, ay] = shape?.[0] ?? [0, 0];
      const key = cellKey(Math.floor(o.x / CELL - widthTiles / 2 + 0.5) + ax, Math.floor(o.y / CELL - heightTiles / 2 + 0.5) + ay);
      map.layer(PHYSICS_BOXES).set(key, {
        widthTiles, heightTiles, ...(shape ? { tiles: shape.map(([x, y]): BoxTile => [x - ax, y - ay]) } : {}),
        ...boxMotion(o), ...(typeof o.group === 'string' && o.group ? { group: o.group } : {}),
      });
    }
  },
};
