import type { Settings } from './api.js';
import { call } from '../bridge.js';
import { applyBackgroundSettings, backgroundLayer } from '../backgrounds/index.js';
import { loadInstalled, loadKind } from '../lib/hub.js';
import { applyCachedTokens, applyPackLook, clearPackLook, loadPacks } from '../themes/pack.js';

/**
 * The look of the app. Classic is the default token set in tokens.css; Halloween overrides the tokens only (flat colours, no blur,
 * no glow). The background picture sits on one fixed, composited layer (body::before) that is only moved while scrolling, the
 * WebKitGTK rule: never a fixed background-attachment and never a blur.
 */
const CSS = `
body::before {
  content: ''; position: fixed; inset: 0; z-index: -1; pointer-events: none;
  background-image: var(--bg-image, none); background-size: cover; background-position: center; background-repeat: no-repeat;
  transform: translateZ(0); will-change: transform;
}
:root[data-theme="halloween"] {
  --bg: #1a0028; --panel: #26103a;
  --line: rgba(255, 238, 214, 0.18); --line-hi: rgba(255, 238, 214, 0.45);
  --text: #fff1de; --text-dim: rgba(255, 241, 222, 0.68);
  --green: #ff8a1f; --green-dim: rgba(255, 138, 31, 0.65);
  --magenta: #c98cff; --magenta-dim: rgba(201, 140, 255, 0.75);
  --surface-0: #1a0028; --surface-1: rgba(30, 10, 46, 0.86); --surface-2: #31194a; --surface-nav: rgba(32, 10, 51, 0.9);
}
:root[data-theme="halloween"] body::before { background-image: url("settings/bg-halloween.png"); }
/* The event look wins over your own background (it stays saved, and comes back with Classic), and the logo turns Halloween. */
:root[data-theme="halloween"] #bg-layer { display: none; }
:root[data-theme="halloween"][data-bg="on"] body::before { display: block !important; }
:root[data-theme="halloween"] .brand img, :root[data-theme="halloween"] .hero-logo { content: url("assets/logo-halloween.png"); }
/* Christmas: festive red/gold tokens on evergreen surfaces, warm-gold trim, frosted panels and a layered
   falling-snow curtain over the Christmas scene (WebKit-safe: no blur, no fixed background-attachment).
   The logo turns Christmas and the Christmas picture is the background; the wordmark stays "Recharge". */
:root[data-theme="christmas"] {
  --bg: #0a1f13; --panel: #113024;
  --line: rgba(255, 216, 150, 0.20); --line-hi: rgba(255, 216, 150, 0.46);
  --text: #f4fff3; --text-dim: rgba(244, 255, 243, 0.68);
  --green: #ff4d4d; --green-dim: rgba(255, 77, 77, 0.62);
  --magenta: #ffd24d; --magenta-dim: rgba(255, 210, 77, 0.78);
  --surface-0: #0a1f13; --surface-1: rgba(14, 38, 26, 0.86); --surface-2: #163a28; --surface-nav: rgba(9, 29, 19, 0.9);
}
:root[data-theme="christmas"] #bg-layer { display: none; }
:root[data-theme="christmas"] body::before { background-image: url("settings/bg-christmas.png"); }
:root[data-theme="christmas"][data-bg="on"] body::before { display: block !important; }
:root[data-theme="christmas"] .brand img, :root[data-theme="christmas"] .hero-logo { content: url("assets/logo-christmas.png"); }
:root[data-theme="christmas"] body::after {
  content: ''; position: fixed; inset: 0; z-index: -1; pointer-events: none;
  background-image:
    radial-gradient(2.2px 2.2px at 20px 30px, rgba(255,255,255,.95), transparent),
    radial-gradient(2px 2px at 120px 90px, rgba(255,255,255,.8), transparent),
    radial-gradient(1.3px 1.3px at 70px 165px, rgba(255,255,255,.72), transparent),
    radial-gradient(2px 2px at 205px 55px, rgba(255,255,255,.85), transparent),
    radial-gradient(1.4px 1.4px at 262px 140px, rgba(255,255,255,.66), transparent),
    radial-gradient(1.2px 1.2px at 40px 225px, rgba(255,255,255,.6), transparent),
    radial-gradient(2.2px 2.2px at 150px 245px, rgba(255,255,255,.9), transparent),
    radial-gradient(1.3px 1.3px at 240px 205px, rgba(255,255,255,.7), transparent),
    radial-gradient(1.5px 1.5px at 100px 285px, rgba(255,255,255,.74), transparent),
    radial-gradient(1.2px 1.2px at 290px 295px, rgba(255,255,255,.6), transparent);
  background-size: 300px 300px; transform: translateZ(0); will-change: background-position;
  animation: xmas-snow 12s linear infinite;
}
@keyframes xmas-snow { to { background-position: 0 300px, 0 300px, 0 300px, 0 300px, 0 300px, 0 300px, 0 300px, 0 300px, 0 300px, 0 300px; } }
@media (prefers-reduced-motion: reduce) { :root[data-theme="christmas"] body::after { animation: none; } }
/* Frosted panels/cards (a cool sheen on the top edge) and a warm, glowing Play button, so the chrome itself feels festive. */
:root[data-theme="christmas"] .panel { box-shadow: var(--shadow-1), inset 0 1px 0 rgba(255,255,255,0.09); }
:root[data-theme="christmas"] .item-card { box-shadow: inset 0 1px 0 rgba(255,255,255,0.06); }
:root[data-theme="christmas"] .btn-primary { box-shadow: 0 0 0 1px rgba(255,210,77,0.42), 0 3px 12px -3px rgba(255,77,77,0.55); }
:root[data-theme="christmas"] .btn-primary:hover:not(:disabled) { box-shadow: 0 0 0 1px rgba(255,210,77,0.62), 0 4px 16px -3px rgba(255,77,77,0.72); }
/* The wordmark always reads "Recharge" — no seasonal rename. */
.settings-row-wrap { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; justify-content: flex-end; }
.settings-input { background: var(--panel); color: var(--text); border: 1px solid var(--line-hi); border-radius: var(--radius-sm); padding: 6px 10px; font: inherit; min-width: 320px; }
.settings-input:focus { outline: none; border-color: var(--green); }
.settings-error { color: var(--danger); }
.settings-ok { color: var(--green); }
.settings-links { display: flex; gap: 12px; flex-wrap: wrap; padding: 12px 0; border-top: 1px solid var(--line); }
.theme-choice { display: flex; gap: 10px; }
.theme-choice .btn[aria-pressed="true"] { border-color: var(--green); color: var(--green); }
`;

