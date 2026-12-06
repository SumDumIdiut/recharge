using System.Collections;
using System.Collections.Generic;
using System.IO;
using Recharge.ModApi;
using UnityEngine;
using UnityEngine.Networking;

namespace Recharge.Module.Skins
{
    // Overrides Movement's per-player AudioClip fields (see PlayerSoundSlots)
    // with clips loaded from a skin's own sfx/ folder, one clip per slot,
    // and restores the vanilla clips for any slot the active skin doesn't
    // supply. Decoding runs through UnityWebRequestMultimedia so WAV/OGG/MP3
    // all work without hand-rolling a decoder.
    //
    // The array-type slots (BigJump/SmallJump/Dash/AirJump/Death) are all
    // one-shots played through Movement's single shared audioSource, which a
    // second trigger interrupts - so those go through LayeredSfxPlayer (a
    // silent per-slot placeholder in the real field, detected via polling,
    // with the actual clip played on its own independent AudioSource) so a
    // custom clip of any length always plays out in full. The two single-
    // clip slots (MetalSlide/GrassSlide) are loops, which already have no
    // interruption problem, so they're set directly.
    internal static class SkinAudioApplier
    {
        private static readonly Dictionary<string, object> Originals = new Dictionary<string, object>();
        private static readonly Dictionary<string, AudioClip> ClipCache = new Dictionary<string, AudioClip>();
        private static readonly Dictionary<string, AudioClip> ActiveLayeredClip = new Dictionary<string, AudioClip>();
        private static Movement _capturedFor;
        private static Movement _pollTarget;
        private static bool _pollRegistered;
        private static bool _wasPlaying;
        private static int _selectionVersion;

        public static void CaptureOriginals(IRechargeHost host, Movement movement)
        {
            if (_capturedFor != movement)
            {
                _selectionVersion++;
                Originals.Clear();
                ClipCache.Clear();
                ActiveLayeredClip.Clear();
                foreach (var slot in PlayerSoundSlots.All)
                {
                    Originals[slot.FieldName] = slot.IsArray
                        ? (object)Reflect.GetField<AudioClip[]>(movement, slot.FieldName)
                        : Reflect.GetField<AudioClip>(movement, slot.FieldName);
                }
                _capturedFor = movement;
                host.Log("[CustomSkins] captured vanilla player SFX from a fresh Movement instance.");
            }

            _pollTarget = movement;
            if (!_pollRegistered)
            {
                _pollRegistered = true;
                host.OnUpdate += PollForLayeredTrigger;
            }
        }

        public static void RestoreVanilla(Movement movement)
        {
            if (movement == null || _capturedFor != movement) return;
            _selectionVersion++;
            foreach (var slot in PlayerSoundSlots.All)
                RestoreSlot(movement, slot);
        }

        public static void Apply(MonoBehaviour coroutineHost, IRechargeHost host, Movement movement, string sfxDir)
        {
            if (movement == null || _capturedFor != movement) return;
            int selection = ++_selectionVersion;

            foreach (var slot in PlayerSoundSlots.All)
            {
                var path = SfxFileResolver.FindSlotFile(sfxDir, slot.Name);
                if (path != null && ClipCache.TryGetValue(path, out var cached))
                {
                    ApplySlotClip(movement, slot, cached);
                    continue;
                }

                // Use the vanilla sound while decoding the new skin's clip.
                RestoreSlot(movement, slot);
                if (path != null) coroutineHost.StartCoroutine(LoadAndApply(host, movement, slot, path, selection));
            }
        }

        private static void RestoreSlot(Movement movement, PlayerSoundSlot slot)
        {
            if (Originals.TryGetValue(slot.FieldName, out var original))
                Reflect.SetField(movement, slot.FieldName, original);
            ActiveLayeredClip.Remove(slot.FieldName);
        }

        private static void ApplySlotClip(Movement movement, PlayerSoundSlot slot, AudioClip clip)
        {
            if (slot.IsArray)
            {
                // One-shot slot - point the real field at a silent placeholder
                // and remember the real clip so PollForLayeredTrigger can play
                // it independently the moment the game triggers that placeholder.
                ActiveLayeredClip[slot.FieldName] = clip;
                Reflect.SetField(movement, slot.FieldName, new[] { LayeredSfxPlayer.PlaceholderFor(slot.FieldName) });
            }
            else
            {
                // Looping slot (wall slide) - no shared-AudioSource interruption
                // problem to work around, any length already plays fine as-is.
                Reflect.SetField(movement, slot.FieldName, clip);
            }
        }

        private static void PollForLayeredTrigger()
        {
            var movement = _pollTarget;
            var source = movement != null ? movement.audioSource : null;
            if (source == null) return;

            var playingNow = source.isPlaying;
            if (playingNow && !_wasPlaying)
            {
                var slotName = LayeredSfxPlayer.SlotNameForPlaceholder(source.clip);
                if (slotName != null && ActiveLayeredClip.TryGetValue(slotName, out var realClip) && realClip != null)
                    LayeredSfxPlayer.PlayLayered(realClip, source.pitch, source.volume);
            }
            _wasPlaying = playingNow;
        }

        private static IEnumerator LoadAndApply(IRechargeHost host, Movement movement, PlayerSoundSlot slot, string path, int selection)
        {
            var type = SfxFileResolver.AudioTypeFor(path);
            using var req = UnityWebRequestMultimedia.GetAudioClip("file://" + path, type);
            yield return req.SendWebRequest();

            // A skin switch or a new player invalidates any pending requests.
            if (movement == null || _capturedFor != movement || selection != _selectionVersion) yield break;
            if (req.result != UnityWebRequest.Result.Success)
            {
                host.LogWarning($"[CustomSkins] couldn't load custom {slot.Name} sound '{path}': {req.error}");
                yield break;
            }

            var clip = DownloadHandlerAudioClip.GetContent(req);
            if (clip == null)
            {
                host.LogWarning($"[CustomSkins] couldn't decode custom {slot.Name} sound '{path}'");
                yield break;
            }
            clip.name = Path.GetFileName(path);
            ClipCache[path] = clip;

            ApplySlotClip(movement, slot, clip);
            host.Log($"[CustomSkins] applied custom {slot.Name} sound: {clip.name}");
        }
    }
}
