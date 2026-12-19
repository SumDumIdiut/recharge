using System;
using System.Collections.Generic;
using System.Globalization;
using System.Reflection;
using Recharge.ModApi;
using TMPro;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.InputSystem;
using UnityEngine.UI;

namespace Recharge.Module.Maps;

/// <summary>Recharge's four settings pages, using the game's own settings and pause-menu state.</summary>
internal static class RechargeSettingsPanel
{
    public static void Install(pauseMenuScript menu)
    {
        var main = PauseMenuHelper.MainBit(menu);
        var settings = PauseMenuHelper.SettingsBit(menu);
        if (main == null || settings == null) return;
        var panel = PauseMenuHelper.GetOrCreatePanel(menu, "RechargeSettingsPanel", "Settings");
        if (panel == null) return;

        var ui = panel.GetComponent<RechargeSettingsPanelUI>();
        if (ui == null)
        {
            var title = panel.transform.Find("Settings")?.GetComponent<TMP_Text>();
            ui = panel.AddComponent<RechargeSettingsPanelUI>();
            ui.Build(title != null ? title.font : TMP_Settings.defaultFontAsset);
        }
        ui.Bind(menu, settings);
        var button = main.transform.Find("Settings");
        if (button != null) PauseMenuHelper.SetButtonAction(button.gameObject, ui.Open);
    }
}

internal sealed class RechargeSettingsPanelUI : MonoBehaviour
{
    private const float PanelWidth = 760f;
    private const float PanelHeight = 570f;
    private const float ContentWidth = 700f;
    private const int ControlsPageSize = 6;
    private static readonly string[] Sections = { "Game", "Audio", "Gameplay", "Controls" };
    private static readonly Color ButtonOrange = new Color(1f, 0.55f, 0.15f, 1f);
    private static readonly Color ButtonGreen = new Color(0.1f, 1f, 0.1f, 1f);
    private static readonly Color RowDim = new Color(1f, 1f, 1f, 0.65f);
    private static readonly Color BindingColor = new Color(1f, 0.78f, 0.35f, 1f);
    private static readonly FieldInfo SettingsOpen = Reflect.FieldOf<pauseMenuScript>("settingsMenuOpen");
    private static readonly FieldInfo FirstSettingsButton = Reflect.FieldOf<pauseMenuScript>("firstButtonSettings");
    private static readonly FieldInfo ControllerMode = Reflect.FieldOf<pauseMenuScript>("isUsingController");
    private static readonly FieldInfo PauseAction = Reflect.FieldOf<pauseMenuScript>("pauseAction");

    private TMP_FontAsset _font;
    private pauseMenuScript _menu;
    private GameObject _nativeSettings;
    private GameObject _nativeFirstButton;
    private bool _ownsFocus;
    private RectTransform _content;
    private TMP_Text _title;
    private Button _backButton;
    private readonly List<Button> _tabs = new List<Button>();
    private readonly List<TMP_Text> _tabLabels = new List<TMP_Text>();
    private readonly List<TMP_Dropdown> _dropdowns = new List<TMP_Dropdown>();
    private GameObject _openFallbackDropdown;
    private int _section;
    private int _controlsPage;
    private Button _prevControls;
    private Button _nextControls;

    private RectTransform _capturePanel;
    private TMP_Text _captureMessage;
    private Button _cancelButton;
    private bool _capturing;
    private bool _chatCapture;
    private bool _closing;
    private int _captureFrame;
    private InputAction _suspendedPause;
    private bool _pauseWasEnabled;
    private int _restorePauseFrame = -1;

