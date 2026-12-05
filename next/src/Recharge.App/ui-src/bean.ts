/**
 * The bean: a long easter-egg hunt that lives ENTIRELY inside the app (no website, no files to browse).
 *
 * It starts with a faint whisper on the Home page ("speak a name"). Whispering the bean's name (typing it)
 * opens the first of ten panels. Each panel tells the bean's story a step further and names the next word
 * to whisper; six of the panels also hand over one piece of a single line, written in a Caesar +3 "old hand"
 * (read it by walking each letter back three). Collected and decoded in order the pieces read
 *   THREE ONE FOUR  BY  ONE FIVE NINE  ->  X 314, Y 159
 * a point on the window where an invisible button waits. After the last word is whispered, clicking that
 * exact spot wakes the bean and reveals the claim. First to walk it all and message on Discord wins a feature.
 */
import { h } from './dom.js';
import { modal } from './components/modal.js';
import { currentUser } from './account/session.js';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

// ---- set these before shipping the hunt -------------------------------------------------------------
// Where the finder claims the prize. Keep it to a public handle (never an email). Shown in plain text.
const CONTACT = 'Flipped on Discord';
// The passphrase the finder must send to prove they walked the trail.
const PASSPHRASE = 'the bean returns';
// What the first finder wins (open-ended: whatever they ask for).
const REWARD = 'a free feature — whatever you ask for';
// The spot the whole puzzle resolves to (THREE ONE FOUR BY ONE FIVE NINE), and how close a click must land.
const COORDS = { x: 314, y: 159 };
const TOLERANCE = 18; // px; a ~36px target, small enough that random clicking will not find it
// Once found, this is remembered for good (the ISO time of the find). The hidden spot then becomes a
// visible button that reopens the whole tale and names who brought the bean back.
const FOUND_KEY = 'recharge:beanFound';
// -----------------------------------------------------------------------------------------------------

// The whole tale, told plainly (no riddles, no cipher) for the finder to keep.
const FULL_STORY: string[] = [
  'A while ago, we could still hear a bean. A happy bean — one that wanted only to make others laugh. A friendly bean, that longed to be heard.',
  'One day it wanted to see the world. It set out to make something nice, somewhere it could entertain others — and for that it went on a long journey, far away. Farther than the oldest trees have ever grown, past the edge of every map.',
  'Then it fell silent. Only a whisper among the most ancient trees that still remember it remained. They tell its story to the younger ones, the ones who never heard it — and they all wait, hoping that someday, some year, the bean may return.',
  'You walked the whole trail and woke it. The bean is awake, and it is laughing.',
];

