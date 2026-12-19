import { h } from '../dom.js';
import { isSidebarCollapsed, setSidebarCollapsed, onSidebarChange } from '../shell.js';
import { saveSettings } from './api.js';
import { navAnimEnabled, setNavAnim } from './navAnim.js';
import { panel, row, setSwitch, sliderControl, switchControl, type Section } from './ui.js';
import { backgroundSection } from './appearanceBackground.js';
import { eventAudioSupported, eventMusicMuted, eventMusicVolume, setEventMusicMuted, setEventMusicVolume } from './eventMusic.js';

/** The event-music controls (mute + volume). Empty when the host can't play audio at all. */
function musicPanels(): HTMLElement[] {
  if (!eventAudioSupported()) return [];
  const play = switchControl('Play event music', !eventMusicMuted(), (next) => {
    setEventMusicMuted(!next);
    setSwitch(play, next);
  });
  const volume = sliderControl(eventMusicVolume(), (next) => setEventMusicVolume(next));
  return [
    panel(
      { title: 'Music', icon: 'music' },
      row('Event music', 'Play the seasonal soundtrack while an event theme (like Christmas) is active.', play),
      row('Music volume', 'How loud the event soundtrack plays.', volume)
    ),
  ];
}

export function appearanceSection(): Section {
  // The theme is no longer picked here: it follows the running Recharge event, and any themepack is installed and
  // applied from the Library's Themes tab. Boot still applies the saved/event theme (see settings/theme.ts).
  const toggle = switchControl('Collapse the sidebar', isSidebarCollapsed(), (next) => setSidebarCollapsed(next));
  const off = onSidebarChange((collapsed) => {
    setSwitch(toggle, collapsed);
    void saveSettings({ sidebarCollapsed: collapsed }).catch(() => undefined);
  });

  const navAnim = switchControl('Animated menu navigation', navAnimEnabled(), (next) => { setNavAnim(next); setSwitch(navAnim, next); });

  const background = backgroundSection();
  const node = h('div', { className: 'appearance-stack' });
  node.append(
    panel(
      { title: 'Appearance', icon: 'image' },
      row('Collapse sidebar', 'Show only icons in the sidebar. It also collapses by itself in narrow windows.', toggle),
      row('Animated navigation', 'Pages ease in as you move between them. Respects your system’s reduced-motion setting.', navAnim)
    ),
    ...musicPanels(),
    ...background.nodes
  );
  node.style.display = 'flex';
  node.style.flexDirection = 'column';
  node.style.gap = '16px';
  return {
    node,
    dispose: () => {
      off();
      background.dispose();
    },
  };
}
