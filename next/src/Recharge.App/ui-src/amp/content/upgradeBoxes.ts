/** Upgrade boxes made in this editor. Legacy clone upgrades stay in the map's original object list. */
import { eachLayer } from '../core/layers.js';
import { CELL, cellKey, parseKey } from '../core/types.js';
import { foreignObjects } from '../core/foreign.js';
import { CURRENCIES, completeCourses, courses, courseNumber } from './coursedata.js';
import { ampLayer, boolOption, groupOption, numberOption, sectionOptions, selectOption, textOption, type ContentType, type DrawEnv, type OptionDef } from './types.js';
import { TRADE_ABILITIES, tradeAbility, tradeSignalNames, signalName } from './trade.js';

export const UPGRADE_BOXES = 'upgradeBoxes';
export const UPGRADE_KINDS = [
  { id: 'dash', label: '+1 Dash', category: 'Movement', multi: true },
  { id: 'doubleJump', label: '+1 Air jump', category: 'Movement', multi: true },
  { id: 'wallJump', label: 'Wall jump', category: 'Movement' },
  { id: 'blockSwap', label: 'Block swap dash', category: 'Movement' },
  { id: 'omniDash', label: 'Omni dash (-1 air jump)', category: 'Movement' },
  { id: 'zipMovers', label: 'Zip movers', category: 'Level mechanics' },
  { id: 'refreshers', label: 'Orbs', category: 'Level mechanics' },
  { id: 'teleporters', label: 'Teleporters', category: 'Level mechanics' },
  { id: 'personalLight', label: 'Personal light', category: 'Level mechanics' },
  { id: 'clones', label: '+1 Clone', category: 'Course economy', multi: true, local: true },
  { id: 'baseReward', label: 'Base reward', category: 'Course economy', multi: true, local: true },
  { id: 'cloneMult', label: 'Clone reward multiplier', category: 'Course economy', multi: true, local: true },
  { id: 'fastClone', label: 'Fast clone chance', category: 'Clone upgrades', multi: true, local: true },
  { id: 'bigClone', label: 'Big clone chance', category: 'Clone upgrades', multi: true, local: true },
  { id: 'greenReward', label: 'Green clone reward', category: 'Clone upgrades', multi: true, local: true },
  { id: 'redReward', label: 'Red clone reward', category: 'Clone upgrades', multi: true, local: true },
  { id: 'moreWatts', label: 'More watts', category: 'Resources', multi: true, local: true },
  { id: 'cloneDust', label: 'Clone dust generation', category: 'Resources', local: true },
  { id: 'trade', label: 'Ability trade', category: 'Trade' },
] as Array<{ id: string; label: string; category: string; multi?: boolean; local?: boolean }>;

export interface UpgradeBox {
  id?: string; kind: string; label?: string; currency: string;
  pricing: 'fixed' | 'curve' | 'custom' | 'free'; price: number; multiplier: number; addition: number; exponent: number;
  prices: string; max: number; course?: string; scale: number; rotation: number; group?: string;
  takeAbility?: string; takeAll?: boolean; takeAmount?: number; giveAbility?: string; giveAmount?: number; tradeSignal?: string;
}

const DEFAULTS: UpgradeBox = { kind: 'dash', currency: 'Cash', pricing: 'fixed', price: 10, multiplier: 1.5, addition: 0, exponent: 1, prices: '', max: 1, scale: 1, rotation: 0 };
const MAX_PRICE = 1e100;
const MAX_BUYS = 1000;
export const upgradeKind = (kind: string) => UPGRADE_KINDS.find(k => k.id === kind) || UPGRADE_KINDS[0];
const finite = (n: unknown, fallback: number, min: number, max: number): number => typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;

