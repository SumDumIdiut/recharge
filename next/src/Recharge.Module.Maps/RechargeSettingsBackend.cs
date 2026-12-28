using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using Recharge.ModApi;
using Steamworks;
using TMPro;
using UnityEngine;
using UnityEngine.Audio;
using UnityEngine.InputSystem;
using UnityEngine.Localization.Settings;
using UnityEngine.UI;
using Object = UnityEngine.Object;

namespace Recharge.Module.Maps
{
    /// <summary>
    /// Bridge between the Recharge settings panel and the game's real backend.
    /// The game's SettingsScript keeps all of its UI controls and mixers in private
    /// [SerializeField] fields, so we sync those controls and then call its public
    /// handlers; every value is also written to the same PlayerPrefs key and saved
    /// explicitly. Keybinds are the exception: they live in Keybinds.txt and are
    /// saved through InputSystem.actions.SaveBindingOverridesAsJson().
    /// </summary>
    internal static class RechargeSettingsBackend
    {
        private static SettingsScript _settings;

        internal static void Bind(GameObject settingsBit) => _settings = settingsBit != null ? settingsBit.GetComponent<SettingsScript>() : null;

        internal static SettingsScript Settings
        {
            get
            {
                if (_settings == null) _settings = Object.FindFirstObjectByType<SettingsScript>(FindObjectsInactive.Include);
                return _settings;
            }
        }

        private static T Field<T>(string name) => Settings != null ? Reflect.TryGetField<T>(Settings, name) : default(T);

        // Use the game's working TMP_Dropdown prefab, including its item template,
        // mask, scrollbar and font. The settings panel clones it before editing.
        internal static TMP_Dropdown DropdownTemplate(string fieldName)
        {
            foreach (var name in new[] { fieldName, "fullscreenDropdown", "FPS", "languageDropdown" })
            {
                var dropdown = Field<TMP_Dropdown>(name);
                if (dropdown != null && dropdown.template != null && dropdown.itemText != null) return dropdown;
            }
            return null;
        }

        private static void Save() => PlayerPrefs.Save();

        private static int Clamp(int value, int count)
        {
            if (count <= 0) return 0;
            return value < 0 ? 0 : (value >= count ? count - 1 : value);
        }

        private static float ClampFloat(float value, float min, float max) =>
            value < min ? min : (value > max ? max : value);

        private static List<string> DropdownOptions(string fieldName, string[] fallback)
        {
            var dropdown = Field<TMP_Dropdown>(fieldName);
            if (dropdown != null && dropdown.options != null && dropdown.options.Count > 0)
            {
                var result = new List<string>(dropdown.options.Count);
                foreach (var option in dropdown.options)
                    result.Add(option != null && !string.IsNullOrEmpty(option.text) ? option.text : "?");
                return result;
            }
            return new List<string>(fallback);
        }

        internal static List<string> FullscreenOptions() =>
            DropdownOptions("fullscreenDropdown", new[] { "Fullscreen", "Windowed" });

        internal static List<string> FpsOptions() =>
            DropdownOptions("FPS", new[] { "30", "60", "120", "144", "240" });

        internal static List<string> LanguageOptions() =>
            DropdownOptions("languageDropdown", new[] { "English" });

        // Update the hidden native controls without firing their listeners, then apply
        // through the original handler exactly once (even if the value was already set).
        private static void SyncDropdown(TMP_Dropdown dropdown, int index, Action<SettingsScript> handler)
        {
            if (dropdown == null) return;
            dropdown.SetValueWithoutNotify(index);
            if (Settings != null) handler(Settings);
        }

        private static void SyncToggle(Toggle toggle, bool value, Action<SettingsScript> handler)
        {
            if (toggle == null) return;
            toggle.SetIsOnWithoutNotify(value);
            if (Settings != null) handler(Settings);
        }

        private static void SyncSlider(Slider slider, float value, Action<SettingsScript> handler)
        {
            if (slider == null) return;
            slider.SetValueWithoutNotify(value);
            if (Settings != null) handler(Settings);
        }

        // ---------------- Game ----------------

