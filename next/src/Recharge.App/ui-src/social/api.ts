/** Talking to the social server. Every request goes through the app, which adds the hub session token. */
import { call } from '../bridge.js';

export class SocialError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface Reply { status: number; body: string }

function messageOf(status: number, body: string): string {
  try {
    const json = JSON.parse(body) as { error?: unknown; retry_after?: unknown };
    if (typeof json.error === 'string' && json.error) {
      if (status === 429 && typeof json.retry_after === 'number') return json.error + ' (try again in ' + json.retry_after + ' s)';
      return json.error;
    }
  } catch {
    /* not JSON */
  }
  if (status === 401) return 'You are not logged in.';
  if (status === 404) return 'That was not found.';
  return 'The social server answered ' + status + '.';
}

/** A JSON request. Throws SocialError with the server's own message for any non-2xx answer. */
export async function socialJson<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const reply = await call<Reply>('social.request', body === undefined ? { method, path } : { method, path, body });
  if (reply.status < 200 || reply.status >= 300) throw new SocialError(reply.status, messageOf(reply.status, reply.body));
  if (!reply.body) return {} as T;
  try {
    return JSON.parse(reply.body) as T;
  } catch {
    throw new SocialError(reply.status, 'The social server sent something unreadable.');
  }
}

export function userPath(name: string): string {
  return encodeURIComponent(name);
}

let socialBase = '';
/** A full, WebView-loadable URL for a public social media path (attachments, group avatars, custom emoji). */
export function socialMediaSrc(pathOrUrl: string): string {
  if (!pathOrUrl) return '';
  if (/^(https?:|blob:|data:)/.test(pathOrUrl)) return pathOrUrl;
  return socialBase + (pathOrUrl.startsWith('/') ? pathOrUrl : '/' + pathOrUrl);
}
export async function loadSocialBase(): Promise<void> {
  try { const r = await call<{ base?: string }>('social.base'); if (r && typeof r.base === 'string' && r.base) socialBase = r.base.replace(/\/+$/, ''); } catch { /* keep relative */ }
}


/** Toggle an emoji reaction on one message. The pushed `reaction` event carries the authoritative map. */
export function react(convKey: string, messageId: number, emoji: string): Promise<void> {
  return socialJson('POST', '/api/conversations/' + userPath(convKey) + '/messages/' + messageId + '/react', { emoji }).then(() => undefined);
}

/** Edit your own message text. The pushed `edit` event carries the authoritative text/time. */
export function editMessage(convKey: string, messageId: number, text: string): Promise<void> {
  return socialJson('PATCH', '/api/conversations/' + userPath(convKey) + '/messages/' + messageId, { text }).then(() => undefined);
}

/** Delete your own message (kept as a tombstone). The pushed `delete` event carries the authoritative time. */
export function deleteMessage(convKey: string, messageId: number): Promise<void> {
  return socialJson('DELETE', '/api/conversations/' + userPath(convKey) + '/messages/' + messageId).then(() => undefined);
}

/** Change a group's name, colour and/or avatar (any member may). Avatar is a media filename from uploadChatMedia. */
export function setGroupProfile(convId: string, patch: { name?: string; color?: string; avatar?: string }): Promise<void> {
  return socialJson('PATCH', '/api/conversations/' + userPath(convId) + '/profile', patch).then(() => undefined);
}

/** Base64 for the JSON upload frames, chunked to keep the argument list small. */
async function base64Of(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** Upload one attachment as base64-in-JSON; returns the stored media name for the send frame. */
export async function uploadChatMedia(convKey: string, file: File): Promise<string> {
  const reply = await socialJson<{ name: string; url: string }>('POST', '/api/conversations/' + userPath(convKey) + '/media', {
    name: file.name, mime: file.type, data: await base64Of(file),
  });
  return reply.name;
}

/** The global shared custom emoji catalog. */
export interface CustomEmoji { shortcode: string; url: string }

export function listEmojis(): Promise<CustomEmoji[]> {
  return socialJson<CustomEmoji[]>('GET', '/api/emojis');
}

/** The caller's personal arsenal: the emoji their picker offers (their own uploads). */
export function myArsenal(): Promise<CustomEmoji[]> {
  return socialJson<CustomEmoji[]>('GET', '/api/emojis/mine');
}

/** Add a custom emoji to the shared set (PNG/GIF/WebP, 256 KB max). */
export async function uploadEmoji(shortcode: string, file: File): Promise<void> {
  await socialJson('POST', '/api/emojis', { shortcode, mime: file.type, data: await base64Of(file) });
}

/** Remove an emoji you uploaded (or any emoji, if you are an admin). */
export function deleteEmoji(shortcode: string): Promise<void> {
  return socialJson('DELETE', '/api/emojis/' + encodeURIComponent(shortcode)).then(() => undefined);
}
