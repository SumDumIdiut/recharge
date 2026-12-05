/** The once-per-update "What's new" popup, shown after the first UI render. */
import { call, type AppInfo } from './bridge.js';
import { append, h } from './dom.js';
import { modal } from './components/modal.js';
import type { UpdateStatus } from './settings/api.js';
import {
  bulletText,
  hintText,
  isBulletLine,
  isHintLine,
  noteLines,
  readSeenBuild,
  shouldShowChangelog,
  writeSeenBuild,
} from './lib/changelog.js';

interface ReleaseNotes {
  version?: string;
  notes?: string;
}

let started = false;

/** True when the earlier version-keyed changelog had already recorded a value — i.e. this build-keyed
 *  boot follows an update from a build that ran the feature, not a fresh install. */
function hadOldVersionChangelog(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('recharge:changelogSeenVersion') !== null;
  } catch {
    return false;
  }
}

/** Text nodes only: bullets become list items, other lines keep their own paragraphs and line breaks. */
function notesBody(notes: string): HTMLElement {
  const body = h('div', { className: 'changelog-notes' });
  let list: HTMLElement | null = null;
  let paragraph: HTMLElement | null = null;
  const hints: string[] = [];
  for (const line of noteLines(notes)) {
    if (!line.trim()) {
      list = null;
      paragraph = null;
      continue;
    }
    const text = isBulletLine(line) ? bulletText(line) : line.trim();
    if (isHintLine(text)) {
      // Held back and shown last, set apart (see below) — wherever it sat in the notes.
      hints.push(hintText(text));
      list = null;
      paragraph = null;
      continue;
    }
    if (isBulletLine(line)) {
      paragraph = null;
      if (!list) {
        list = h('ul', { className: 'changelog-list' });
        body.appendChild(list);
      }
      list.appendChild(h('li', { text }));
    } else {
      list = null;
      if (!paragraph) {
        paragraph = h('p', { className: 'changelog-text' });
        body.appendChild(paragraph);
      } else {
        append(paragraph, ['\n']);
      }
      append(paragraph, [line]);
    }
  }
  // The hidden-hunt hint always sits at the very bottom, in dim italics.
  for (const hint of hints) {
    body.appendChild(h('p', { className: 'changelog-hint', text: hint }));
  }
  return body;
}

/**
 * The tracker is the installed build number: beta builds bump the manifest build while the version string stays put.
 * First-ever boot just records the build. A boot with a different previous build fetches that build's release notes and shows them once.
 * No bridge (plain browser), no build or no published notes: stay quiet and try again on a later boot.
 */
export async function initChangelog(): Promise<void> {
  if (started) return;
  started = true;

  let build = 0;
  try {
    build = (await call<UpdateStatus>('updates.status')).build;
  } catch {
    return;
  }
  if (!Number.isInteger(build) || build <= 0) return;

  const seen = readSeenBuild();
  // First build-keyed boot (seen === null): if the older version-keyed changelog
  // had already run, the user updated INTO this build — show it once rather than
  // recording silently. A truly fresh install has neither key, so it stays quiet.
  const updated = seen !== null ? shouldShowChangelog(seen, build) : hadOldVersionChangelog();
  if (!updated) {
    if (seen === null) writeSeenBuild(build);
    return;
  }

  let notes = '';
  try {
    notes = ((await call<ReleaseNotes>('updates.releaseNotes')).notes || '').trim();
  } catch {
    return;
  }
  if (!notes) return;

  // Mark it seen before opening: closing, Esc, backdrop click or a reload must never reshow this update.
  writeSeenBuild(build);

  // The display version is constant across beta builds, so the build number is what actually
  // identifies this update — show both (e.g. "What's new in v0.1.2 (build 90)").
  let version = '';
  try {
    version = ((await call<AppInfo>('app.info')).version || '').trim();
  } catch {
    /* The popup still works without a display version. */
  }
  const label = version ? 'v' + version + ' (build ' + build + ')' : 'build ' + build;
  modal({
    title: "What's new in " + label,
    body: notesBody(notes),
    actions: [{ label: 'Close', kind: 'primary' }],
  });
}