    public void Build(TMP_FontAsset font)
    {
        _font = font;
        var root = transform;
        // The native Settings template carries its own layout and scaling. All
        // positions below use one centered coordinate system within the new frame.
        PauseMenuHelper.NormalizePanelLayout(gameObject, 245f, -250f);
        ((RectTransform)root).sizeDelta = new Vector2(PanelWidth, PanelHeight);

        _title = root.Find("Settings")?.GetComponent<TMP_Text>();
        if (_title != null)
        {
            Place(_title.rectTransform, new Vector2(0f, 245f), new Vector2(680f, 48f));
            _title.alignment = TextAlignmentOptions.Center;
            Fit(_title, 36f);
        }

        // Escape and controller Pause go through pauseMenuScript, which also
        // controls the game's paused state and cursor. Back uses its own native close.
        var closer = GetComponent<PanelEscapeCloser>();
        if (closer != null) closer.enabled = false;
        _backButton = closer != null ? closer.CloseButton : null;
        if (_backButton == null)
            _backButton = TextButton(root, "Close", new Vector2(0f, -250f), new Vector2(180f, 44f), "Back", 22f);
        else
        {
            Place((RectTransform)_backButton.transform, new Vector2(0f, -250f), new Vector2(180f, 44f));
            var text = _backButton.GetComponentInChildren<TMP_Text>(true);
            if (text != null)
            {
                if (text.transform != _backButton.transform)
                {
                    text.rectTransform.anchorMin = Vector2.zero;
                    text.rectTransform.anchorMax = Vector2.one;
                    text.rectTransform.offsetMin = text.rectTransform.offsetMax = Vector2.zero;
                }
                text.alignment = TextAlignmentOptions.Center;
                text.color = ButtonOrange;
                Fit(text, 22f);
            }
        }

        const float tabStep = 172f;
        for (int i = 0; i < Sections.Length; i++)
        {
            int index = i;
            var tab = TextButton(root, "Tab" + Sections[i], new Vector2((i - 1.5f) * tabStep, 181f),
                new Vector2(162f, 44f), Sections[i], 20f);
            tab.onClick.AddListener(() => ShowSection(index));
            _tabs.Add(tab);
            _tabLabels.Add(tab.GetComponentInChildren<TMP_Text>(true));
        }
        PanelWidgets.CreateDivider(root, new Vector2(0f, 153f), ContentWidth);
        PanelWidgets.CreateDivider(root, new Vector2(0f, -222f), ContentWidth);
        _content = PanelWidgets.CreateContainer(root, "SettingsContent", new Vector2(0f, -24f), new Vector2(ContentWidth, 340f));

        _capturePanel = PanelWidgets.CreateContainer(root, "KeybindCapture", new Vector2(0f, -20f), new Vector2(ContentWidth, 320f));
        _captureMessage = PanelWidgets.CreateLabel(_capturePanel, _font, new Vector2(0f, 45f), new Vector2(650f, 120f), "", 22f);
        _captureMessage.fontSizeMin = 12f;
        _captureMessage.fontSizeMax = 22f;
        _captureMessage.enableAutoSizing = true;
        _cancelButton = TextButton(_capturePanel, "CancelRebind", new Vector2(0f, -65f), new Vector2(220f, 48f), "Cancel", 22f);
        _cancelButton.onClick.AddListener(CancelCapture);
        _capturePanel.gameObject.SetActive(false);
    }

    public void Bind(pauseMenuScript menu, GameObject settings)
    {
        if (_menu != menu && gameObject.activeSelf) gameObject.SetActive(false);
        _menu = menu;
        _nativeSettings = settings;
        RechargeSettingsBackend.Bind(settings);
        _backButton.onClick = new Button.ButtonClickedEvent();
        _backButton.onClick.AddListener(Back);
    }

    public void Open()
    {
        if (_menu == null || _nativeSettings == null || gameObject.activeSelf) return;
        _closing = false;
        RechargeSettingsBackend.Bind(_nativeSettings);
        gameObject.SetActive(true);
        if (_title != null) Fit(_title, 36f);
        foreach (var label in _tabLabels) Fit(label, 20f);
        var backText = _backButton.GetComponentInChildren<TMP_Text>(true);
        if (backText != null) Fit(backText, 22f);
        _nativeFirstButton = FirstSettingsButton?.GetValue(_menu) as GameObject;
        _ownsFocus = true;
        FirstSettingsButton?.SetValue(_menu, _tabs[_section].gameObject);
        // Let the game set settingsMenuOpen and focus as it normally would. The
        // original controls remain untouched and available to the backend.
        _menu.settingsButtonPressed();
        _nativeSettings.SetActive(false);
        ShowSection(_section);
        SelectForController(_tabs[_section]);
    }