export function upgradeBoxOf(value: unknown): UpgradeBox {
  const b = { ...DEFAULTS, ...(value as Partial<UpgradeBox>) };
  const kind = upgradeKind(b.kind);
  const trade = kind.id === 'trade' ? { takeAbility: tradeAbility(b.takeAbility ?? '')?.value ?? 'wallJump', takeAll: b.takeAll !== false, takeAmount: Math.floor(finite(b.takeAmount, 1, 1, 1000)), giveAbility: b.giveAbility === '' ? '' : tradeAbility(b.giveAbility ?? '')?.value ?? 'dash', giveAmount: Math.floor(finite(b.giveAmount, 1, 1, 1000)), tradeSignal: signalName(b.tradeSignal) } : {};
  return { ...b, ...trade, kind: kind.id, max: kind.multi ? Math.floor(finite(b.max, 1, 1, MAX_BUYS)) : 1,
    prices: typeof b.prices === 'string' ? b.prices : '', label: typeof b.label === 'string' ? b.label : '',
    currency: CURRENCIES.some(([v]) => v === b.currency) ? b.currency : 'Cash',
    pricing: ['fixed', 'curve', 'custom', 'free'].includes(b.pricing) ? b.pricing : 'fixed',
    price: finite(b.price, 10, 0, MAX_PRICE), multiplier: finite(b.multiplier, 1.5, 0, MAX_PRICE),
    addition: finite(b.addition, 0, 0, MAX_PRICE), exponent: finite(b.exponent, 1, 0, 100),
    scale: finite(b.scale, 1, 0.1, 10), rotation: finite(b.rotation, 0, -360, 360) };
}

export function customPrices(b: UpgradeBox): number[] {
  if (typeof b.prices !== 'string' || !b.prices.trim()) return [];
  const values = b.prices.split(',').map(p => p.trim());
  if (values.some(p => !p || !Number.isFinite(Number(p)) || Number(p) < 0 || Number(p) > MAX_PRICE)) return [];
  return values.slice(0, MAX_BUYS).map(Number);
}

/** Same price curve as the runtime. Missing custom entries repeat the last entered price. */
export function priceFor(b: UpgradeBox, bought: number): number {
  if (b.kind === 'trade' || b.pricing === 'free') return 0;
  if (b.pricing === 'custom') { const prices = customPrices(b); return prices[Math.min(bought, prices.length - 1)] ?? b.price; }
  let cost = b.price;
  if (b.pricing === 'curve') for (let i = 0; i < bought; i++) cost = b.multiplier === 0 ? 0 : Math.min(MAX_PRICE, Math.ceil(Math.pow(cost + b.addition, b.exponent) * b.multiplier));
  return cost;
}

export const tradeCostLabel = (b: UpgradeBox): string => {
  const a = tradeAbility(b.takeAbility ?? '');
  return a?.counted ? (b.takeAll ? 'All ' : (b.takeAmount ?? 1) + ' ') + a.label : a?.label ?? 'Ability';
};
export const upgradeLabel = (b: UpgradeBox): string => b.label?.trim() || (b.kind === 'trade' ? 'Trade for ' + (tradeAbility(b.giveAbility ?? '')?.label ?? (b.tradeSignal || 'effect')) : upgradeKind(b.kind).label);
export const priceText = (n: number): string => n >= 1e6 ? n.toExponential(2) : String(Math.round(n * 100) / 100);
const choices = (values: string[]) => values.map(value => ({ value, label: value }));
const set = (b: unknown, key: string, value: unknown) => ({ ...upgradeBoxOf(b), [key]: value });
const categories = [...new Set(UPGRADE_KINDS.map(k => k.category))];
const newId = (): string => 'box-' + (globalThis.crypto?.randomUUID?.() ?? (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)));
const tradeSet = (value: unknown, key: string, next: unknown): UpgradeBox => {
  const b = upgradeBoxOf(value);
  return { ...b, [key]: next, ...(b.id && b[key as keyof UpgradeBox] !== next ? { id: newId() } : {}) };
};
// Moving or repricing a box keeps its purchases. Giving a different upgrade
// creates a new purchase identity, since the old effect was already earned.
function changeKind(value: unknown, kind: string): UpgradeBox {
  const b = upgradeBoxOf(value);
  return { ...b, kind, max: upgradeKind(kind).multi ? b.max : 1, ...(b.id && b.kind !== kind ? { id: newId() } : {}) };
}