        internal static int ReadFullscreenIndex(IList<string> options)
        {
            return Clamp(Screen.fullScreen ? 0 : 1, options.Count);
        }

        internal static void ApplyFullscreen(int index, IList<string> options)
        {
            index = Clamp(index, options.Count);
            var dropdown = Field<TMP_Dropdown>("fullscreenDropdown");
            if (dropdown != null) SyncDropdown(dropdown, index, s => s.onFullscreenModeChanged());
            else
            {
                bool fullscreen = index == 0;
                int width = Screen.currentResolution.width;
                int height = Screen.currentResolution.height;
                Screen.SetResolution((int)(width / 1.5f), (int)(height / 1.5f), false);
                if (fullscreen) Screen.SetResolution(width, height, true);
                PlayerPrefs.SetInt("Fullscreen", fullscreen ? 1 : 0);
            }
            Save();
        }

        /// <summary>One merged "Frame rate" list: entry 0 is V-sync, then the game's own FPS options.</summary>
        internal static List<string> FrameRateChoices(IList<string> fpsOptions)
        {
            var list = new List<string> { "V-sync" };
            list.AddRange(fpsOptions);
            return list;
        }

        internal static int ReadFrameRateChoice(IList<string> fpsOptions) =>
            ReadVsync() ? 0 : 1 + ReadFpsIndex(fpsOptions);

        /// <summary>Choice 0 turns V-sync on; a number turns V-sync off and applies that FPS.</summary>
        internal static void ApplyFrameRateChoice(int choice, IList<string> fpsOptions)
        {
            if (choice <= 0) { ApplyVsync(true); return; }
            ApplyVsync(false);
            ApplyFps(choice - 1, fpsOptions);
        }

        internal static int ReadFpsIndex(IList<string> options)
        {
            if (PlayerPrefs.HasKey("FPS")) return Clamp(PlayerPrefs.GetInt("FPS"), options.Count);
            int current = options.IndexOf(Application.targetFrameRate.ToString());
            return current >= 0 ? current : Clamp(options.IndexOf("60"), options.Count);
        }

        internal static void ApplyFps(int index, IList<string> options)
        {
            index = Clamp(index, options.Count);
            PlayerPrefs.SetInt("FPS", index);
            string text = options[index];
            var dropdown = Field<TMP_Dropdown>("FPS");
            if (dropdown != null && int.TryParse(text, out _)) SyncDropdown(dropdown, index, s => s.onFPSChanged());
            else Application.targetFrameRate = int.TryParse(text, out int fps) ? fps : -1;
            Save();
        }

        internal static bool ReadVsync() =>
            PlayerPrefs.HasKey("Vsync") ? PlayerPrefs.GetInt("Vsync") == 1 : QualitySettings.vSyncCount > 0;

        internal static void ApplyVsync(bool on)
        {
            var toggle = Field<Toggle>("VsyncMode");
            if (toggle != null && Field<TMP_Dropdown>("FPS") != null) SyncToggle(toggle, on, s => s.onVsyncChanged());
            else
            {
                PlayerPrefs.SetInt("Vsync", on ? 1 : 0);
                QualitySettings.vSyncCount = on ? 1 : 0;
            }
            Save();
        }

        internal static int ReadLanguageIndex(IList<string> options) =>
            Clamp(PlayerPrefs.GetInt("Language", 0), options.Count);

        internal static void ApplyLanguage(int index, IList<string> options)
        {
            index = Clamp(index, options.Count);
            try
            {
                var locales = LocalizationSettings.AvailableLocales != null
                    ? LocalizationSettings.AvailableLocales.Locales : null;
                if (locales == null || index >= locales.Count) return;
                var dropdown = Field<TMP_Dropdown>("languageDropdown");
                if (dropdown != null) SyncDropdown(dropdown, index, s => s.onLanguageChanged());
                else
                {
                    PlayerPrefs.SetInt("Language", index);
                    LocalizationSettings.SelectedLocale = locales[index];
                }
            }
            catch (Exception ex) { Debug.LogWarning("[RechargeSettings] locale apply: " + ex.Message); }

            Save();
        }