    private void Back()
    {
        if (_capturing) { CancelCapture(); return; }
        var menu = _menu;
        gameObject.SetActive(false);
        if (menu != null) menu.CloseSettingsButtonPressed();
    }

    private void OnDisable()
    {
        _closing = true;
        CloseDropdown();
        CancelCapture();
        RestorePause();
        if (_menu != null && _ownsFocus) FirstSettingsButton?.SetValue(_menu, _nativeFirstButton);
        _nativeFirstButton = null;
        _ownsFocus = false;
    }

    private void Update()
    {
        // A native Pause press can close Settings without clicking our Back button.
        if (_menu == null || (SettingsOpen != null && SettingsOpen.GetValue(_menu) is false))
        {
            gameObject.SetActive(false);
            return;
        }
        if (_restorePauseFrame >= 0 && Time.frameCount >= _restorePauseFrame) RestorePause();
        if (!_capturing || Time.frameCount <= _captureFrame) return;
        var keyboard = Keyboard.current;
        if (keyboard == null) return;
        if (keyboard.escapeKey.wasPressedThisFrame) { CancelCapture(); return; }
        if (!_chatCapture) return;
        foreach (var key in keyboard.allKeys)
        {
            if (!key.wasPressedThisFrame) continue;
            try { RechargeSettingsBackend.ApplyChatKey(key.keyCode); }
            catch (Exception ex) { Debug.LogWarning("[RechargeSettings] chat key: " + ex.Message); }
            finally { FinishCapture(); }
            break;
        }
    }

    private static void Place(RectTransform rect, Vector2 position, Vector2 size)
    {
        rect.anchorMin = rect.anchorMax = rect.pivot = new Vector2(0.5f, 0.5f);
        rect.anchoredPosition = position;
        rect.sizeDelta = size;
    }

    private static void Fit(TMP_Text text, float size)
    {
        if (text == null) return;
        text.fontSize = text.fontSizeMax = size;
        text.textWrappingMode = TextWrappingModes.NoWrap;
        PanelWidgets.FitLabel(text);
    }

    private Button TextButton(Transform parent, string name, Vector2 pos, Vector2 size, string label, float fontSize)
    {
        var go = PanelWidgets.CreateButton(parent, _font, name, pos, size, label, fontSize,
            ButtonOrange, TextAlignmentOptions.Center, showBackground: false, hoverBackgroundColor: Color.clear);
        var button = go.GetComponent<Button>();
        var text = go.GetComponentInChildren<TMP_Text>(true);
        Fit(text, fontSize);
        var trigger = go.GetComponent<EventTrigger>();
        var enter = new EventTrigger.Entry { eventID = EventTriggerType.PointerEnter };
        enter.callback.AddListener(_ => { if (button.interactable) text.color = ButtonGreen; });
        trigger.triggers.Add(enter);
        var exit = new EventTrigger.Entry { eventID = EventTriggerType.PointerExit };
        exit.callback.AddListener(_ => text.color = ButtonColor(button));
        trigger.triggers.Add(exit);
        return button;
    }

    private Color ButtonColor(Button button)
    {
        if (!button.interactable) return RowDim;
        return _tabs.IndexOf(button) == _section ? ButtonGreen : ButtonOrange;
    }

    private void SelectForController(Button button)
    {
        if (button != null && EventSystem.current != null && _menu != null && ControllerMode?.GetValue(_menu) is true)
            EventSystem.current.SetSelectedGameObject(button.gameObject);
    }

    private void ShowSection(int index)
    {
        if (_capturing || index < 0 || index >= Sections.Length) return;
        _section = index;
        for (int i = 0; i < _tabs.Count; i++) _tabLabels[i].color = ButtonColor(_tabs[i]);
        if (_menu != null && _ownsFocus) FirstSettingsButton?.SetValue(_menu, _tabs[index].gameObject);
        ClearContent();
        switch (Sections[index])
        {
            case "Game": BuildGameSection(); break;
            case "Audio": BuildAudioSection(); break;
            case "Gameplay": BuildGameplaySection(); break;
            case "Controls": BuildControlsSection(); break;
        }
    }