// The game's box artwork is centred on its root, with the button below it.
const SPRITE = 'obj_upgrade_box';
const WIDTH = 144, HEIGHT = 264, TOP = 114;
export function upgradeBoxBounds(x: number, y: number, value: unknown) {
  const b = upgradeBoxOf(value), rad = b.rotation * Math.PI / 180;
  const cx = x * CELL + CELL / 2, cy = y * CELL + CELL / 2;
  const corners = [-WIDTH / 2, WIDTH / 2].flatMap(dx => [TOP - HEIGHT, TOP].map(dy => [cx + (dx * Math.cos(rad) - dy * Math.sin(rad)) * b.scale, cy + (dx * Math.sin(rad) + dy * Math.cos(rad)) * b.scale]));
  return { x0: Math.min(...corners.map(p => p[0])), y0: Math.min(...corners.map(p => p[1])), x1: Math.max(...corners.map(p => p[0])), y1: Math.max(...corners.map(p => p[1])) };
}

export function drawUpgradeBox(env: DrawEnv, b: UpgradeBox, cx: number, cy: number, zoom: number, bought = 0): void {
  const { ctx, atlas } = env;
  ctx.save();
  ctx.translate(cx, cy); ctx.rotate(-b.rotation * Math.PI / 180); ctx.scale(zoom * b.scale, zoom * b.scale);
  if (bought >= b.max) ctx.globalAlpha *= 0.55;
  const sprite = atlas.source(SPRITE);
  if (sprite) ctx.drawImage(sprite.img, sprite.x, sprite.y, sprite.w, sprite.h, -WIDTH / 2, -TOP, WIDTH, HEIGHT);
  else { ctx.fillStyle = '#545653'; ctx.fillRect(-WIDTH / 2, -TOP, WIDTH, HEIGHT); }
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#f9ffe4';
  ctx.font = 'bold 16px system-ui, sans-serif'; ctx.fillText(upgradeLabel(b), 0, -22, WIDTH - 20);
  ctx.fillStyle = '#ffb347'; ctx.font = 'bold 15px system-ui, sans-serif';
  ctx.fillText(bought >= b.max ? 'MAX' : b.kind === 'trade' ? tradeCostLabel(b) : priceText(priceFor(b, bought)) + ' ' + CURRENCIES.find(([v]) => v === b.currency)?.[1], 0, 58, WIDTH - 16);
  if (b.max > 1) { ctx.fillStyle = '#f9ffe4'; ctx.font = '12px system-ui, sans-serif'; ctx.fillText(bought + '/' + b.max, 0, 85); }
  ctx.restore();
}

