/**
 * Trigger zones: a rectangle that acts when the player walks into it (the old Amplifier's "triggers"). Each has a kind - switch the
 * music / background, show / hide / toggle / move a group, teleport, kill, swap block colours, set respawn, zoom the camera, show a
 * message. A zone is centred on its anchor cell; its size and any marker offset are in level units, exactly as the old editor kept them.
 * It saves as the same `trigger` object the old editor's triggerJson wrote.
 *
 * Not ported: the base level's own triggers (the new editor has no base level), the music file library (a music trigger picks
 * the game's tracks; a background trigger picks "the level's own" or one of the map's uploaded images), and "group starts hidden".
 */
import type { AmpMap } from '../core/map.js';
import { eachLayer } from '../core/layers.js';
import { CELL, parseKey, type Json } from '../core/types.js';
import type { JsonSink } from './sink.js';
import { activeImages } from '../images.js';
import { activeMusic, importMusic, musicLabel } from '../music.js';
import { ampLayer, boolOption, numberOption, selectOption, textOption, type Brush, type ContentType, type DrawEnv, type OptionDef } from './types.js';
import { TRADE_TRIGGERS, signalName } from './trade.js';

export const TRIGGERS = 'triggers';

export interface TriggerKind { label: string; group: string; color: string; glyph: string; about: string; hidden?: boolean }

/** The old editor's TRIGGER_KINDS, in its order. `hidden` kinds still load/save but aren't offered when placing. */
export const TRIGGER_KINDS: Record<string, TriggerKind> = {
  startZip: { glyph: '>', label: 'Start zip mover', group: 'Groups', color: '#41f88d', about: 'starts movers in the named group configured for trigger activation' },
  background: { glyph: '▦', label: 'Background', group: 'Level', color: '#c792ff', about: 'switches the background when the player walks in' },
  show: { glyph: '+', label: 'Show group', group: 'Groups', color: '#5fd4a0', about: 'turns a group on' },
  hide: { glyph: '−', label: 'Hide group', group: 'Groups', color: '#e0736a', about: 'turns a group off' },
  toggle: { glyph: '⇄', label: 'Toggle group', group: 'Groups', color: '#e0c36a', about: 'flips a group on / off' },
  move: { glyph: '↔', label: 'Move group', group: 'Groups', color: '#6aa8e0', about: 'slides a group by an offset' },
  teleport: { glyph: '◎', label: 'Teleport', group: 'Player', color: '#b07bff', about: 'sends the player to the marker' },
  kill: { glyph: '✕', label: 'Kill zone', group: 'Player', color: '#ff4f6d', about: 'kills the player like a spike' },
  swapBlocks: { glyph: '⇆', label: 'Swap block colours', group: 'Player', color: '#e0c36a', about: 'swaps blue and orange blocks' },
  respawn: { glyph: '⚑', label: 'Set respawn', group: 'Player', color: '#41f88d', about: 'the player respawns at the marker' },
  zoom: { glyph: '⌕', label: 'Camera zoom', group: 'Camera', color: '#7ad7f0', about: 'zooms the camera while inside' },
  message: { glyph: '✉', label: 'Message', group: 'Camera', color: '#f0f07a', about: 'shows text on screen' },
  launch: { glyph: '⇡', label: 'Launch pad', group: 'Player', color: '#ff9a3c', about: 'flings the player when they walk in' },
  boost: { glyph: '⚡', label: 'Stat zone', group: 'Player', color: '#7affc3', about: 'scales run speed / jump / gravity / dash while inside' },
  abilities: { glyph: '✦', label: 'Set abilities', group: 'Player', color: '#9ae66e', about: 'sets air-jump / air-dash counts and unlocks abilities' },
  refill: { glyph: '↻', label: 'Refill pad', group: 'Player', color: '#5fd4a0', about: 'tops up the player\'s air jumps and dashes' },
  slowmo: { glyph: '◷', label: 'Slow-mo zone', group: 'Camera', color: '#b0a0ff', about: 'slows or speeds time while inside' },
  music: { glyph: '♫', label: 'Music', group: 'Sound', color: '#c792ff', about: 'switches the music when the player walks in' },
  sfx: { glyph: '♬', label: 'Sound effect', group: 'Sound', color: '#f0a7ff', about: 'plays a game sound effect by name' },
  wind: { glyph: '≈', label: 'Wind / push', group: 'Player', color: '#8fd0ff', about: 'pushes the player while inside' },
  // Legacy combined music+background trigger (now split into the Background and Music triggers). Kept so old maps still load and edit.
  media: { glyph: '♪', label: 'Music / background', group: 'Level', color: '#c792ff', about: 'switches them when the player walks in', hidden: true },
};
export const GROUP_KINDS = new Set(['show', 'hide', 'toggle', 'move', 'startZip']);
export const MARKER_KINDS = new Set(['teleport', 'respawn']);
/** The game's tracks a media trigger can switch to. */
export const GAME_TRACKS: Array<[string, string]> = [['Area1Track1', 'Area 1 - track 1'], ['Area1Track2', 'Area 1 - track 2'], ['Area2Track1', 'Area 2 - track 1'], ['Area2Track2', 'Area 2 - track 2'], ['TripBreaker', 'Trip breaker'], ['Overgrowth', 'Overgrowth']];