    private void ClearContent()
    {
        CloseDropdown();
        _dropdowns.Clear();
        for (int i = _content.childCount - 1; i >= 0; i--)
        {
            var child = _content.GetChild(i).gameObject;
            child.SetActive(false);
            Destroy(child);
        }
    }

    private void CloseDropdown()
    {
        foreach (var dropdown in _dropdowns)
            if (dropdown != null && dropdown.IsExpanded) dropdown.Hide();
        var open = _openFallbackDropdown;
        _openFallbackDropdown = null;
        if (open != null && open.transform.Find("List")?.gameObject.activeSelf == true)
            open.transform.Find("Header")?.GetComponent<Button>()?.onClick.Invoke();
    }

    // ---------------- Game / Audio / Gameplay ----------------

    private void BuildGameSection()
    {
        var fullscreen = RechargeSettingsBackend.FullscreenOptions();
        LabeledDropdown(112f, "Window size", "fullscreenDropdown", fullscreen, RechargeSettingsBackend.ReadFullscreenIndex(fullscreen),
            index => RechargeSettingsBackend.ApplyFullscreen(index, fullscreen));

        var fps = RechargeSettingsBackend.FpsOptions();
        var fpsRow = PanelWidgets.CreateContainer(_content, "FpsRow", Vector2.zero, Vector2.zero);
        var fpsLabel = RowLabel(fpsRow, 38f, "FPS limit");
        var fpsDropdown = Dropdown(fpsRow, 38f, "FPS", fps, RechargeSettingsBackend.ReadFpsIndex(fps),
            index => RechargeSettingsBackend.ApplyFps(index, fps), false);
        var fpsHint = Label(fpsRow, new Vector2(158f, 38f), new Vector2(265f, 38f), "Disabled by V-sync", 16f, RowDim);
        void SetVsync(bool on)
        {
            if (on) CloseDropdown();
            if (fpsDropdown != null) fpsDropdown.SetActive(!on);
            fpsHint.gameObject.SetActive(on);
            fpsLabel.color = on ? RowDim : Color.white;
        }
        bool vsync = RechargeSettingsBackend.ReadVsync();
        SetVsync(vsync);
        LabeledToggle(-36f, "V-sync", vsync, on => { RechargeSettingsBackend.ApplyVsync(on); SetVsync(on); });

        var language = RechargeSettingsBackend.LanguageOptions();
        LabeledDropdown(-110f, "Language", "languageDropdown", language, RechargeSettingsBackend.ReadLanguageIndex(language),
            index => RechargeSettingsBackend.ApplyLanguage(index, language), true);
    }

    private void BuildAudioSection()
    {
        float sfx = RechargeSettingsBackend.ReadSfxVolume();
        float music = RechargeSettingsBackend.ReadMusicVolume();
        LabeledSlider(112f, "SFX volume", 0f, 1f, sfx,
            value => { sfx = value; RechargeSettingsBackend.ApplyVolumes(sfx, music); }, PercentText);
        LabeledSlider(38f, "Music volume", 0f, 1f, music,
            value => { music = value; RechargeSettingsBackend.ApplyVolumes(sfx, music); }, PercentText);
    }

    private void BuildGameplaySection()
    {
        LabeledToggle(112f, "Visualise inputs", RechargeSettingsBackend.ReadInputVis(), RechargeSettingsBackend.ApplyInputVis);
        LabeledSlider(38f, "Clone hide radius", 0f, 3f, RechargeSettingsBackend.ReadCloneSliderValue(),
            RechargeSettingsBackend.ApplyCloneRadius, value => (value / 3f).ToString("0.00", CultureInfo.InvariantCulture));
    }

    private static string PercentText(float value) => Mathf.RoundToInt(value * 100f) + "%";

    private TMP_Text Label(Transform parent, Vector2 pos, Vector2 size, string text, float fontSize, Color color, TextAlignmentOptions alignment = TextAlignmentOptions.Center)
    {
        var label = PanelWidgets.CreateLabel(parent, _font, pos, size, text, fontSize, color, alignment);
        label.raycastTarget = false;
        Fit(label, fontSize);
        return label;
    }

