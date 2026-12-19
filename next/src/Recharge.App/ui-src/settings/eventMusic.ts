/**
 * Festive background music for the Christmas event: loops a seasonal track while the christmas theme is shown.
 * A small toggle (bottom-right, only during the event) mutes it and the choice is remembered. Browsers that block
 * autoplay with sound start it on the first user interaction instead.
 */
import { onThemeChange } from './theme.js';

const SRC = 'assets/rechargemas.mp3';
const MUTE_KEY = 'recharge.event.music.muted';
const VOLUME_KEY = 'recharge.event.music.volume';
const DEFAULT_VOLUME = 0.35;

let audio: HTMLAudioElement | null = null;
let toggle: HTMLButtonElement | null = null;
let styleNode: HTMLStyleElement | null = null;
let armed = false;   // a one-shot "first gesture" play listener is attached
let blobUrl: string | null = null;
let blobLoading: Promise<void> | null = null;

/**
 * Whether the host can actually play audio. The native shell sets window.__rechargeAudioSink to false
 * when WebKit's GStreamer audio sink (autoaudiosink, from gst-plugins-good) is missing - loading an
 * <audio> element then aborts the whole web process. Only an explicit false disables audio, so a plain
 * browser or dev build (where the flag is undefined) keeps working.
 */
function audioSupported(): boolean {
  return (window as unknown as { __rechargeAudioSink?: boolean }).__rechargeAudioSink !== false;
}

function isChristmas(): boolean {
  return audioSupported() && document.documentElement.getAttribute('data-theme') === 'christmas';
}

function isMuted(): boolean {
  // Muted by default: the Christmas track never autoplays. The corner toggle (which writes '0') turns it on.
  try { return localStorage.getItem(MUTE_KEY) !== '0'; } catch { return true; }
}

function setMuted(value: boolean): void {
  try { localStorage.setItem(MUTE_KEY, value ? '1' : '0'); } catch { /* the choice just isn't remembered */ }
}

/** The saved playback volume (0..1), clamped. Defaults to a gentle background level. */
function getVolume(): number {
  try {
    const raw = localStorage.getItem(VOLUME_KEY);
    if (raw === null) return DEFAULT_VOLUME;
    const v = Number(raw);
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : DEFAULT_VOLUME;
  } catch { return DEFAULT_VOLUME; }
}

function setVolume(value: number): void {
  try { localStorage.setItem(VOLUME_KEY, String(value)); } catch { /* the choice just isn't remembered */ }
}

/** Two beamed notes with sound waves (playing), or the same notes struck through and dimmed (muted). */
function musicIcon(muted: boolean): string {
  const waves = muted
    ? ''
    : '<path class="em-waves" d="M18.5 6.2c1.2 1 1.9 2.4 1.9 3.9s-.7 2.9-1.9 3.9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>';
  const slash = muted
    ? '<line x1="4" y1="3.4" x2="20" y2="19.6" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>'
    : '';
  return `<svg class="em-icon" viewBox="0 0 24 24" width="21" height="21" aria-hidden="true">
    <path d="M9 16.5V6.2l7-1.6v8.6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="6.6" cy="16.6" r="2.4" fill="currentColor"/>
    <circle cx="13.6" cy="13.9" r="2.4" fill="currentColor"/>
    ${waves}${slash}
  </svg>`;
}

function ensureStyle(): void {
  if (styleNode && styleNode.isConnected) return;
  styleNode = document.createElement('style');
  styleNode.id = 'event-music-style';
  styleNode.textContent = `
#event-music-toggle { position: fixed; right: 16px; bottom: 16px; z-index: 56; width: 42px; height: 42px; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 1px solid var(--line-hi); border-radius: 50%; background: var(--panel); color: var(--green); cursor: pointer; box-shadow: var(--shadow-1, 0 4px 14px rgba(0,0,0,.35)); transition: transform .12s ease, border-color .12s ease, box-shadow .12s ease, color .12s ease; }
#event-music-toggle .em-icon { display: block; }
#event-music-toggle:hover, #event-music-toggle:focus-visible { outline: none; border-color: var(--green); transform: translateY(-1px); box-shadow: 0 0 0 1px color-mix(in srgb, var(--green) 45%, transparent), 0 6px 18px rgba(0,0,0,.4); }
/* Playing: a soft festive glow and the waves gently pulse. */
#event-music-toggle.is-on { box-shadow: 0 0 0 1px color-mix(in srgb, var(--green) 35%, transparent), 0 4px 16px -2px color-mix(in srgb, var(--green) 55%, transparent); }
#event-music-toggle.is-on .em-waves { transform-origin: 16px 10px; animation: em-wave 1.8s ease-in-out infinite; }
@keyframes em-wave { 0%,100% { opacity: .55; } 50% { opacity: 1; } }
/* Muted: calm, dimmed, no accent. */
#event-music-toggle.is-muted { color: var(--text-dim); border-color: var(--line); }
@media (prefers-reduced-motion: reduce) { #event-music-toggle .em-waves { animation: none; } }
/* On the home page the "Support Me!" pill shares the corner with the music button: it sits just to its LEFT,
   both snapped to the bottom (the music button is 42px wide + its 16px margin, so shift the pill clear of it). */
body.has-event-music .home-support { right: 74px; }
@media (max-width: 860px) { #event-music-toggle { right: 10px; bottom: 10px; } body.has-event-music .home-support { right: 60px; bottom: 10px; } }
`;
  document.head.appendChild(styleNode);
}