export interface Background { image: string; parallax?: number; scale?: number }
export interface Trigger {
  kind: string; w: number; h: number; once?: boolean;
  invisible?: boolean;
  tradeSignal?: string;
  music?: string; background?: 'level' | Background;
  group?: string; dx?: number; dy?: number; time?: number; back?: boolean;
  tx?: number; ty?: number; size?: number; text?: string; seconds?: number;
  vx?: number; vy?: number; speed?: number; jump?: number; gravity?: number; dash?: number;
  setJumps?: boolean; airJumps?: number; setDashes?: boolean; airDashes?: number;
  giveDash?: boolean; giveDoubleJump?: boolean; giveWallJump?: boolean; timeScale?: number;
  sound?: string; volume?: number; wx?: number; wy?: number;
}

/** A fresh trigger of a kind with the old editor's defaults (newTrigger). */
export function newTrigger(kind: string): Trigger {
  const t: Trigger = { kind, w: 256, h: 256 };
  if (kind === 'move') Object.assign(t, { dx: 0, dy: 256, time: 1 });
  if (MARKER_KINDS.has(kind)) Object.assign(t, { tx: 512, ty: 0 });
  if (kind === 'zoom') t.size = 1.5;
  if (kind === 'message') Object.assign(t, { text: 'Hello!', seconds: 3 });
  if (kind === 'launch') Object.assign(t, { vx: 0, vy: 700 });
  if (kind === 'boost') Object.assign(t, { speed: 1, jump: 1, gravity: 0.5, dash: 1 });
  if (kind === 'abilities') Object.assign(t, { setJumps: true, airJumps: 2, setDashes: true, airDashes: 1 });
  if (kind === 'slowmo') t.timeScale = 0.5;
  if (kind === 'music') t.music = 'game:Area1Track1';
  if (kind === 'sfx') Object.assign(t, { sound: '', volume: 1 });
  if (kind === 'wind') Object.assign(t, { wx: 200, wy: 0 });
  if (kind === 'background') t.background = 'level';
  if (GROUP_KINDS.has(kind)) t.group = '1';
  return t;
}
const kindOf = (t: Trigger): string => (TRIGGER_KINDS[t.kind] ? t.kind : 'background');
const norm = (v: unknown): Trigger => ({ kind: 'background', w: 256, h: 256, ...((v as Partial<Trigger>) || {}) });