let styleNode: HTMLStyleElement | null = null;

function ensureStyle(): void {
  if (styleNode && styleNode.isConnected) return;
  styleNode = document.createElement('style');
  styleNode.id = 'settings-theme-style';
  styleNode.textContent = CSS;
  document.head.appendChild(styleNode);
}

export type ThemeChoice = 'auto' | 'classic' | 'halloween' | 'christmas';
type AppliedTheme = 'classic' | 'halloween' | 'christmas';
interface EventFlags { halloween: boolean; christmas: boolean }

/**
 * The hub says which events run (GET /api/event, public); "auto" (the default) shows the running event's look. Classic
 * or Halloween picked by hand always win. Christmas is event-gated: it only shows while the Christmas event runs - on
 * "auto" for everyone, or when a user has picked "Christmas" by hand (that pick does nothing once the event ends).
 */
export function effectiveTheme(flags: EventFlags, choice: string): AppliedTheme {
  // An explicit pick (its themepack is installed and turned on in the Themes tab) always wins, event or not.
  if (choice === 'classic' || choice === 'halloween' || choice === 'christmas') return choice;
  // "auto" follows the running event.
  if (flags.christmas) return 'christmas';
  if (flags.halloween) return 'halloween';
  return 'classic';
}

const HALLOWEEN_KEY = 'recharge.event.halloween2026';
const CHRISTMAS_KEY = 'recharge.event.christmas2026';
const EVENT_POLL_MS = 10 * 60 * 1000;
let choice: string = 'auto';
let flags: EventFlags = { halloween: readFlag(HALLOWEEN_KEY), christmas: readFlag(CHRISTMAS_KEY) };
let watching = 0;
const listeners = new Set<() => void>();

function readFlag(key: string): boolean {
  try { return localStorage.getItem(key) === '1'; } catch { return false; }
}

/** Whether the hub's Halloween event is on (the last known answer). */
export function isEventOn(): boolean { return flags.halloween; }
/** Whether the hub's Christmas event is on (the last known answer). */
export function isChristmasOn(): boolean { return flags.christmas; }

