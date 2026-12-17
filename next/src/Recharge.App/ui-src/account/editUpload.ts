/** Edit an existing upload's details — name, description, GitHub link (mods) and screenshots (mods and maps) — without a new revision. */
import { h } from '../dom.js';
import { call, describeError } from '../bridge.js';
import { modal } from '../components/modal.js';
import { button } from '../components/button.js';
import { toast } from '../components/toast.js';
import { field, textInput, textArea, counter, formError } from '../community/forms.js';
import { hubJson } from '../community/api.js';
import { imageBlobUrl } from '../lib/hub.js';
import { libraryKind } from '../community/format.js';
import { githubRepoUrl } from '../lib/sourceUrl.js';
import { DESCRIPTION_MAX, IMAGE_EXTENSIONS, MAX_GALLERY, NAME_MAX } from '../lib/upload.js';
import type { Kind } from '../lib/library.js';
import type { Submission } from './uploads.js';

async function pick(title: string, extensions: string[], multiple: boolean): Promise<string[]> {
  const reply = await call<{ paths?: string[] }>('files.pick', { title, filters: [{ name: 'Pictures', extensions }], multiple });
  return Array.isArray(reply.paths) ? reply.paths : [];
}

/** The file name at the end of a path from either OS. */
function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** Opens the Edit dialog for one upload. onDone runs after a successful save so the caller can reload its list. */
export function openEditUpload(item: Submission, onDone: () => void): void {
  const kind = libraryKind(item.kind) as Kind;
  const isMod = item.kind === 'mod';
  const canEditImages = item.kind === 'mod' || item.kind === 'map';

  const errors = formError();
  const body = h('div', { className: 'upload-form' });

  const nameInput = textInput(item.name, 'Name', NAME_MAX);
  const descInput = textArea(item.description, 'What does it do?', 4);
  const descField = field('Description', descInput);
  descField.appendChild(counter(descInput, DESCRIPTION_MAX));

  const repoInput = textInput(item.sourceUrl || '', 'https://github.com/owner/repo');

  // Screenshots: existing gallery images (kept by file name) plus any newly picked ones.
  let keep = (item.gallery || []).slice();
  const added: string[] = [];
  const imagesBox = h('div', { className: 'form-field' });

  function renderImages(): void {
    imagesBox.replaceChildren(h('span', { className: 'form-label', text: 'Screenshots' }));
    const grid = h('div', { className: 'edit-shots' });
    for (const name of keep) {
      const tile = h('div', { className: 'edit-shot' });
      const img = h('img', { attrs: { alt: '', decoding: 'async' } });
      void imageBlobUrl(kind, item.id, name).then((url) => { img.src = url; }, () => tile.classList.add('is-broken'));
      tile.appendChild(img);
      tile.appendChild(h('button', {
        className: 'edit-shot-x', attrs: { type: 'button', title: 'Remove', 'aria-label': 'Remove screenshot' }, text: '×',
        on: { click: () => { keep = keep.filter((n) => n !== name); renderImages(); } },
      }));
      grid.appendChild(tile);
    }
    for (const path of added) {
      const tile = h('div', { className: 'edit-shot is-new' }, h('span', { className: 'edit-shot-name', text: baseName(path), title: path }));
      tile.appendChild(h('button', {
        className: 'edit-shot-x', attrs: { type: 'button', title: 'Remove', 'aria-label': 'Remove ' + baseName(path) }, text: '×',
        on: { click: () => { added.splice(added.indexOf(path), 1); renderImages(); } },
      }));
      grid.appendChild(tile);
    }
    imagesBox.appendChild(grid);
    const total = keep.length + added.length;
    const add = button('Add screenshots', {
      kind: 'secondary', icon: 'image',
      onClick: () => {
        pick('Choose screenshots', IMAGE_EXTENSIONS, true).then((paths) => {
          for (const p of paths) if (!added.includes(p) && keep.length + added.length < MAX_GALLERY) added.push(p);
          renderImages();
        }, (error) => errors.show(describeError(error)));
      },
    });
    add.disabled = total >= MAX_GALLERY;
    imagesBox.appendChild(h('div', { className: 'picker-bar' }, add, h('span', { className: 'dim', text: total + ' of ' + MAX_GALLERY })));
  }

  body.append(field('Name', nameInput));
  if (isMod) body.append(field('GitHub repo (source code)', repoInput));
  body.append(descField);
  if (canEditImages) { renderImages(); body.append(imagesBox); }
  body.append(errors.element);

  let busy = false;
  const overlay = modal({
    title: 'Edit ' + item.name,
    body,
    actions: [
      { label: 'Cancel', kind: 'ghost', onClick: () => (busy ? false : undefined) },
      { label: 'Save', kind: 'primary', onClick: () => { void save(); return false; } },
    ],
  });
  const saveButton = overlay.querySelector<HTMLButtonElement>('.modal-actions .btn-primary');
  const close = (): void => { overlay.querySelector<HTMLButtonElement>('.modal-head .icon-btn')?.click(); };

  async function save(): Promise<void> {
    if (busy) return;
    const name = nameInput.value.trim();
    if (!name) { errors.show('Give it a name.'); return; }
    if (name.length > NAME_MAX) { errors.show('The name is over ' + NAME_MAX + ' characters.'); return; }
    if (descInput.value.length > DESCRIPTION_MAX) { errors.show('The description is over ' + DESCRIPTION_MAX + ' characters.'); return; }
    let repo: string | undefined;
    if (isMod && repoInput.value.trim()) {
      repo = githubRepoUrl(repoInput.value) || undefined;
      if (!repo) { errors.show('The GitHub repo must look like https://github.com/owner/repo'); return; }
    }
    const imagesChanged = canEditImages && (added.length > 0 || keep.length !== (item.gallery || []).length || keep.some((n, i) => n !== item.gallery[i]));
    if (imagesChanged && keep.length + added.length === 0) { errors.show('Keep or add at least one screenshot.'); return; }
    errors.show(null);
    busy = true;
    if (saveButton) { saveButton.disabled = true; saveButton.querySelector('span')!.textContent = 'Saving…'; }
    try {
      await hubJson('PATCH', '/api/submissions/' + encodeURIComponent(item.id), {
        name, description: descInput.value, ...(isMod ? { sourceUrl: repo ?? '' } : {}),
      });
      if (imagesChanged) await call('hub.gallery', { id: item.id, keep, images: added });
      toast('Saved changes to ' + name, 'success');
      busy = false;
      close();
      onDone();
    } catch (error) {
      busy = false;
      if (saveButton) { saveButton.disabled = false; saveButton.querySelector('span')!.textContent = 'Save'; }
      errors.show(describeError(error));
    }
  }
}
