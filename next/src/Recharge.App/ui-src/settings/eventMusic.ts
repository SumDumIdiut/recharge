/**
 * Festive background music for the Christmas event: loops a seasonal track while the christmas theme is shown.
 * A small toggle (bottom-right, only during the event) mutes it and the choice is remembered. Browsers that block
 * autoplay with sound start it on the first user interaction instead.
 */
import { onThemeChange } from './theme.js';

const SRC = 'assets/rechargemas.mp3';
const MUTE_KEY = 'recharge.event.music.muted';
const VOLUME = 0.35;

let audio: HTMLAudioElement | null = null;
let toggle: HTMLButtonElement | null = null;
let styleNode: HTMLStyleElement | null = null;
let armed = false;   // a one-shot "first gesture" play listener is attached

function isChristmas(): boolean {
  return document.documentElement.getAttribute('data-theme') === 'christmas';
}

function isMuted(): boolean {
  try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; }
}

function setMuted(value: boolean): void {
  try { localStorage.setItem(MUTE_KEY, value ? '1' : '0'); } catch { /* the choice just isn't remembered */ }
}

function ensureStyle(): void {
  if (styleNode && styleNode.isConnected) return;
  styleNode = document.createElement('style');
  styleNode.id = 'event-music-style';
  styleNode.textContent = `
#event-music-toggle { position: fixed; right: 14px; bottom: 14px; z-index: 55; width: 40px; height: 40px; display: inline-flex; align-items: center; justify-content: center; font-size: 18px; line-height: 1; border: 1px solid var(--line-hi); border-radius: 50%; background: var(--panel); color: var(--text); cursor: pointer; box-shadow: var(--shadow-1, 0 4px 14px rgba(0,0,0,.35)); opacity: .85; }
#event-music-toggle:hover, #event-music-toggle:focus-visible { opacity: 1; border-color: var(--green); }
@media (max-width: 860px) { #event-music-toggle { right: 10px; bottom: 10px; } }
`;
  document.head.appendChild(styleNode);
}

function ensureAudio(): HTMLAudioElement {
  if (audio) return audio;
  audio = new Audio(SRC);
  audio.loop = true;
  audio.volume = VOLUME;
  audio.preload = 'auto';
  return audio;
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

function tryPlay(): void {
  const a = ensureAudio();
  const p = a.play() as Promise<void> | undefined;
  if (p && typeof p.catch === 'function') p.catch(() => armFirstGesture());   // autoplay blocked: wait for a click/keypress
}

function stop(): void {
  if (audio) { try { audio.pause(); } catch { /* already gone */ } }
}

function renderToggle(): void {
  if (!toggle) return;
  const m = isMuted();
  toggle.textContent = m ? '🔇' : '🎵';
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
  renderToggle();
}

function hideToggle(): void {
  toggle?.remove();
  toggle = null;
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
