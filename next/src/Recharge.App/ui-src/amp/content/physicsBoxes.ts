import { foreignObjects } from '../core/foreign.js';
import { eachLayer } from '../core/layers.js';
import { CELL, cellKey, parseKey } from '../core/types.js';
import { boolOption, groupOption, numberOption, sectionOptions, type ContentType } from './types.js';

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
interface BoxSettings extends BoxMotionOptions { widthTiles?: number; heightTiles?: number; group?: string }
type SizeKey = 'widthTiles' | 'heightTiles';
type MotionKey = 'pushSpeed' | 'launchForce';

const tiles = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(MAX_TILES, Math.max(1, Math.round(value))) : 1;
const sizeOption = (key: SizeKey, label: string) => ({
  ...numberOption(key, label, 1, { min: 1, max: MAX_TILES, unit: 'tiles' }),
  get: (value: unknown) => tiles((value as BoxSettings)?.[key]),
  set: (value: unknown, next: unknown) => ({ ...(value as BoxSettings), [key]: tiles(next) }),
});
const percent = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(MAX_PERCENT, Math.max(MIN_PERCENT, value)) : DEFAULT_PERCENT;
const percentOption = (key: MotionKey, label: string, hint: string) => ({
  ...numberOption(key, label, DEFAULT_PERCENT, { min: MIN_PERCENT, max: MAX_PERCENT, unit: '%', hint }),
  get: (value: unknown) => percent((value as BoxSettings)?.[key]),
  set: (value: unknown, next: unknown) => ({ ...(value as BoxSettings), [key]: percent(next) }),
});
const OPTIONS = [
  ...sectionOptions('Dimensions', [sizeOption('widthTiles', 'Width'), sizeOption('heightTiles', 'Height')]),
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
  const box = value as BoxSettings | undefined;
  return { x: x * CELL, y: y * CELL, w: CELL * tiles(box?.widthTiles), h: CELL * tiles(box?.heightTiles) };
}

export function drawPhysicsBox(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  ctx.fillStyle = '#533e35';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#b68152';
  ctx.fillRect(x + w * 0.1, y + h * 0.1, w * 0.8, h * 0.8);
}

export const physicsBoxes: ContentType = {
  id: PHYSICS_BOXES,
  label: 'Physics box',
  layer: PHYSICS_BOXES,
  roles: ['main'],
  exclusive: true,
  live: true,
  brushes: [{ id: 'physicsBox', label: 'Physics box', group: 'Physics', thumb: { glyph: '□', color: '#b68152' } }],
  place: () => ({}),
  brushOf: () => ({ brush: physicsBoxes.brushes[0] }),
  options: () => OPTIONS,
  bounds(x, y, value) {
    const b = physicsBoxAt(x, y, value);
    return { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h };
  },
  cellOf(x, y, map, dl) {
    const data = dl === undefined ? undefined : map?.layers[dl];
    let anchor = { x, y };
    if (data) for (const [key, value] of data) {
      const cell = parseKey(key);
      const b = physicsBoxAt(cell.x, cell.y, value);
      if (x >= cell.x && y >= cell.y && x * CELL < b.x + b.w && y * CELL < b.y + b.h) anchor = cell;
    }
    return anchor;
  },
  draw({ ctx }, _map, x, y, value, sx, sy, size) {
    const b = physicsBoxAt(x, y, value);
    const w = size * b.w / CELL, h = size * b.h / CELL;
    drawPhysicsBox(ctx, sx, sy + size - h, w, h);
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
          ...boxMotion(value), ...(group ? { group } : {}), amp: true,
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
      const key = cellKey(Math.floor(o.x / CELL - widthTiles / 2 + 0.5), Math.floor(o.y / CELL - heightTiles / 2 + 0.5));
      map.layer(PHYSICS_BOXES).set(key, {
        widthTiles, heightTiles, ...boxMotion(o), ...(typeof o.group === 'string' && o.group ? { group: o.group } : {}),
      });
    }
  },
};