/** The text shown on a zone (the old triggerLabel). */
export function triggerLabel(t: Trigger): string {
  const k = kindOf(t), d = TRIGGER_KINDS[k];
  if (k === 'media') {
    const music = !t.music ? '' : t.music === 'level' ? 'level music' : t.music === 'none' ? 'silence' : (GAME_TRACKS.find(([id]) => 'game:' + id === t.music)?.[1] ?? t.music.replace(/^asset:/, ''));
    const bg = !t.background ? '' : t.background === 'level' ? 'level background' : t.background.image;
    return [music ? '♪ ' + music : '', bg ? 'bg ' + bg : ''].filter(Boolean).join('  ·  ') || 'TRIGGER (does nothing yet)';
  }
  const extra = GROUP_KINDS.has(k) ? ' "' + (t.group || '?') + '"' + (k === 'move' ? ` by ${t.dx || 0}, ${t.dy || 0}` : '')
    : k === 'zoom' ? ' x' + (t.size || 1) : k === 'message' ? ': ' + (t.text || '')
    : k === 'launch' ? ` ${t.vx || 0}, ${t.vy || 0}`
    : k === 'abilities' ? ' ' + [t.setJumps ? (t.airJumps ?? 0) + 'j' : '', t.setDashes ? (t.airDashes ?? 0) + 'd' : ''].filter(Boolean).join(' ')
    : k === 'slowmo' ? ' x' + (t.timeScale ?? 0.5)
    : k === 'background' ? ' ' + (!t.background ? 'none' : t.background === 'level' ? 'level' : t.background.image)
    : k === 'music' ? ' ' + (t.music === 'none' ? 'silence' : t.music === 'level' ? 'level' : (GAME_TRACKS.find(([id]) => 'game:' + id === t.music)?.[1] ?? (t.music ?? '').replace(/^asset:/, '')))
    : k === 'sfx' ? ': ' + (t.sound || '?')
    : k === 'wind' ? ` ${t.wx || 0}, ${t.wy || 0}` : '';
  return d.label.toUpperCase() + extra + (t.once ? ' (once)' : '') + (t.tradeSignal && TRADE_TRIGGERS.has(k) ? ' [Trade: ' + signalName(t.tradeSignal) + ']' : '');
}

/** The saved object, as the old triggerJson wrote it (the zone's centre is (x, y) in level units). */
export function triggerJson(t: Trigger, x: number, y: number): Json {
  const k = kindOf(t);
  const o: Json = { type: 'trigger', kind: k, x: Math.round(x), y: Math.round(y), w: t.w, h: t.h, ...(t.once ? { once: true } : {}) };
  if (t.invisible === true) o.invisible = true;
  if (TRADE_TRIGGERS.has(k) && signalName(t.tradeSignal)) o.tradeSignal = signalName(t.tradeSignal);
  if (k === 'media') Object.assign(o, t.music ? { music: t.music } : {}, t.background ? { background: t.background === 'level' ? 'level' : { image: t.background.image, parallax: t.background.parallax ?? 0.8, scale: t.background.scale ?? 1 } } : {});
  if (k === 'background') Object.assign(o, t.background ? { background: t.background === 'level' ? 'level' : { image: t.background.image, parallax: t.background.parallax ?? 0.8, scale: t.background.scale ?? 1 } } : {});
  if (GROUP_KINDS.has(k)) o.group = t.group || '';
  else if (t.group) o.group = t.group; // a zone's own group membership (so it can be shown / hidden / toggled)
  if (k === 'move') Object.assign(o, { dx: t.dx || 0, dy: t.dy || 0, time: t.time ?? 1, ...(t.back ? { back: true } : {}) });
  if (MARKER_KINDS.has(k)) Object.assign(o, { tx: Math.round(x + (t.tx || 0)), ty: Math.round(y + (t.ty || 0)) });
  if (k === 'zoom') o.size = t.size || 1;
  if (k === 'message') Object.assign(o, { text: t.text || '', seconds: t.seconds ?? 3 });
  if (k === 'launch') Object.assign(o, { vx: t.vx || 0, vy: t.vy || 0 });
  if (k === 'boost') Object.assign(o, { speed: t.speed ?? 1, jump: t.jump ?? 1, gravity: t.gravity ?? 1, dash: t.dash ?? 1 });
  if (k === 'abilities') Object.assign(o, { setJumps: !!t.setJumps, airJumps: t.airJumps ?? 1, setDashes: !!t.setDashes, airDashes: t.airDashes ?? 1 },
    t.giveDash ? { giveDash: true } : {}, t.giveDoubleJump ? { giveDoubleJump: true } : {}, t.giveWallJump ? { giveWallJump: true } : {});
  if (k === 'slowmo') o.timeScale = t.timeScale ?? 0.5;
  if (k === 'music') o.music = t.music || '';
  if (k === 'sfx') Object.assign(o, { sound: t.sound || '', volume: t.volume ?? 1 });
  if (k === 'wind') Object.assign(o, { wx: t.wx || 0, wy: t.wy || 0 });
  return o;
}

