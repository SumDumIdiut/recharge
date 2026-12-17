import { getSettings, saveSettings } from '../settings/api.js';
import { applyConfig } from './index.js';
import { configFromSettings, configToPatch, refKey, type BgRef } from './model.js';

/** Serialises apply requests so a quick second click cannot be overwritten by an older read/apply/save finishing later. */
let queue: Promise<unknown> = Promise.resolve();

/** Reads the latest settings, updates the enabled set, then applies and saves. Queued so quick clicks don't race. */
function mutate(update: (enabled: BgRef[]) => BgRef[]): Promise<string | null> {
  const job = queue.then(async () => {
    const config = configFromSettings(await getSettings());
    config.enabled = update(config.enabled);
    const note = await applyConfig(config);
    await saveSettings(configToPatch(config));
    return note;
  });
  queue = job.catch(() => undefined);
  return job;
}

/** Turns a background or playlist on: it joins the set shown behind the app (several on at once rotate together). */
export function enableBackground(kind: 'backgrounds' | 'playlists', folder: string): Promise<string | null> {
  const want = refKey({ kind, folder });
  return mutate((enabled) => (enabled.some((r) => refKey(r) === want) ? enabled : [...enabled, { kind, folder }]));
}

/** Turns a background or playlist off. Everything else stays on; the set may be left empty. */
export function disableBackground(kind: 'backgrounds' | 'playlists', folder: string): Promise<string | null> {
  const drop = refKey({ kind, folder });
  return mutate((enabled) => enabled.filter((r) => refKey(r) !== drop));
}

/** Turns a background or playlist on or off. */
export function setBackgroundEnabled(kind: 'backgrounds' | 'playlists', folder: string, on: boolean): Promise<string | null> {
  return on ? enableBackground(kind, folder) : disableBackground(kind, folder);
}

/** Turns everything off (no picture or playlist shown). */
export function clearBackground(): Promise<string | null> {
  return mutate(() => []);
}

/** Legacy helper: enables an installed background or playlist (kept for callers that only "use" one). */
export function useAsBackground(kind: 'backgrounds' | 'playlists', folder: string): Promise<string | null> {
  return enableBackground(kind, folder);
}