function ensureAudio(): HTMLAudioElement {
  if (audio) return audio;
  audio = new Audio();
  audio.loop = true;
  audio.volume = getVolume();
  audio.preload = 'auto';
  return audio;
}

/**
 * WebKit/GStreamer can't decode audio served from the custom recharge:// scheme (same limitation that
 * breaks forum videos), so fetch the bundled track once and hand the element a blob: URL it can play.
 */
async function ensureSrc(a: HTMLAudioElement): Promise<void> {
  if (!blobUrl && !blobLoading) {
    blobLoading = (async () => {
      const res = await fetch(SRC);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      blobUrl = URL.createObjectURL(await res.blob());
    })().catch((e) => { console.error('event music load failed', e); blobLoading = null; });
  }
  await blobLoading;
  if (blobUrl && a.src !== blobUrl) a.src = blobUrl;
}

function armFirstGesture(): void {
  if (armed) return;
  armed = true;
  const go = (): void => {
    armed = false;
    document.removeEventListener('pointerdown', go, true);
    document.removeEventListener('keydown', go, true);
    if (isChristmas() && !isMuted()) tryPlay();
  };
  document.addEventListener('pointerdown', go, true);
  document.addEventListener('keydown', go, true);
}

async function tryPlay(): Promise<void> {
  const a = ensureAudio();
  try {
    await ensureSrc(a);
    const p = a.play() as Promise<void> | undefined;
    if (p && typeof p.then === 'function') await p;
  } catch {
    armFirstGesture();   // autoplay blocked (or load not ready): wait for a click/keypress
  }
}

function stop(): void {
  if (audio) { try { audio.pause(); } catch { /* already gone */ } }
}

function renderToggle(): void {
  if (!toggle) return;
  const m = isMuted();
  toggle.innerHTML = musicIcon(m);
  toggle.classList.toggle('is-muted', m);
  toggle.classList.toggle('is-on', !m);
  toggle.title = m ? 'Play Christmas music' : 'Mute Christmas music';
  toggle.setAttribute('aria-label', toggle.title);
  toggle.setAttribute('aria-pressed', m ? 'false' : 'true');
}

function showToggle(): void {
  if (toggle) { renderToggle(); return; }
  ensureStyle();
  toggle = document.createElement('button');
  toggle.id = 'event-music-toggle';
  toggle.type = 'button';
  toggle.addEventListener('click', () => {
    const next = !isMuted();
    setMuted(next);
    if (next) stop(); else tryPlay();
    renderToggle();
  });
  document.body.appendChild(toggle);
  document.body.classList.add('has-event-music');
  renderToggle();
}

function hideToggle(): void {
  toggle?.remove();
  toggle = null;
  document.body.classList.remove('has-event-music');
}

/** Start/stop the music and the toggle to match the current theme. Safe to call repeatedly. */
function sync(): void {
  if (isChristmas()) {
    showToggle();
    if (isMuted()) stop(); else tryPlay();
  } else {
    hideToggle();
    stop();
  }
}

/** Wire the Christmas song to the theme. Call once at boot, after the theme is applied. */
export function initEventMusic(): void {
  onThemeChange(sync);
  sync();
}

// ---- Settings panel API ----
// A music control in Settings (Appearance) shares the same saved mute / volume as the corner toggle,
// so changing either keeps them in step and takes effect on the playing track right away.

/** Whether the host can play audio at all (false disables the Settings control). */
export function eventAudioSupported(): boolean {
  return audioSupported();
}

/** Current event-music volume as a 0..1 value, for the Settings slider. */
export function eventMusicVolume(): number {
  return getVolume();
}

/** Set the event-music volume (0..1); applies to the playing track immediately. */
export function setEventMusicVolume(value: number): void {
  const v = Math.min(1, Math.max(0, value));
  setVolume(v);
  if (audio) audio.volume = v;
}

/** Whether the event music is currently muted, for the Settings toggle. */
export function eventMusicMuted(): boolean {
  return isMuted();
}

/** Mute / unmute from Settings: starts or stops the track and keeps the corner toggle in step. */
export function setEventMusicMuted(muted: boolean): void {
  setMuted(muted);
  if (muted) stop(); else if (isChristmas()) tryPlay();
  renderToggle();
}
