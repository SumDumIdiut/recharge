import { h } from '../dom.js';
import { button } from '../components/button.js';
import { openAuthModal } from '../account/index.js';
import { currentUser, onSession } from '../account/session.js';
import { panel, row, switchControl, setSwitch, type Section } from './ui.js';
import { desktopNotifyEnabled, setDesktopNotify } from '../social/desktopNotify.js';

export function accountSection(): Section {
  const who = h('span', { className: 'path-value', text: 'Not signed in' });
  const links = h('div', { className: 'settings-links' });
  const paint = (): void => {
    const me = currentUser();
    who.textContent = me ? 'Signed in as ' + me.username : 'Not signed in';
    links.replaceChildren();
    if (!me) {
      links.append(
        button('Log in', { kind: 'primary', icon: 'user', onClick: () => openAuthModal('login') }),
        button('Create an account', { kind: 'secondary', onClick: () => openAuthModal('register') })
      );
    } else {
      links.append(
        button('Your profile', { kind: 'primary', icon: 'user', onClick: () => { window.location.hash = '#/community/players/' + encodeURIComponent(me.username); } }),
        button('Community', { kind: 'secondary', icon: 'community', onClick: () => { window.location.hash = '#/community'; } })
      );
    }
  };
  paint();
  const off = onSession(paint);
  const desktop = switchControl('Desktop notifications', desktopNotifyEnabled(), (on) => { setDesktopNotify(on); setSwitch(desktop, on); });
  return {
    node: panel({ title: 'Account', icon: 'user' }, row('Account', 'Your Recharge hub account.', who), links,
      row('Desktop notifications', 'Also show a system notification for new messages and hub alerts (like a mod waiting for review) while Recharge is in the background.', desktop)),
    dispose: off,
  };
}