        // ---------------- Audio ----------------

        internal static float ReadSfxVolume() => ClampFloat(PlayerPrefs.GetFloat("SFXvolume", 1f), 0f, 1f);
        internal static float ReadMusicVolume() => ClampFloat(PlayerPrefs.GetFloat("MusicVolume", 1f), 0f, 1f);

        private static void SetMixerVolume(AudioMixer mixer, float value)
        {
            if (mixer == null) return;
            // Log10(0) is -infinity; clamp to inaudible instead.
            mixer.SetFloat("Volume", Mathf.Log10(Mathf.Max(value, 0.0001f)) * 20f);
        }

        /// <summary>The game writes both volume keys/mixers in one handler, so always pass both values.</summary>
        internal static void ApplyVolumes(float sfx, float music)
        {
            sfx = ClampFloat(sfx, 0f, 1f);
            music = ClampFloat(music, 0f, 1f);
            PlayerPrefs.SetFloat("SFXvolume", sfx);
            PlayerPrefs.SetFloat("MusicVolume", music);

            var effects = Field<Slider>("effectsSlider");
            var songs = Field<Slider>("musicSlider");
            if (effects != null && songs != null)
            {
                // Update both before applying the mix, so neither rewrites the other value.
                effects.SetValueWithoutNotify(sfx);
                songs.SetValueWithoutNotify(music);
            }

            SetMixerVolume(Field<AudioMixer>("effectsMixer"), sfx);
            SetMixerVolume(Field<AudioMixer>("musicMixer"), music);
            if (music <= 0.01f && SteamManager.Initialized)
            {
                SteamUserStats.SetAchievement("ACH_MUSIC_OFF");
                SteamUserStats.StoreStats();
            }
            Save();
        }

        // ---------------- Gameplay ----------------

        internal static bool ReadInputVis() => PlayerPrefs.GetInt("InputVis", 0) == 1;

        internal static void ApplyInputVis(bool on)
        {
            var toggle = Field<Toggle>("inputVis");
            if (toggle != null) SyncToggle(toggle, on, s => s.onInputVisChanged());
            else
            {
                PlayerPrefs.SetInt("InputVis", on ? 1 : 0);
                var widget = Field<GameObject>("inputVisObject");
                if (widget != null) widget.SetActive(on);
            }
            Save();
        }

        internal static float ReadCloneSliderValue() =>
            ClampFloat(PlayerPrefs.GetFloat("CloneFadeArea", cloneShaderScript.cloneFadeScalar) * 3f, 0f, 3f);

        internal static void ApplyCloneRadius(float sliderValue)
        {
            float scalar = ClampFloat(sliderValue / 3f, 0f, 1f);
            var slider = Field<Slider>("cloneFadeArea");
            if (slider != null) SyncSlider(slider, sliderValue, s => s.updateCloneHideArea());
            else
            {
                PlayerPrefs.SetFloat("CloneFadeArea", scalar);
                cloneShaderScript.cloneFadeScalar = scalar;
            }
            Save();
        }

        // ---------------- Controls ----------------

        internal sealed class KeybindRow
        {
            internal string Label;
            internal InputAction Action;
            internal int BindingIndex = -1;
            internal int GamepadIndex = -1;
            // The chat key is a PlayerPrefs key owned by MpInGameChatHud, not an InputAction.
            internal bool IsChat;
            // The Move rows' controller binding is the one shared left stick; it cannot be rebound per row.
            internal bool GamepadReadOnly;
        }

        internal static List<KeybindRow> CurrentRows = new List<KeybindRow>();