const patch = (v: unknown, p: Partial<Trigger>): Trigger => ({ ...norm(v), ...p });
const num = (key: keyof Trigger, label: string, def: number, extra: Partial<OptionDef> = {}): OptionDef => ({
  ...numberOption(key, label, def, extra),
  get: (v) => (norm(v)[key] as number | undefined) ?? def,
  set: (v, x) => patch(v, { [key]: Number(x) } as Partial<Trigger>),
});

const MUSIC_CHOICES = [{ value: '', label: 'No change' }, { value: 'level', label: "The level's own" }, { value: 'none', label: 'Silence' }, ...GAME_TRACKS.map(([id, t]) => ({ value: 'game:' + id, label: t }))];

/** The game's tracks, then the map's imported music (and the trigger's own file, if the map no longer lists it, so it stays selectable). */
export function musicChoices(current?: string): Array<{ value: string; label: string }> {
  const imported = activeMusic().map((m) => ({ value: 'asset:' + m.name, label: musicLabel(m.name) }));
  const stray = current?.startsWith('asset:') && !imported.some((c) => c.value === current) ? [{ value: current, label: musicLabel(current.slice(6)) }] : [];
  return [...MUSIC_CHOICES, ...imported, ...stray];
}

/** The "Import music…" button under a music choice: the page picks the file and points this trigger at it. */
const IMPORT_MUSIC: OptionDef = {
  key: 'importMusic', label: 'Import music…', type: 'button',
  hint: 'Add your own .ogg, .mp3 or .wav file. It is saved into this map\'s folder and goes with the map when you upload it.',
  get: () => null,
  set: (v) => { importMusic(); return v; },
};