/** Runs when an event flag or the shown theme changes (the settings page repaints its note). */
export function onThemeChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Reads the event flags from the hub now, then every 10 minutes. A hub that can't be reached keeps the last answer. */
export function startEventWatch(): void {
  if (watching) return;
  const poll = async (): Promise<void> => {
    try {
      const reply = await call<{ status: number; body: string }>('hub.get', { path: '/api/event' });
      if (reply.status !== 200) return;
      const body = JSON.parse(reply.body) as { halloween2026?: unknown; christmas2026?: unknown };
      const next: EventFlags = { halloween: body.halloween2026 === true, christmas: body.christmas2026 === true };
      try { localStorage.setItem(HALLOWEEN_KEY, next.halloween ? '1' : '0'); localStorage.setItem(CHRISTMAS_KEY, next.christmas ? '1' : '0'); } catch { /* flags just aren't remembered */ }
      if (next.halloween !== flags.halloween || next.christmas !== flags.christmas) { flags = next; applyTheme(choice); }
    } catch { /* offline: keep the last answer */ }
  };
  void poll();
  watching = window.setInterval(() => void poll(), EVENT_POLL_MS);
}

/** Shows the theme for a choice ('auto', 'classic', 'halloween' or 'christmas'). */
export function applyTheme(next: string): void {
  ensureStyle();
  choice = next;
  const theme = effectiveTheme(flags, choice);
  if (theme === 'classic') { document.documentElement.removeAttribute('data-theme'); clearPackLook(); }
  else {
    document.documentElement.setAttribute('data-theme', theme);
    // The bundled theme paints now; a hub themepack refines its colours/backdrop over the top (cached tokens first, so
    // a pack's own colours survive offline). Fire-and-forget: the look is never blocked on the hub.
    applyCachedTokens(theme);
    void refreshPackLook(theme);
  }
  // A hidden background video shouldn't keep decoding: the layer checks the theme in its playback rule.
  backgroundLayer()?.syncPlayback();
  for (const fn of listeners) { try { fn(); } catch { /* one bad listener */ } }
}

/** Finds the hub themepack for the shown theme and paints its look (tokens + backdrop + logo) over the bundled one. */
async function refreshPackLook(theme: AppliedTheme): Promise<void> {
  if (theme === 'classic') { clearPackLook(); return; }
  try {
    const packs = await loadPacks();
    const pack = packs.find((p) => p.theme === theme || themeForEvent(p.event) === theme) || null;
    await applyPackLook(pack);
  } catch { /* hub offline: the bundled theme and any cached tokens stay */ }
}

/** The theme shown right now (the saved choice resolved against the running events) — which Themes-tab toggle is on. */
export function currentTheme(): AppliedTheme {
  return effectiveTheme(flags, choice);
}

/** The app theme a hub themepack maps to, from its event key. (The pack's own tokens/assets take over this look over time.) */
export function themeForEvent(event: string | null | undefined): AppliedTheme | null {
  if (event === 'christmas2026') return 'christmas';
  if (event === 'halloween2026') return 'halloween';
  return null;
}

/** The event running now (if any), as its flag key. */
function runningEvent(): string | null {
  return flags.christmas ? 'christmas2026' : flags.halloween ? 'halloween2026' : null;
}

/**
 * Boot step: while an event runs, its themepack is the look (the event wins over a saved choice), and the pack is
 * auto-installed if it isn't already, so it shows as installed in the Themes tab and its files are local. The look
 * shows at once from the bundled theme; the install is a background top-up and a hub without themes yet is fine.
 */
export async function ensureEventPack(savedChoice = 'auto'): Promise<void> {
  const event = runningEvent();
  const theme = themeForEvent(event);
  if (!event || !theme) return;
  // On "auto" the event look wins on boot; an explicit pick from the Themes tab is kept (it was already applied).
  if (savedChoice === 'auto') applyTheme('auto');
  try {
    const [themes, installed] = await Promise.all([loadKind('themes'), loadInstalled()]);
    const pack = themes.find((t) => t.event === event);
    if (!pack) return;
    const have = (installed.themes || []).some((t) => t.hubId === pack.id);
    if (!have) await call('library.install', { kind: 'themes', id: pack.id });
  } catch { /* offline, or the hub has no themes yet: the bundled look still shows */ }
}

/** Applies the theme and the background (picture, video or playlist) from the saved settings. Returns a short note when the background couldn't be shown. */
export async function applyAll(settings: Settings): Promise<string | null> {
  applyTheme(settings.theme);
  try {
    return await applyBackgroundSettings(settings);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