function browserStore(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The ISO time the bean was found, or null if it has not been. */
export function readFound(store?: StorageLike | null): string | null {
  try {
    const target = store === undefined ? browserStore() : store;
    return (target && target.getItem(FOUND_KEY)) || null;
  } catch {
    return null;
  }
}

/** Record the find once; the first stamp is kept for good and returned on every later call. */
export function markFound(now: string, store?: StorageLike | null): string {
  const target = store === undefined ? browserStore() : store;
  const existing = readFound(target);
  if (existing) return existing;
  try {
    if (target) target.setItem(FOUND_KEY, now);
  } catch {
    /* best effort: the trophy still shows this session */
  }
  return now;
}

interface Stage {
  /** The word to type to reach this stage. */
  word: string;
  title: string;
  /** Story + guidance paragraphs shown in this stage's panel (blank-line separated). */
  body: string;
}

// The incantation, in order. Each word opens one panel; the words are revealed one at a time, as gentle
// riddles tied to the story. Six panels also carry a numbered cipher piece (Caesar +3).
const CHAIN: Stage[] = [
  {
    word: 'bean',
    title: 'you found the bean \u{1FAD8}',
    body:
      'A while ago we could still hear a bean. It was a happy bean, a bean that wanted to make others laugh. A friendly bean.\n\n' +
      'The bean hid the way back to itself, and wrote it in an old hand: every letter had walked three places forward. To read any word of it, walk each letter back three (W → T, K → H).\n\n' +
      'The FIRST word of the way-in:  WKUHH\n\n' +
      'Now, what the bean most wanted to make others do — whisper that word: type it.',
  },
  {
    word: 'laugh',
    title: 'a happy bean',
    body:
      'It wanted to make others laugh. That was all. To be friendly, and to be heard.\n\n' +
      'What it longed to see, all of it — whisper that word.',
  },
  {
    word: 'world',
    title: 'the wide world',
    body:
      'One day, it wanted to see the world.\n\n' +
      'What it set out to do out there — to ____ something nice — whisper that word.',
  },
  {
    word: 'make',
    title: 'to make something',
    body:
      'It wanted to make something. Something nice, where it could entertain others.\n\n' +
      'The SECOND word of the way-in:  RQH\n\n' +
      'What it finally went on, far away — whisper that word.',
  },
  {
    word: 'journey',
    title: 'the long journey',
    body:
      'When it decided to make it, it went on a journey, far away.\n\n' +
      'The THIRD word of the way-in:  IRXU\n\n' +
      'How far it went — one small word — whisper it.',
  },
  {
    word: 'far',
    title: 'far away',
    body:
      'Far. Farther than the oldest trees have ever grown, past the edge of every map.\n\n' +
      'What the bean has now fallen — whisper that word.',
  },
  {
    word: 'silent',
    title: 'fallen silent',
    body:
      'Now it has fallen silent.\n\n' +
      'The FOURTH word of the way-in:  EB\n\n' +
      'All that is left of it among the trees — whisper that word.',
  },
  {
    word: 'whisper',
    title: 'a whisper among the trees',
    body:
      'Only a mere whisper among the most ancient trees that still remember it is heard.\n\n' +
      'What the few of them still do — whisper that word.',
  },
  {
    word: 'remember',
    title: 'the ones who remember',
    body:
      'Only few remember, and they tell stories. Beautiful stories. They tell them to the younger ones, the ones that don’t know.\n\n' +
      'The FIFTH word of the way-in:  RQH ILYH\n\n' +
      'What they all wait for it to do — whisper that last word.',
  },
  {
    word: 'return',
    title: 'the bean stirs \u{1FAD8}',
    body:
      'They all wait for it to come back. Maybe someday, some year, it may come. They can only hope. And wait.\n\n' +
      '~ silence ~\n\n' +
      'The SIXTH and last word of the way-in:  QLQH\n\n' +
      'Now you hold all six. Walk every letter back three, and read them in order: a number, the word BY, a number. ' +
      'That is a point on this window — an across and a down, from its top-left corner. Click that exact spot, and I will wake.',
  },
];

const MAXWORD = Math.max(...CHAIN.map((s) => s.word.length));

/**
 * Advance the typed-letter buffer by one keystroke and say whether it now ends with `target`.
 * A non-letter (or a modifier-held key) clears the buffer, so only the bare word, typed in order, counts.
 * Pure, so the trail logic can be tested without a DOM.
 */
export function feedChainKey(buffer: string, key: string, target: string, modifier = false): { buffer: string; hit: boolean } {
  if (modifier) return { buffer: '', hit: false };
  const k = key.toLowerCase();
  if (k.length !== 1 || k < 'a' || k > 'z') return { buffer: '', hit: false };
  const next = (buffer + k).slice(-MAXWORD);
  return { buffer: next, hit: next.endsWith(target) };
}

/** Whether a click at (px, py) viewport pixels lands on the bean's hidden button. Pure, for tests. */
export function hitsBean(px: number, py: number): boolean {
  return Math.abs(px - COORDS.x) <= TOLERANCE && Math.abs(py - COORDS.y) <= TOLERANCE;
}

let stage = 0;
let buffer = '';
let incantationDone = false; // the hidden button only wakes once every word is whispered
let woke = false;

function openStage(s: Stage): void {
  const body = h('div', { className: 'bean-story', attrs: { style: 'max-width:56ch;line-height:1.6' } });
  const parts = s.body.split('\n\n');
  for (const part of parts) {
    const em = /^(The |the )(FIRST|SECOND|THIRD|FOURTH|FIFTH|SIXTH)/.test(part);
    body.appendChild(h('p', { text: part, attrs: { style: 'margin:0 0 13px;white-space:pre-line;' + (em ? 'font-family:ui-monospace,monospace;color:var(--green,#8fd0ff)' : 'font-style:italic;color:var(--text-dim,#b9c2b2)') } }));
  }
  modal({ title: s.title, body });
}

/** The permanent panel the trophy opens: the whole tale, then who found it and when, then the claim. */
function storyBody(stamp: string): HTMLElement {
  const body = h('div', { className: 'bean-story', attrs: { style: 'max-width:56ch;line-height:1.6' } });
  for (const para of FULL_STORY) {
    body.appendChild(h('p', { text: para, attrs: { style: 'margin:0 0 13px;font-style:italic;color:var(--text-dim,#b9c2b2)' } }));
  }
  body.appendChild(h('hr', { attrs: { style: 'border:0;border-top:1px solid var(--line,#2a2f28);margin:4px 0 14px' } }));
  const who = currentUser()?.username || 'you';
  let when = '';
  try {
    when = new Date(stamp).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  } catch {
    when = '';
  }
  const found = h('p', { attrs: { style: 'margin:0 0 10px' } });
  found.appendChild(h('span', { text: 'Found by ' }));
  found.appendChild(h('strong', { text: who, attrs: { style: 'color:var(--green,#8fd0ff)' } }));
  found.appendChild(h('span', { text: when ? ' — ' + when + '.' : '.' }));
  found.appendChild(h('span', { text: ' You are the one who brought the bean back.' }));
  body.appendChild(found);
  const claim = h('p', { className: 'dim', attrs: { style: 'margin:0;font-size:13px' } });
  claim.appendChild(h('span', { text: 'Were you the first? Message ' }));
  claim.appendChild(h('strong', { text: CONTACT }));
  claim.appendChild(h('span', { text: ' “' }));
  claim.appendChild(h('strong', { text: PASSPHRASE, attrs: { style: 'color:var(--green,#8fd0ff)' } }));
  claim.appendChild(h('span', { text: '” to claim ' + REWARD + '.' }));
  body.appendChild(claim);
  return body;
}

/** Open the keepsake panel (the trophy's click, and every visit after the find). */
function openStory(): void {
  const stamp = readFound() || markFound(new Date().toISOString());
  modal({ title: 'the bean \u{1FAD8}', body: storyBody(stamp) });
}

let trophyShown = false;
/** Once found, the once-hidden spot wears a small visible bean button, there for good. */
function revealTrophy(): void {
  if (trophyShown || typeof document === 'undefined' || !document.body) return;
  trophyShown = true;
  const btn = h('button', {
    text: '\u{1FAD8}',
    attrs: {
      title: 'The bean — you found it',
      'aria-label': 'The bean — you found it',
      style:
        'position:fixed;left:' + (COORDS.x - 16) + 'px;top:' + (COORDS.y - 16) + 'px;' +
        'width:32px;height:32px;padding:0;display:flex;align-items:center;justify-content:center;' +
        'font-size:18px;line-height:1;background:transparent;border:0;cursor:pointer;' +
        'opacity:.4;transition:opacity .15s ease,transform .15s ease;z-index:60;',
    },
  });
  btn.addEventListener('mouseenter', () => { btn.style.opacity = '1'; btn.style.transform = 'scale(1.15)'; });
  btn.addEventListener('mouseleave', () => { btn.style.opacity = '.4'; btn.style.transform = 'none'; });
  btn.addEventListener('click', openStory);
  document.body.appendChild(btn);
}

function wake(): void {
  if (woke) return;
  woke = true;
  markFound(new Date().toISOString());
  const body = h('div', { className: 'bean-story', attrs: { style: 'max-width:56ch;line-height:1.6' } });
  body.appendChild(h('p', { text: 'The oldest trees stir for the first time in a long while. You found the exact spot. The bean is awake, and it is laughing.', attrs: { style: 'font-style:italic;margin:0 0 14px;color:var(--text-dim,#b9c2b2)' } }));
  body.appendChild(h('hr', { attrs: { style: 'border:0;border-top:1px solid var(--line,#2a2f28);margin:2px 0 16px' } }));
  const claim = h('p', { attrs: { style: 'margin:0' } });
  claim.appendChild(h('span', { text: 'You walked the whole journey and solved the whole puzzle. You may be the first. ' }));
  claim.appendChild(h('span', { text: 'Message ' }));
  claim.appendChild(h('strong', { text: CONTACT }));
  claim.appendChild(h('span', { text: ' the words “' }));
  claim.appendChild(h('strong', { text: PASSPHRASE, attrs: { style: 'color:var(--green,#8fd0ff)' } }));
  claim.appendChild(h('span', { text: '”. The first to do so wins ' }));
  claim.appendChild(h('strong', { text: REWARD }));
  claim.appendChild(h('span', { text: '.' }));
  body.appendChild(claim);
  modal({ title: 'the bean returns \u{1FAD8}', body });
  revealTrophy(); // from now on the spot is a visible button that reopens the tale
}

/** Listen for the incantation (typed words) and for the click on the hidden spot. */
export function initBean(): void {
  if (typeof window === 'undefined') return;
  if (readFound()) revealTrophy(); // already solved: the button stays, for good
  window.addEventListener('keydown', (e) => {
    if (stage >= CHAIN.length) return; // every word whispered
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const res = feedChainKey(buffer, e.key, CHAIN[stage].word, e.ctrlKey || e.metaKey || e.altKey);
    buffer = res.buffer;
    if (res.hit) {
      buffer = '';
      const s = CHAIN[stage];
      stage++;
      if (stage >= CHAIN.length) incantationDone = true; // the window spot is now live
      openStage(s);
    }
  });
  // The hidden button: a click anywhere is checked against the spot the puzzle resolves to. Capture phase
  // so it is seen whatever is painted there; it never preventDefaults, so the real UI keeps working.
  window.addEventListener('click', (e) => {
    if (incantationDone && hitsBean(e.clientX, e.clientY)) wake();
  }, true);
}
