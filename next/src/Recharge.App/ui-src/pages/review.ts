/** Mod review: the submissions waiting for an admin or mod reviewer (new mods, new builds, GitHub releases), with Approve / Reject. Opened from the account menu and from "waiting for review" notifications. */
import type { PageModule, ParsedRoute } from '../router.js';
import { setSearchText } from '../shell.js';
import { pageTemplate } from '../components/page.js';
import { button } from '../components/button.js';
import { go } from '../navigation.js';
import { pendingReviewView } from '../account/review.js';

let view: { element: HTMLElement; load(): Promise<void> } | null = null;

export const reviewPage: PageModule = {
  title: 'Mod review',

  async mount(el: HTMLElement, route: ParsedRoute): Promise<void> {
    const back = button('Back', { icon: 'chevron-left', title: 'Back to the Library', onClick: () => go('#/library') });
    const refresh = button('Refresh', { kind: 'ghost', icon: 'refresh', title: 'Load the queue again', onClick: () => { void view?.load(); } });
    const page = pageTemplate({
      title: 'Mod review',
      subtitle: 'New mods, new builds and GitHub releases waiting for a decision. Approving makes them public.',
      actions: [back, refresh],
    });
    view = pendingReviewView(() => undefined, { page: true, focusId: route.query.id || '' });
    page.content.appendChild(view.element);
    el.appendChild(page);
    setSearchText('');
    await view.load();
  },

  unmount(): void {
    view = null;
  },
};
