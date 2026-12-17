import { call } from '../bridge.js';
import { imageBlobUrl } from '../lib/hub.js';

/**
 * A themepack's look as the hub serves it (GET /api/themes, merged from each pack's themepack.json): the base theme
 * name it maps to, the CSS token overrides, the named effects and its background/logo assets. The app builds the theme
 * CSS from these at runtime, so a pack can define its own colours and backdrop without an app update. The bundled
 * theme (settings/theme.ts) stays as the instant first paint and the offline fallback; a pack refines it over the top.
 */
export interface ThemePack {
  id: string;
  event: string | null;
  theme: string | null;
  tokens: Record<string, string> | null;
  effects: string[];
  background: string | null;
  logo: string | null;
}

const STYLE_ID = 'theme-pack-style';
const CACHE_PREFIX = 'recharge.themepack.'; // + theme name -> JSON of its tokens, for an instant offline repaint

/** A theme name safe to drop into a selector (the pack's, so already trusted, but never trust a string blindly). */
function safeTheme(theme: string | null | undefined): string | null {
  return typeof theme === 'string' && /^[a-z][a-z0-9-]*$/.test(theme) ? theme : null;
}

/** Strips anything that could break out of a declaration or the <style> element (values are colours, so this is lossless). */
function safeValue(value: unknown): string {
  return String(value).replace(/[;{}<>]/g, '').trim();
}

/** The token overrides as the same `:root[data-theme="…"]` block the bundled theme ships, but from the pack's values. */
function tokenCss(theme: string, tokens: Record<string, string>): string {
  const body = Object.entries(tokens)
    .filter(([k]) => /^--[a-z0-9-]+$/i.test(k)) // only well-formed custom properties
    .map(([k, v]) => `  ${k}: ${safeValue(v)};`)
    .join('\n');
  return `:root[data-theme="${theme}"] {\n${body}\n}`;
}

/** The pack's own <style> node, kept last in <head> so it wins over the bundled theme (same selector, later rule). */
function packStyleNode(): HTMLStyleElement {
  let node = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!node) {
    node = document.createElement('style');
    node.id = STYLE_ID;
  }
  document.head.appendChild(node); // (re)append: moves it after the bundled theme style
  return node;
}

/** Drops the pack look, back to the bundled theme (used for Classic and when no pack matches). */
export function clearPackLook(): void {
  document.getElementById(STYLE_ID)?.remove();
}

/** Paints the cached tokens for a theme at once (before the hub answers), so a pack's colours survive offline. */
export function applyCachedTokens(theme: string): void {
  const t = safeTheme(theme);
  if (!t) return;
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + t);
    if (raw) packStyleNode().textContent = tokenCss(t, JSON.parse(raw) as Record<string, string>);
  } catch { /* no cache, or bad JSON: the bundled theme shows */ }
}

/** The pack's bg/logo as a blob URL through the bridge (a direct https:// URL can't load under the recharge:// origin). */
function assetUrl(packId: string, file: string | null): Promise<string | null> {
  return file ? imageBlobUrl('themes', packId, file).catch(() => null) : Promise.resolve(null);
}

/**
 * Builds and applies the full pack look: the token overrides plus, when the pack ships them, its own background
 * picture and logo (as blob URLs, marked !important to beat the bundled theme's). Caches the tokens for next boot.
 * A null pack (or one with no tokens) clears back to the bundled theme.
 */
export async function applyPackLook(pack: ThemePack | null): Promise<void> {
  const theme = safeTheme(pack?.theme);
  if (!pack || !theme || !pack.tokens) { clearPackLook(); return; }
  try { localStorage.setItem(CACHE_PREFIX + theme, JSON.stringify(pack.tokens)); } catch { /* storage full: not cached */ }
  let css = tokenCss(theme, pack.tokens);
  const [bg, logo] = await Promise.all([assetUrl(pack.id, pack.background), assetUrl(pack.id, pack.logo)]);
  if (bg) css += `\n:root[data-theme="${theme}"] body::before { background-image: url("${bg}") !important; }`;
  if (logo) css += `\n:root[data-theme="${theme}"] .brand img, :root[data-theme="${theme}"] .hero-logo { content: url("${logo}") !important; }`;
  packStyleNode().textContent = css;
}

let packsPromise: Promise<ThemePack[]> | null = null;

async function fetchPacks(): Promise<ThemePack[]> {
  const reply = await call<{ status: number; body: string }>('hub.get', { path: '/api/themes' });
  if (reply.status !== 200) throw new Error('the hub answered ' + reply.status);
  const rows = JSON.parse(reply.body) as unknown;
  return (Array.isArray(rows) ? rows : []).map((r): ThemePack => {
    const o = r as Record<string, unknown>;
    return {
      id: String(o.id),
      event: typeof o.event === 'string' ? o.event : null,
      theme: typeof o.theme === 'string' ? o.theme : null,
      tokens: o.tokens && typeof o.tokens === 'object' ? (o.tokens as Record<string, string>) : null,
      effects: Array.isArray(o.effects) ? (o.effects as string[]) : [],
      background: typeof o.background === 'string' ? o.background : null,
      logo: typeof o.logo === 'string' ? o.logo : null,
    };
  });
}

/** The hub's themepacks, fetched once per session (the look data, cached; `force` re-reads). */
export function loadPacks(force = false): Promise<ThemePack[]> {
  if (force || !packsPromise) {
    packsPromise = fetchPacks().catch((error) => { packsPromise = null; throw error; });
  }
  return packsPromise;
}
