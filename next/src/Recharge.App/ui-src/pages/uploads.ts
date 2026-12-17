/** A page that shows only your hub uploads — nothing else. Opened from the account menu's "Your uploads". */
import type { PageModule, ParsedRoute } from '../router.js';
import { setSearchText } from '../shell.js';
import { pageTemplate } from '../components/page.js';
import { button } from '../components/button.js';
import { go } from '../navigation.js';
import { uploadsView } from '../account/uploads.js';

let view: { element: HTMLElement; ready: Promise<void>; filter(query: string): void; reload(): void } | null = null;
let generation = 0;

export const uploadsPage: PageModule = {
  title: 'Your uploads',

  async mount(el: HTMLElement, _route: ParsedRoute): Promise<void> {
    generation += 1;
    const back = button('Back', { icon: 'chevron-left', title: 'Back to the Library', onClick: () => go('#/library') });
    const page = pageTemplate({
      title: 'Your uploads',
      subtitle: 'Everything you have published to the hub.',
      actions: [back],
    });
    view = uploadsView();
    page.content.appendChild(view.element);
    el.appendChild(page);
    setSearchText('');
    await view.ready;
  },

  unmount(): void {
    generation += 1;
    view = null;
  },

  filter(value: string): void {
    view?.filter(value);
  },
};
