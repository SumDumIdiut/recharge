using System;
using System.Reflection;
using UnityEngine;
using UnityEngine.Audio;

namespace Recharge.ModApi
{
    /// <summary>
    /// Routes AudioSources onto the game's own effects / music mixer groups, so the in-game SFX and Music
    /// volume sliders (which drive the mixers' "Volume" parameter) apply to them. A source with no
    /// outputAudioMixerGroup bypasses both sliders. Additive helper: safe to call from any mod.
    /// </summary>
    public static class GameAudio
    {
        private static AudioMixerGroup _sfx, _music;
        private static AudioMixer _sfxMixer, _musicMixer;
        private static FieldInfo _effectsField, _musicField;

        /// <summary>The group the SFX slider controls (null if the game's settings aren't available yet).</summary>
        public static AudioMixerGroup SfxGroup
        {
            get { Resolve(); return _sfx; }
        }

        /// <summary>The group the Music slider controls (null if the game's settings aren't available yet).</summary>
        public static AudioMixerGroup MusicGroup
        {
            get { Resolve(); return _music; }
        }

        /// <summary>Routes a source to the SFX group unless it already has a group.</summary>
        public static void RouteSfx(AudioSource s)
        {
            if (s == null) return;
            var g = SfxGroup;
            if (g != null && s.outputAudioMixerGroup == null) s.outputAudioMixerGroup = g;
        }

        /// <summary>Routes a source to the Music group unless it already has a group.</summary>
        public static void RouteMusic(AudioSource s)
        {
            if (s == null) return;
            var g = MusicGroup;
            if (g != null && s.outputAudioMixerGroup == null) s.outputAudioMixerGroup = g;
        }

        /// <summary>True when an unrouted source looks like music rather than a sound effect.</summary>
        public static bool LooksLikeMusic(AudioSource s)
        {
            if (s == null) return false;
            // The game's own two music players live under the MusicPlayer object (the idle one has no clip yet).
            if (s.GetComponentInParent<MusicPlayer>() != null) return true;
            var clip = s.clip;
            if (clip != null && s.loop && clip.length >= 20f) return true;
            return HasMusicWord(s.gameObject.name) || (clip != null && HasMusicWord(clip.name));
        }

        private static bool HasMusicWord(string n)
        {
            if (string.IsNullOrEmpty(n)) return false;
            return n.IndexOf("music", StringComparison.OrdinalIgnoreCase) >= 0
                || n.IndexOf("song", StringComparison.OrdinalIgnoreCase) >= 0
                || n.IndexOf("bgm", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static void Resolve()
        {
            // Unity-null aware: a destroyed mixer/group compares equal to null.
            if (_sfx != null && _music != null && _sfxMixer != null && _musicMixer != null) return;
            try
            {
                var settings = UnityEngine.Object.FindFirstObjectByType<SettingsScript>(FindObjectsInactive.Include);
                if (settings != null)
                {
                    var flags = BindingFlags.NonPublic | BindingFlags.Public | BindingFlags.Instance;
                    if (_effectsField == null) _effectsField = typeof(SettingsScript).GetField("effectsMixer", flags);
                    if (_musicField == null) _musicField = typeof(SettingsScript).GetField("musicMixer", flags);
                    var fx = _effectsField?.GetValue(settings) as AudioMixer;
                    var mu = _musicField?.GetValue(settings) as AudioMixer;
                    if (fx != null) { _sfxMixer = fx; _sfx = MasterOf(fx); }
                    if (mu != null) { _musicMixer = mu; _music = MasterOf(mu); }
                }
                if (_sfx == null || _music == null) ResolveFromSources();
            }
            catch (Exception e) { Debug.LogWarning("[Recharge] GameAudio resolve failed: " + e.Message); }
        }

        // Fallback: borrow the group of an already-routed source whose mixer is named like effects / music.
        private static void ResolveFromSources()
        {
            foreach (var src in UnityEngine.Object.FindObjectsByType<AudioSource>(FindObjectsInactive.Include, FindObjectsSortMode.None))
            {
                var g = src != null ? src.outputAudioMixerGroup : null;
                if (g == null || g.audioMixer == null) continue;
                var n = g.audioMixer.name.ToLowerInvariant();
                if (_sfx == null && (n.Contains("effect") || n.Contains("sfx")))
                { _sfxMixer = g.audioMixer; _sfx = MasterOf(g.audioMixer) ?? g; }
                else if (_music == null && n.Contains("music"))
                { _musicMixer = g.audioMixer; _music = MasterOf(g.audioMixer) ?? g; }
            }
        }

        private static AudioMixerGroup MasterOf(AudioMixer mixer)
        {
            var groups = mixer.FindMatchingGroups("Master");
            if (groups != null && groups.Length > 0) return groups[0];
            groups = mixer.FindMatchingGroups(string.Empty);
            return groups != null && groups.Length > 0 ? groups[0] : null;
        }
    }
}