    private TMP_Text RowLabel(Transform parent, float y, string text) =>
        Label(parent, new Vector2(-175f, y), new Vector2(300f, 40f), text, 19f, Color.white, TextAlignmentOptions.MidlineLeft);

    private void LabeledDropdown(float y, string label, string fieldName, IList<string> options, int index, Action<int> onChanged, bool openUp = false)
    {
        RowLabel(_content, y, label);
        Dropdown(_content, y, fieldName, options, index, onChanged, openUp);
    }

    private GameObject Dropdown(Transform parent, float y, string fieldName, IList<string> options, int index, Action<int> onChanged, bool openUp)
    {
        var source = RechargeSettingsBackend.DropdownTemplate(fieldName);
        if (source != null)
        {
            // Instantiate the real Unity control instead of rebuilding its popup.
            // Change the cloned listener only: the source continues to drive vanilla SettingsScript.
            var native = Instantiate(source, parent, false);
            var go = native.gameObject;
            go.SetActive(false);
            go.name = fieldName;
            go.transform.localScale = Vector3.one;
            Place((RectTransform)go.transform, new Vector2(158f, y), new Vector2(265f, 40f));
            ModLabel.StripLocalizers(go);
            native.onValueChanged = new TMP_Dropdown.DropdownEvent();
            native.MultiSelect = false;
            native.alphaFadeSpeed = 0f;
            native.ClearOptions();
            native.AddOptions(new List<string>(options));
            native.SetValueWithoutNotify(Mathf.Clamp(index, 0, options.Count - 1));
            native.RefreshShownValue();

            // The language list opens upwards; all lists stay within the settings frame.
            var template = native.template;
            template.anchorMin = new Vector2(0f, openUp ? 1f : 0f);
            template.anchorMax = new Vector2(1f, openUp ? 1f : 0f);
            template.pivot = new Vector2(0.5f, openUp ? 0f : 1f);
            template.anchoredPosition = new Vector2(0f, openUp ? 3f : -3f);
            template.sizeDelta = new Vector2(0f, Mathf.Min(4, options.Count) * 38f + 10f);
            var item = native.itemText.GetComponentInParent<Toggle>(true);
            if (item != null)
            {
                var rect = (RectTransform)item.transform;
                rect.anchorMin = new Vector2(rect.anchorMin.x, 0.5f);
                rect.anchorMax = new Vector2(rect.anchorMax.x, 0.5f);
                rect.sizeDelta = new Vector2(rect.sizeDelta.x, 38f);
            }
            DropdownText(native.captionText, 18f);
            DropdownText(native.itemText, 17f);
            if (native.captionText != null && native.captionText.transform.parent == go.transform)
            {
                var caption = native.captionText.rectTransform;
                caption.anchorMin = Vector2.zero;
                caption.anchorMax = Vector2.one;
                caption.offsetMin = new Vector2(10f, 4f);
                caption.offsetMax = new Vector2(-30f, -4f);
            }
            if (native.targetGraphic != null) native.targetGraphic.raycastTarget = true;
            native.onValueChanged.AddListener(value => onChanged?.Invoke(value));
            native.interactable = true;
            native.enabled = true;
            template.gameObject.SetActive(false);
            go.SetActive(true);
            _dropdowns.Add(native);
            return go;
        }

        // A missing native template (e.g. after a game update) can still use the
        // existing mod API widget rather than removing the setting entirely.
        Debug.LogWarning("[RechargeSettings] no native dropdown template for " + fieldName);
        GameObject dropdown = null;
        dropdown = PanelWidgets.CreateDropdown(parent, _font, new Vector2(158f, y), new Vector2(265f, 40f), options, index,
            onChanged, opened =>
            {
                if (opened)
                {
                    if (_openFallbackDropdown != dropdown) CloseDropdown();
                    _openFallbackDropdown = dropdown;
                }
                else if (_openFallbackDropdown == dropdown) _openFallbackDropdown = null;
            });
        return dropdown;
    }