export const triggers: ContentType = {
  id: 'triggers',
  label: 'Triggers',
  layer: TRIGGERS,
  // A zone can live in any layer so it can be filed behind background or in front of foreground
  // objects; it saves as the same flat `trigger` object regardless of layer (the game ignores it).
  roles: ['back', 'main', 'front'],
  exclusive: false,
  live: true,
  /** A zone is erased (and picked) anywhere its rectangle covers, by its anchor cell. */
  cellOf(x, y, map, dl) {
    if (!map || !dl) return null;
    const data = map.layers[dl];
    if (!data) return null;
    const px = x * CELL + CELL / 2, py = y * CELL + CELL / 2;
    let best: { key: string; dist: number } | null = null;
    for (const [key, v] of data) {
      const t = norm(v), c = parseKey(key);
      const cx = c.x * CELL + CELL / 2, cy = c.y * CELL + CELL / 2;
      // half the zone plus half a cell: any cell the tinted rectangle touches
      const hw = t.w / 2 + CELL / 2, hh = t.h / 2 + CELL / 2;
      const dx = Math.abs(px - cx), dy = Math.abs(py - cy);
      if (dx <= hw && dy <= hh) {
        const dist = Math.hypot(dx, dy);
        if (!best || dist < best.dist) best = { key, dist };
      }
    }
    return best ? parseKey(best.key) : null;
  },
  brushes: Object.entries(TRIGGER_KINDS).filter(([, d]) => !d.hidden).map(([id, d]): Brush => ({ id, label: d.label, group: d.group, thumb: { glyph: d.glyph, color: d.color } })),
  place: (brush) => newTrigger(brush.id),
  brushOf(value) {
    if (!value) return null;
    const b = triggers.brushes.find((x) => x.id === kindOf(norm(value)));
    return b ? { brush: b } : null;
  },
  options(value): OptionDef[] {
    const t = norm(value), k = kindOf(t);
    const out: OptionDef[] = [{
      key: 'kind', label: 'Kind', type: 'select', hint: TRIGGER_KINDS[k].about, choices: Object.entries(TRIGGER_KINDS).filter(([v, d]) => !d.hidden || v === k).map(([v, d]) => ({ value: v, label: d.label })),
      get: (v) => kindOf(norm(v)),
      set: (v, x) => ({ ...newTrigger(String(x)), w: norm(v).w, h: norm(v).h, ...(norm(v).once ? { once: true } : {}), ...(norm(v).invisible === true ? { invisible: true } : {}), ...(TRADE_TRIGGERS.has(String(x)) && norm(v).tradeSignal ? { tradeSignal: norm(v).tradeSignal } : {}), kind: String(x) }),
    }, boolOption('invisible', 'Invisible in game', false, { hint: 'Hides the coloured trigger box in the game while keeping the trigger active and visible in Amplifier.' })];
    if (k === 'media' || k === 'background') {
      if (k === 'media') out.push({ ...selectOption('music', 'Music', '', musicChoices(t.music)), get: (v) => norm(v).music ?? '', set: (v, x) => { const { music: _m, ...rest } = norm(v); return String(x) ? { ...rest, music: String(x) } : rest; } }, IMPORT_MUSIC);
      const custom = typeof t.background === 'object';
      // The map's own images (uploaded with "+ Add image" in the Images palette) can be switched to; one the map no longer lists is kept as "Image from the file".
      const mapImages = activeImages().map((i) => i.name);
      const listed = custom && mapImages.includes((t.background as Background).image);
      out.push({
        key: 'background', label: 'Background', type: 'select', hint: 'Switch to the level\'s own background or to one of this map\'s images. Add images with "+ Add image" in the Images palette.',
        choices: [{ value: '', label: 'No change' }, { value: 'level', label: "The level's own" }, ...mapImages.map((n) => ({ value: 'img:' + n, label: 'Image: ' + n })), ...(custom && !listed ? [{ value: 'custom', label: 'Image from the file' }] : [])],
        get: (v) => { const b = norm(v).background; return !b ? '' : b === 'level' ? 'level' : activeImages().some((i) => i.name === b.image) ? 'img:' + b.image : 'custom'; },
        set: (v, x) => {
          const { background: b, ...rest } = norm(v); const s = String(x);
          if (s === 'level') return { ...rest, background: 'level' };
          if (s.startsWith('img:')) return { ...rest, background: { ...(typeof b === 'object' ? b : {}), image: s.slice(4) } };
          return s === 'custom' && b ? { ...rest, background: b } : rest;
        },
      });
      if (custom) {
        const bg = (v: unknown): Background => (norm(v).background as Background);
        out.push({ ...numberOption('parallax', 'Parallax', 0.8, { min: 0, max: 1, step: 0.05 }), get: (v) => bg(v).parallax ?? 0.8, set: (v, x) => patch(v, { background: { ...bg(v), parallax: Number(x) } }) });
        out.push({ ...numberOption('bgscale', 'Image scale', 1, { min: 0.05, max: 20, step: 0.1 }), get: (v) => bg(v).scale ?? 1, set: (v, x) => patch(v, { background: { ...bg(v), scale: Number(x) } }) });
      }
    }
    if (GROUP_KINDS.has(k)) out.push({ ...textOption('group', 'Group', '1', { hint: 'The group id of the things it acts on (give things the same id with their Group option).' }), get: (v) => norm(v).group ?? '' });
    // Any other zone can itself belong to a group, so a show / hide / toggle trigger can switch the zone on and off.
    else out.push({ ...textOption('group', 'In group', '', { hint: 'This zone belongs to this group; a show / hide / toggle trigger can switch it on and off. Leave blank for none.' }), get: (v) => norm(v).group ?? '', set: (v, x) => { const { group: _g, ...rest } = norm(v); return String(x) ? { ...rest, group: String(x) } : rest; } });
    if (k === 'move') {
      out.push(num('dx', 'Move right', 0, { min: -9999, max: 9999, step: 16, unit: 'units' }), num('dy', 'Move up', 256, { min: -9999, max: 9999, step: 16, unit: 'units' }));
      out.push(num('time', 'Seconds', 1, { min: 0, max: 600, step: 0.1, unit: 's' }), boolOption('back', 'Back on leaving', false, { hint: 'Applies to touch triggers. A trade moves the group once.' }));
    }
    if (MARKER_KINDS.has(k)) out.push(num('tx', 'Marker right', 512, { min: -9999, max: 9999, step: 16, unit: 'units', hint: 'The circle is where the player ends up.' }), num('ty', 'Marker up', 0, { min: -9999, max: 9999, step: 16, unit: 'units' }));
    if (k === 'zoom') out.push(num('size', 'Zoom', 1.5, { min: 0.1, max: 10, step: 0.1, hint: '1 = normal, 2 = see twice as far.' }));
    if (k === 'message') out.push(textOption('text', 'Text', 'Hello!'), num('seconds', 'Seconds on screen', 3, { min: 0.5, max: 600, step: 0.5, unit: 's' }));
    if (k === 'launch') out.push(num('vx', 'Launch right', 0, { min: -2000, max: 2000, step: 10, unit: 'u/s' }), num('vy', 'Launch up', 700, { min: -2000, max: 2000, step: 10, unit: 'u/s', hint: 'A normal jump is ~780. Negative sends the player down.' }));
    if (k === 'boost') out.push(
      num('speed', 'Run speed', 1, { min: 0, max: 5, step: 0.1, unit: 'x', hint: '1 = normal.' }),
      num('jump', 'Jump height', 1, { min: 0, max: 5, step: 0.1, unit: 'x' }),
      num('gravity', 'Gravity', 1, { min: 0, max: 5, step: 0.1, unit: 'x', hint: 'Below 1 = floaty, above 1 = heavy.' }),
      num('dash', 'Dash speed', 1, { min: 0, max: 5, step: 0.1, unit: 'x' }),
    );
    if (k === 'abilities') out.push(
      { ...boolOption('setJumps', 'Set air jumps', true), get: (v) => norm(v).setJumps ?? true, set: (v, x) => patch(v, { setJumps: !!x }) },
      num('airJumps', 'Air jumps', 2, { min: 0, max: 10, step: 1, hint: 'How many mid-air jumps the player gets.' }),
      { ...boolOption('setDashes', 'Set air dashes', true), get: (v) => norm(v).setDashes ?? true, set: (v, x) => patch(v, { setDashes: !!x }) },
      num('airDashes', 'Air dashes', 1, { min: 0, max: 10, step: 1 }),
      { ...boolOption('giveDash', 'Unlock dash', false), get: (v) => norm(v).giveDash ?? false, set: (v, x) => patch(v, { giveDash: !!x }) },
      { ...boolOption('giveDoubleJump', 'Unlock double jump', false), get: (v) => norm(v).giveDoubleJump ?? false, set: (v, x) => patch(v, { giveDoubleJump: !!x }) },
      { ...boolOption('giveWallJump', 'Unlock wall jump', false), get: (v) => norm(v).giveWallJump ?? false, set: (v, x) => patch(v, { giveWallJump: !!x }) },
    );
    if (k === 'slowmo') out.push(num('timeScale', 'Time scale', 0.5, { min: 0.05, max: 10, step: 0.05, unit: 'x', hint: 'Below 1 = slow-mo, above 1 = fast-forward.' }));
    if (k === 'music') out.push({ ...selectOption('music', 'Music', 'game:Area1Track1', musicChoices(t.music)), get: (v) => norm(v).music ?? '', set: (v, x) => patch(v, { music: String(x) }) }, IMPORT_MUSIC);
    if (k === 'sfx') out.push(textOption('sound', 'Sound name', '', { hint: 'The name of a game sound clip (e.g. a jump or coin sound).' }), num('volume', 'Volume', 1, { min: 0, max: 1, step: 0.05 }));
    if (k === 'wind') out.push(num('wx', 'Push right', 0, { min: -2000, max: 2000, step: 20, unit: 'u/s' }), num('wy', 'Push up', 0, { min: -2000, max: 2000, step: 20, unit: 'u/s', hint: 'A steady push while the player is inside.' }));
    if (k !== 'zoom' && k !== 'kill' && k !== 'boost' && k !== 'slowmo' && k !== 'wind') out.push(boolOption('once', 'Only the first time', false));
    if (TRADE_TRIGGERS.has(k)) out.push(textOption('tradeSignal', 'Trade signal', '', { hint: 'Leave empty for a normal touch trigger. Enter a signal name to activate it only from a matching trade.' }));
    out.push(num('w', 'Width', 256, { min: 16, max: 9999, step: 16, unit: 'units' }), num('h', 'Height', 256, { min: 16, max: 9999, step: 16, unit: 'units' }));
    const sections: Record<string, string> = { kind: 'Trigger', invisible: 'Trigger', once: 'Trigger', tradeSignal: 'Trigger', w: 'Trigger box', h: 'Trigger box', group: GROUP_KINDS.has(k) ? 'Effect' : 'Group' };
    return out.map(def => ({ ...def, section: sections[def.key] || 'Effect' }));
  },
  draw(env: DrawEnv, _map, _x, _y, value, sx, sy, size) {
    const t = norm(value), d = TRIGGER_KINDS[kindOf(t)], ctx = env.ctx, k = size / CELL;
    const cx = sx + size / 2, cy = sy + size / 2, w = t.w * k, h = t.h * k;
    ctx.save();
    ctx.strokeStyle = d.color;
    ctx.fillStyle = d.color + '22';
    ctx.fillRect(cx - w / 2, cy - h / 2, w, h);
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.5;
    ctx.strokeRect(cx - w / 2, cy - h / 2, w, h);
    if (MARKER_KINDS.has(kindOf(t))) {
      const mx = cx + (t.tx || 0) * k, my = cy - (t.ty || 0) * k;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(mx, my); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(mx, my, Math.max(4, 24 * k), 0, Math.PI * 2); ctx.stroke();
    }
    ctx.setLineDash([]);
    if (size >= 6) {
      // the badge: the kind's glyph and, when there is room, its label
      const label = size >= 14 ? triggerLabel(t) : '';
      const fs = Math.max(9, Math.min(15, size * 0.6));
      ctx.font = '700 ' + fs + 'px system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      const text = label ? (label.startsWith(d.glyph) ? label : d.glyph + '  ' + label) : d.glyph;
      const bw = Math.min(w - 4, ctx.measureText(text).width + 12), bh = fs + 8;
      const bx = cx - w / 2 + 3, by = cy - h / 2 + 3;
      ctx.fillStyle = 'rgba(12,16,12,0.82)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = d.color;
      ctx.strokeRect(bx, by, bw, bh);
      ctx.fillStyle = d.color;
      ctx.save();
      ctx.beginPath(); ctx.rect(bx, by, bw, bh); ctx.clip();
      ctx.fillText(text, bx + 6, by + bh / 2 + 0.5);
      ctx.restore();
      ctx.textBaseline = 'alphabetic';
    }
    ctx.restore();
  },
  toJson(map, sink: JsonSink) {
    for (const { data } of eachLayer(map, TRIGGERS)) {
      for (const [key, value] of [...data].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        const c = parseKey(key);
        sink.objects.push({ ...triggerJson(norm(value), c.x * CELL + CELL / 2, c.y * CELL + CELL / 2), amp: true });
      }
    }
  },
  fromJson(json: Json, map: AmpMap) {
    const pairs = ampLayer(json, TRIGGERS);
    if (pairs) for (const [k, v] of pairs) if (v && typeof v === 'object') map.layer(TRIGGERS).set(k, v);
  },
};