export const upgradeBoxes: ContentType = {
  id: UPGRADE_BOXES, label: 'Upgrade boxes', layer: UPGRADE_BOXES, roles: ['main'], exclusive: false, live: true,
  brushes: [{ id: 'upgradeBox', label: 'Upgrade box', group: 'Objects', thumb: { sprite: SPRITE } }],
  place: () => ({ ...DEFAULTS }), copyForPlacement: v => ({ ...upgradeBoxOf(v), id: newId() }),
  brushOf: v => v ? { brush: upgradeBoxes.brushes[0] } : null,
  bounds: upgradeBoxBounds,
  cellOf(x, y, map, dl) {
    const data = map?.layers[dl ?? UPGRADE_BOXES];
    if (data?.has(cellKey(x, y))) return { x, y };
    for (const [key, value] of data ?? []) {
      const cell = parseKey(key), r = upgradeBoxBounds(cell.x, cell.y, value);
      const cx = x * CELL + CELL / 2, cy = y * CELL + CELL / 2;
      if (cx >= r.x0 && cx <= r.x1 && cy >= r.y0 && cy <= r.y1) return cell;
    }
    return { x, y };
  },
  rotate: (v, by) => set(v, 'rotation', ((upgradeBoxOf(v).rotation + by * 90) % 360 + 360) % 360),
  options(value, ctx): OptionDef[] {
    const b = upgradeBoxOf(value), kind = upgradeKind(b.kind);
    const cs = ctx ? courses(ctx.map).filter(c => c.start) : [];
    const valid = cs.some(c => c.id === b.course);
    const upgrade: OptionDef[] = [
      { ...selectOption('category', 'Category', kind.category, choices(categories)), get: v => upgradeKind(upgradeBoxOf(v).kind).category,
        set: (v, x) => changeKind(v, UPGRADE_KINDS.find(k => k.category === x)?.id ?? 'dash') },
      { ...selectOption('kind', 'Upgrade', b.kind, UPGRADE_KINDS.filter(k => k.category === kind.category).map(k => ({ value: k.id, label: k.label }))),
        set: (v, x) => changeKind(v, String(x)) },
      textOption('label', 'Custom label', '', { hint: 'Empty uses the upgrade name.' }),
      ...(kind.multi ? [numberOption('max', 'Maximum purchases', 1, { min: 1, max: MAX_BUYS, step: 1, set: (v, x) => set(v, 'max', Math.floor(Number(x))) })] : []),
    ];
    if (b.kind === 'trade') {
      const signals = ctx ? tradeSignalNames(ctx.map) : [];
      const configured = b.tradeSignal ?? '';
      const take = tradeAbility(b.takeAbility ?? ''), give = tradeAbility(b.giveAbility ?? '');
      const invalid = !b.giveAbility && !configured ? 'Select an ability or signal' : b.takeAbility === b.giveAbility ? 'Choose different abilities' : configured && !signals.includes(configured) ? 'Signal has no receiver' : '';
      return [...sectionOptions('Upgrade', upgrade), ...sectionOptions('Trade', [
        { ...selectOption('takeAbility', 'Give up', 'wallJump', TRADE_ABILITIES), set: (v, x) => tradeSet(v, 'takeAbility', String(x)) },
        ...(take?.counted ? [{ ...boolOption('takeAll', 'Remove entire ability', true), set: (v: unknown, x: unknown) => tradeSet(v, 'takeAll', !!x) }, ...(!b.takeAll ? [{ ...numberOption('takeAmount', 'Charges surrendered', 1, { min: 1, max: 1000 }), set: (v: unknown, x: unknown) => tradeSet(v, 'takeAmount', Math.floor(Number(x))) }] : [])] : []),
        { ...selectOption('giveAbility', 'Receive', 'dash', [{ value: '', label: 'No ability' }, ...TRADE_ABILITIES]), set: (v, x) => tradeSet(v, 'giveAbility', String(x)) },
        ...(give?.counted ? [{ ...numberOption('giveAmount', 'Charges received', 1, { min: 1, max: 1000 }), set: (v: unknown, x: unknown) => tradeSet(v, 'giveAmount', Math.floor(Number(x))) }] : []),
        { ...selectOption('tradeSignal', 'Activate signal', '', [{ value: '', label: 'None' }, ...choices(signals), ...(configured && !signals.includes(configured) ? [{ value: configured, label: configured + ' (missing)' }] : [])], { hint: 'Give a trigger or one-shot node a Trade signal name, then select that signal here.' }), set: (v, x) => tradeSet(v, 'tradeSignal', String(x)) },
        ...(invalid ? [{ key: 'tradeStatus', label: 'Status', type: 'readout' as const, get: () => invalid, set: (v: unknown) => v }] : []),
      ]), ...sectionOptions('Appearance', [numberOption('scale', 'Scale', 1, { min: 0.1, max: 10, step: 0.1 }), numberOption('rotation', 'Rotation', 0, { min: -360, max: 360, step: 1, unit: '°' })]), groupOption()];
    }
    const pricing: OptionDef[] = [selectOption('currency', 'Currency', 'Cash', CURRENCIES.map(([value, label]) => ({ value, label }))),
      selectOption('pricing', 'Pricing', 'fixed', [{ value: 'fixed', label: 'Fixed price' }, { value: 'curve', label: 'Increasing price' }, { value: 'custom', label: 'Custom prices' }, { value: 'free', label: 'Free' }]),
      ...(b.pricing !== 'free' ? [numberOption('price', 'Starting price', 10, { max: MAX_PRICE, step: 1 })] : []),
      ...(b.pricing === 'curve' ? [numberOption('multiplier', 'Multiplier', 1.5, { max: MAX_PRICE, step: 0.1 }), numberOption('addition', 'Addition', 0, { max: MAX_PRICE }), numberOption('exponent', 'Exponent', 1, { max: 100, step: 0.05 })] : []),
      ...(b.pricing === 'custom' ? [textOption('prices', 'Custom prices', '', { hint: 'Comma-separated prices. Repeats the last price for remaining purchases.' })] : []),
      { key: 'preview', label: 'Prices', type: 'readout', get: v => { const p = upgradeBoxOf(v); return (p.pricing === 'custom' && p.prices.trim() && !customPrices(p).length ? 'Invalid list; ' : '') + Array.from({ length: Math.min(8, p.max) }, (_, i) => priceText(priceFor(p, i))).join(', ') + (p.max > 8 ? ' …' : ''); }, set: v => v },
    ];
    return [
      ...sectionOptions('Upgrade', upgrade), ...sectionOptions('Pricing', pricing),
      ...sectionOptions('Course', [
        { ...selectOption('course', 'Start gate', '', [{ value: '', label: 'None' }, ...cs.map(c => ({ value: c.id, label: 'Course ' + courseNumber(ctx!.map, c.id) + ' start' }))]), get: v => cs.some(c => c.id === upgradeBoxOf(v).course) ? upgradeBoxOf(v).course : '',
          set: (v, x) => { const p = upgradeBoxOf(v), course = String(x); return { ...p, course, ...(p.id && upgradeKind(p.kind).local && p.course !== course ? { id: newId() } : {}) }; } },
        ...(kind.local && !valid ? [{ key: 'courseRequired', label: 'Status', type: 'readout' as const, get: () => 'Needs a course', set: (v: unknown) => v }] : []),
      ]),
      ...sectionOptions('Appearance', [numberOption('scale', 'Scale', 1, { min: 0.1, max: 10, step: 0.1 }), numberOption('rotation', 'Rotation', 0, { min: -360, max: 360, step: 1, unit: '°' })]), groupOption(),
    ];
  },
  draw(env, _map, _x, _y, value, sx, sy, size) { drawUpgradeBox(env, upgradeBoxOf(value), sx + size / 2, sy + size / 2, size / CELL); },
  cleanup(map, edit) {
    const alive = new Set(courses(map).filter(c => c.start).map(c => c.id));
    for (const { id, data } of eachLayer(map, UPGRADE_BOXES)) for (const [key, value] of data) {
      const b = upgradeBoxOf(value);
      if (b.course && !alive.has(b.course)) edit(id, key, { ...b, course: '' });
    }
  },
  toJson(map, sink) {
    const alive = new Set(completeCourses(map).map(c => c.id));
    for (const { id, data } of eachLayer(map, UPGRADE_BOXES)) for (const [key, value] of data) {
      const b = upgradeBoxOf(value), c = parseKey(key);
      sink.objects.push({ ...b, ...(b.kind === 'trade' ? { pricing: 'free', course: undefined } : {}), prices: customPrices(b), type: 'upgradeBox', x: c.x * CELL + CELL / 2, y: c.y * CELL + CELL / 2,
        id: b.id || 'box-' + id + '-' + key, ...(b.course && alive.has(b.course) ? {} : { course: undefined }), amp: true });
    }
  },
  fromJson(json, map) {
    const pairs = ampLayer(json, UPGRADE_BOXES);
    if (pairs) { for (const [k, v] of pairs) map.layer(UPGRADE_BOXES).set(k, v); return; }
    for (const o of foreignObjects(json)) {
      if (o.type !== 'upgradeBox' || typeof o.x !== 'number' || typeof o.y !== 'number') continue;
      const key = cellKey(Math.floor(o.x / CELL), Math.floor(o.y / CELL));
      const { x, y, type, amp, ...rest } = o;
      map.layer(UPGRADE_BOXES).set(key, upgradeBoxOf({ ...rest, id: o.id || 'box-' + key, prices: Array.isArray(o.prices) ? o.prices.join(', ') : '' }));
    }
  },
};