    private static void DropdownText(TMP_Text label, float maxSize)
    {
        if (label == null) return;
        label.enableAutoSizing = true;
        label.fontSizeMin = 10f;
        label.fontSizeMax = maxSize;
        label.textWrappingMode = TextWrappingModes.NoWrap;
        label.raycastTarget = false;
    }

    private void LabeledToggle(float y, string label, bool value, Action<bool> onChanged)
    {
        RowLabel(_content, y, label);
        var toggle = PanelWidgets.CreateToggle(_content, _font, new Vector2(269f, y), "", value, onChanged);
        Place((RectTransform)toggle.transform, new Vector2(269f, y), new Vector2(42f, 42f));
        var box = toggle.transform.Find("Background") as RectTransform;
        if (box != null) Place(box, Vector2.zero, new Vector2(32f, 32f));
    }

    private void LabeledSlider(float y, string label, float min, float max, float value, Action<float> onChanged, Func<float, string> format)
    {
        RowLabel(_content, y, label);
        var slider = PanelWidgets.CreateSlider(_content, _font, new Vector2(115f, y), new Vector2(180f, 28f), min, max, value, onChanged, out var valueLabel);
        // The shared SliderRow has a nonzero default width. Center anchoring the
        // readout fixes the handle overlap independently of that width or its pivot.
        if (valueLabel != null)
        {
            Place(valueLabel.rectTransform, new Vector2(150f, 0f), new Vector2(70f, 40f));
            valueLabel.alignment = TextAlignmentOptions.MidlineRight;
            void Refresh(float next) { valueLabel.text = format(next); Fit(valueLabel, 17f); }
            slider.onValueChanged.AddListener(Refresh);
            Refresh(slider.value);
        }
    }

    // ---------------- Controls ----------------

    private void BuildControlsSection()
    {
        var rows = RechargeSettingsBackend.GetKeybindRows();
        int pages = Mathf.Max(1, Mathf.CeilToInt(rows.Count / (float)ControlsPageSize));
        _controlsPage = Mathf.Clamp(_controlsPage, 0, pages - 1);
        Label(_content, new Vector2(-220f, 145f), new Vector2(210f, 30f), "Action", 16f, RowDim, TextAlignmentOptions.MidlineLeft);
        Label(_content, new Vector2(8f, 145f), new Vector2(208f, 30f), "Keyboard", 16f, ButtonOrange);
        Label(_content, new Vector2(220f, 145f), new Vector2(208f, 30f), "Controller", 16f, ButtonOrange);
        PanelWidgets.CreateDivider(_content, new Vector2(0f, 125f), 650f);

        int start = _controlsPage * ControlsPageSize;
        int end = Mathf.Min(start + ControlsPageSize, rows.Count);
        for (int i = start; i < end; i++)
        {
            var row = rows[i];
            float y = 100f - (i - start) * 41f;
            Label(_content, new Vector2(-220f, y), new Vector2(210f, 36f), row.Label, 16f, Color.white, TextAlignmentOptions.MidlineLeft);
            BindingCell(row, false, y, i);
            BindingCell(row, true, y, i);
            PanelWidgets.CreateDivider(_content, new Vector2(0f, y - 20.5f), 650f, new Color(1f, 1f, 1f, 0.08f));
        }

        _prevControls = TextButton(_content, "PrevControlsPage", new Vector2(-174f, -157f), new Vector2(140f, 36f), "< Prev", 16f);
        _nextControls = TextButton(_content, "NextControlsPage", new Vector2(174f, -157f), new Vector2(140f, 36f), "Next >", 16f);
        _prevControls.interactable = _controlsPage > 0;
        _nextControls.interactable = _controlsPage < pages - 1;
        _prevControls.GetComponentInChildren<TMP_Text>(true).color = ButtonColor(_prevControls);
        _nextControls.GetComponentInChildren<TMP_Text>(true).color = ButtonColor(_nextControls);
        Label(_content, new Vector2(0f, -157f), new Vector2(130f, 36f), "Page " + (_controlsPage + 1) + " / " + pages, 16f, Color.white);
        _prevControls.onClick.AddListener(() => ChangeControlsPage(-1));
        _nextControls.onClick.AddListener(() => ChangeControlsPage(1));
    }