        private static bool BindingHasGroup(InputBinding binding, string group)
        {
            if (string.IsNullOrEmpty(binding.groups)) return false;
            foreach (var part in binding.groups.Split(';'))
                if (string.Equals(part.Trim(), group, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        // The serialized path and binding group describe the intended device even
        // when an override is empty (an unbound slot) or contains an incorrect key.
        private static bool KeyboardBinding(InputBinding binding)
        {
            if (BindingHasGroup(binding, "Keyboard&Mouse")) return true;
            var path = binding.path ?? "";
            return path.StartsWith("<Keyboard>", StringComparison.OrdinalIgnoreCase) || path.StartsWith("<Mouse>", StringComparison.OrdinalIgnoreCase);
        }

        private static bool GamepadBinding(InputBinding binding) => BindingHasGroup(binding, "Gamepad") ||
            (binding.path ?? "").StartsWith("<Gamepad>", StringComparison.OrdinalIgnoreCase);

        internal static int FindBinding(IReadOnlyList<InputBinding> bindings, bool gamepad, string part = null)
        {
            bool keyboardComposite = false;
            for (int i = 0; i < bindings.Count; i++)
            {
                var binding = bindings[i];
                if (binding.isComposite)
                {
                    keyboardComposite = !GamepadBinding(binding);
                    continue;
                }
                if (binding.isPartOfComposite)
                {
                    if (part != null && (gamepad ? GamepadBinding(binding) : keyboardComposite && !GamepadBinding(binding))
                        && string.Equals(binding.name, part, StringComparison.OrdinalIgnoreCase)) return i;
                    continue;
                }
                keyboardComposite = false;
                if (part == null && (gamepad ? GamepadBinding(binding) : KeyboardBinding(binding))) return i;
            }
            // Some secondary native actions have entirely empty placeholder bindings.
            // Keep those editable without ever treating an existing keyboard path as a gamepad binding.
            int slot = gamepad ? 1 : 0;
            if (part == null && slot < bindings.Count)
            {
                var binding = bindings[slot];
                if (!binding.isComposite && !binding.isPartOfComposite && string.IsNullOrEmpty(binding.path) && string.IsNullOrEmpty(binding.groups)) return slot;
            }
            return -1;
        }

        internal static List<KeybindRow> GetKeybindRows()
        {
            var rows = new List<KeybindRow>();
            var actions = InputSystem.actions;
            if (actions != null)
            {
                var move = actions.FindAction("Move", false);
                if (move != null)
                {
                    var bindings = move.bindings.ToArray();
                    foreach (var part in new[] { "Up", "Down", "Left", "Right" })
                        rows.Add(new KeybindRow { Label = "Move " + part, Action = move, BindingIndex = FindBinding(bindings, false, part), GamepadReadOnly = true });
                }
                // Stable action names keep the menu's labels and order independent of the hidden, localized vanilla rows.
                foreach (var entry in new[] { ("Jump", "Jump 1"), ("Jump2", "Jump 2"), ("Dash", "Dash 1"), ("Dash2", "Dash 2"),
                    ("SwapCurrencyDisplay", "Swap HUD mode"), ("QuickReset", "Quick restart") })
                {
                    var action = actions.FindAction(entry.Item1, false);
                    if (action == null) continue;
                    var bindings = action.bindings.ToArray();
                    rows.Add(new KeybindRow { Label = entry.Item2, Action = action,
                        BindingIndex = FindBinding(bindings, false), GamepadIndex = FindBinding(bindings, true) });
                }
            }
            // The chat key lives in the Controls list alongside the InputAction rows (only when the Net module is loaded).
            if (ChatHudType() != null) rows.Add(new KeybindRow { Label = "Chat key", IsChat = true });
            CurrentRows = rows;
            return rows;
        }

        internal static string ChatKeyDisplay()
        {
            string name = ChatKeyName();
            return string.IsNullOrWhiteSpace(name) ? "NONE" : name.ToUpperInvariant();
        }

        /// <summary>Both columns show plain key text from the correct binding's
        /// ToDisplayString() (W/A/S/D/R, ...). The controller column must NOT use
        /// ButtonToGlyphDict: its glyph chars are missing from the panel's TMP font
        /// and draw as empty squares. Anything unset/missing renders as the literal
        /// "NONE", never an empty box.</summary>
        internal static string BindingDisplay(KeybindRow row, bool gamepad = false)
        {
            if (row == null) return "NONE";
            if (row.IsChat) return gamepad ? "NONE" : ChatKeyDisplay();
            if (gamepad && row.GamepadReadOnly) return "LEFT STICK";

            int index = gamepad ? row.GamepadIndex : row.BindingIndex;
            if (row.Action == null || index < 0 || index >= row.Action.bindings.Count) return "NONE";
            var binding = row.Action.bindings[index];
            string path = binding.effectivePath ?? "";
            if (gamepad && (path.StartsWith("<Keyboard>", StringComparison.OrdinalIgnoreCase) || path.StartsWith("<Mouse>", StringComparison.OrdinalIgnoreCase))
                || !gamepad && path.StartsWith("<Gamepad>", StringComparison.OrdinalIgnoreCase)) return "INVALID";
            string display = binding.ToDisplayString();
            if (string.IsNullOrWhiteSpace(display)) return "NONE";
            return display.ToUpperInvariant();
        }

        internal static bool CanRebind(KeybindRow row, bool gamepad)
        {
            if (row == null) return false;
            if (row.IsChat) return !gamepad;
            if (gamepad && row.GamepadReadOnly) return false;
            int index = gamepad ? row.GamepadIndex : row.BindingIndex;
            return row.Action != null && index >= 0 && index < row.Action.bindings.Count;
        }

        private static InputActionRebindingExtensions.RebindingOperation _rebind;

        internal static bool RebindActive => _rebind != null;

        internal static void CancelRebind() => _rebind?.Cancel();

        /// <summary>True when the action behind the row is enabled again (diagnostics).</summary>
        internal static bool ActionEnabled(KeybindRow row) => row != null && row.Action != null && row.Action.enabled;

        /// <summary>onFinished gets (saved, rows swapped with because the new key was already used in that column).</summary>
        internal static bool BeginRebind(KeybindRow row, bool gamepad, Action<bool, List<KeybindRow>> onFinished, Func<InputControl, bool> cancelControl)
        {
            if (_rebind != null || row == null || row.IsChat || !CanRebind(row, gamepad)) return false;
            int target = gamepad ? row.GamepadIndex : row.BindingIndex;
            var action = row.Action;
            bool enabled = action.enabled;
            string oldPath = EffectivePath(row, gamepad);
            // Only the action being rebound must be disabled; keep the UI action map usable.
            action.Disable();
            try
            {
                var operation = action.PerformInteractiveRebinding(target)
                    .WithControlsHavingToMatchPath(gamepad ? "<Gamepad>" : "<Keyboard>")
                    .WithCancelingThrough(gamepad ? "<Gamepad>/start" : "<Keyboard>/escape");
                if (!gamepad) operation.WithControlsHavingToMatchPath("<Mouse>");
                // A nudge of a stick must never bind; the controller column takes buttons and the d-pad only.
                if (gamepad) operation.WithControlsExcluding("<Gamepad>/leftStick").WithControlsExcluding("<Gamepad>/rightStick");
                // A mouse click on the visible Cancel/Back controls is a cancel,
                // even though the same mouse button is an otherwise valid binding.
                if (cancelControl != null) operation.OnPotentialMatch(op =>
                {
                    if (cancelControl(op.selectedControl)) op.Cancel();
                    else op.Complete();
                });
                _rebind = operation;
                void Finish(InputActionRebindingExtensions.RebindingOperation op, bool saved)
                {
                    _rebind = null;
                    try { op.Dispose(); }
                    finally { if (enabled) action.Enable(); }
                    List<KeybindRow> swapped = null;
                    if (saved)
                    {
                        try { swapped = ResolveDuplicates(row, gamepad, oldPath); }
                        catch (Exception ex) { Debug.LogWarning("[RechargeSettings] duplicate check: " + ex.Message); }
                        SaveKeybinds();
                    }
                    onFinished?.Invoke(saved, swapped);
                }
                operation.OnComplete(op => Finish(op, true)).OnCancel(op => Finish(op, false)).Start();
                return true;
            }
            catch (Exception ex)
            {
                _rebind?.Dispose();
                _rebind = null;
                if (enabled) action.Enable();
                Debug.LogWarning("[RechargeSettings] keybind: " + ex.Message);
                return false;
            }
        }

        private static string EffectivePath(KeybindRow row, bool gamepad)
        {
            int index = gamepad ? row.GamepadIndex : row.BindingIndex;
            if (row.Action == null || index < 0 || index >= row.Action.bindings.Count) return null;
            return row.Action.bindings[index].effectivePath;
        }

        /// <summary>If another row in the same column now has the freshly bound path, give it the old binding (a swap).</summary>
        internal static List<KeybindRow> ResolveDuplicates(KeybindRow row, bool gamepad, string oldPath)
        {
            string newPath = EffectivePath(row, gamepad);
            if (string.IsNullOrEmpty(newPath) || string.Equals(newPath, oldPath, StringComparison.OrdinalIgnoreCase)) return null;
            List<KeybindRow> swapped = null;
            foreach (var other in CurrentRows)
            {
                if (other == row || other.IsChat || other.Action == null) continue;
                if (gamepad && other.GamepadReadOnly) continue;
                int index = gamepad ? other.GamepadIndex : other.BindingIndex;
                if (index < 0 || index >= other.Action.bindings.Count) continue;
                if (other.Action == row.Action && index == (gamepad ? row.GamepadIndex : row.BindingIndex)) continue;
                if (!string.Equals(other.Action.bindings[index].effectivePath, newPath, StringComparison.OrdinalIgnoreCase)) continue;
                other.Action.ApplyBindingOverride(index, oldPath ?? "");
                if (swapped == null) swapped = new List<KeybindRow>();
                swapped.Add(other);
            }
            return swapped;
        }

        /// <summary>Clears every binding override on the rows' actions, saves Keybinds.txt and resets the chat key.</summary>
        internal static void ResetAllBindings()
        {
            CancelRebind();
            var done = new HashSet<InputAction>();
            foreach (var row in CurrentRows)
            {
                if (row.IsChat || row.Action == null || !done.Add(row.Action)) continue;
                try { row.Action.RemoveAllBindingOverrides(); }
                catch (Exception ex) { Debug.LogWarning("[RechargeSettings] reset " + row.Action.name + ": " + ex.Message); }
            }
            ApplyChatKey(Key.Enter);
            SaveKeybinds();
        }

        private static void SaveKeybinds()
        {
            try
            {
                PlayerPrefs.Save();
                if (Singleton<PlayerinputBugWorkaround>.Instance != null)
                    Singleton<PlayerinputBugWorkaround>.Instance.refreshPlayerInput();
                string contents = UnityEngine.InputSystem.InputSystem.actions.SaveBindingOverridesAsJson();
                string dir = Application.persistentDataPath;
                string temp = dir + "/tempKeybinds.txt";
                string final = dir + "/Keybinds.txt";
                File.WriteAllText(temp, contents);
                if (File.Exists(final)) File.Replace(temp, final, null);
                else File.Move(temp, final);
            }
            catch (Exception ex) { Debug.LogWarning("[RechargeSettings] keybind save: " + ex); }
        }

        // ---------------- Recharge chat keybind (MpInGameChatHud lives in the Net module) ----------------

        private const string ChatKeyPrefsKey = "MpChatKeyBind";
        private static Type _chatHudType;
        private static Type ChatHudType()
        {
            if (_chatHudType == null)
            {
                foreach (var assembly in AppDomain.CurrentDomain.GetAssemblies())
                {
                    var type = assembly.GetType("MpInGameChatHud", false);
                    if (type != null) { _chatHudType = type; break; }
                }
            }
            return _chatHudType;
        }

        internal static string ChatKeyName()
        {
            var type = ChatHudType();
            if (type != null)
            {
                var property = type.GetProperty("ChatKeyName", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
                if (property != null) return property.GetValue(null, null) as string;
            }
            return PlayerPrefs.GetString(ChatKeyPrefsKey, "Enter");
        }

        internal static void ApplyChatKey(Key key)
        {
            var type = ChatHudType();
            var method = type != null
                ? type.GetMethod("SetChatKey", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic)
                : null;
            if (method != null) method.Invoke(null, new object[] { key });
            else
            {
                PlayerPrefs.SetString(ChatKeyPrefsKey, key.ToString());
                Save();
            }
        }
    }
}