    private void BindingCell(RechargeSettingsBackend.KeybindRow row, bool gamepad, float y, int index)
    {
        float center = gamepad ? 220f : 8f;
        bool available = RechargeSettingsBackend.CanRebind(row, gamepad);
        Label(_content, new Vector2(center - 47f, y), new Vector2(100f, 36f),
            available ? RechargeSettingsBackend.BindingDisplay(row, gamepad) : "-", 15f, available ? BindingColor : RowDim);
        if (!available) return;
        var button = TextButton(_content, (gamepad ? "PadRebind" : "KbRebind") + index,
            new Vector2(center + 53f, y), new Vector2(97f, 36f), "Rebind", 15f);
        button.onClick.AddListener(() => BeginCapture(row, gamepad));
    }

    private void ChangeControlsPage(int delta)
    {
        _controlsPage += delta;
        ShowSection(3);
        var button = delta > 0 ? _nextControls : _prevControls;
        SelectForController(button != null && button.interactable ? button : _tabs[3]);
    }

    private void BeginCapture(RechargeSettingsBackend.KeybindRow row, bool gamepad)
    {
        if (_capturing || !RechargeSettingsBackend.CanRebind(row, gamepad)) return;
        CloseDropdown();
        SuspendPause();
        _capturing = true;
        _chatCapture = row.IsChat;
        _captureFrame = Time.frameCount;
        _content.gameObject.SetActive(false);
        foreach (var tab in _tabs) tab.interactable = false;
        _captureMessage.text = row.Label + "\n" + (gamepad ? "Move a stick or press a button\nEsc or Start cancels" : "Press " + (row.IsChat ? "a keyboard key" : "a key or mouse button") + "\nEsc cancels");
        _capturePanel.gameObject.SetActive(true);
        // A controller Submit must be captured as a possible binding, not click Cancel.
        EventSystem.current?.SetSelectedGameObject(null);
        if (!row.IsChat && !RechargeSettingsBackend.BeginRebind(row, gamepad, FinishCapture, gamepad ? null : IsCancelClick)) FinishCapture();
    }

    private bool IsCancelClick(InputControl control)
    {
        var mouse = Mouse.current;
        if (mouse == null || control != mouse.leftButton) return false;
        var canvas = GetComponentInParent<Canvas>();
        var camera = canvas != null && canvas.renderMode != RenderMode.ScreenSpaceOverlay ? canvas.worldCamera : null;
        var point = mouse.position.ReadValue();
        return RectTransformUtility.RectangleContainsScreenPoint((RectTransform)_cancelButton.transform, point, camera)
            || RectTransformUtility.RectangleContainsScreenPoint((RectTransform)_backButton.transform, point, camera);
    }

    private void CancelCapture()
    {
        if (!_capturing) return;
        if (!_chatCapture) RechargeSettingsBackend.CancelRebind();
        if (_capturing) FinishCapture();
    }

    private void FinishCapture()
    {
        _capturing = _chatCapture = false;
        _suspendedPause?.Disable();
        _restorePauseFrame = Time.frameCount + 2;
        if (_capturePanel != null) _capturePanel.gameObject.SetActive(false);
        foreach (var tab in _tabs) if (tab != null) tab.interactable = true;
        if (_content != null) _content.gameObject.SetActive(true);
        if (_closing || !isActiveAndEnabled) return;
        ShowSection(3);
        SelectForController(_tabs[3]);
    }

    private void SuspendPause()
    {
        _restorePauseFrame = -1;
        if (_suspendedPause != null) return;
        _suspendedPause = PauseAction?.GetValue(_menu) as InputAction;
        if (_suspendedPause == null) return;
        _pauseWasEnabled = _suspendedPause.enabled;
        _suspendedPause.Disable();
    }

    private void RestorePause()
    {
        if (_suspendedPause != null && _pauseWasEnabled) _suspendedPause.Enable();
        _suspendedPause = null;
        _restorePauseFrame = -1;
    }
}
