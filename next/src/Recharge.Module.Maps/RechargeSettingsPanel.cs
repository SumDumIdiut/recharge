using System;
using System.Collections.Generic;
using System.Reflection;
using Recharge.ModApi;
using TMPro;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.InputSystem;
using UnityEngine.UI;

namespace Recharge.Module.Maps;

/// <summary>Recharge's in-game Settings: a General / Audio / Controls sidebar, using the game's own settings and pause-menu state.</summary>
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
    private const float RowH = 50f;
    private const float ControlRight = 237f; // row-local x of the controls' right edge (rows are centred at x=75)
    private const float CtlRowH = 30f;
    private const float CtlViewTop = 104f, CtlViewH = 270f;
    private const string ResetLabel = "Reset to defaults";
    private static readonly string[] SectionNames = { "General", "Audio", "Controls" };
    private static readonly Color ButtonOrange = SettingsUi.Orange;
    private static readonly FieldInfo SettingsOpen = Reflect.FieldOf<pauseMenuScript>("settingsMenuOpen");
    private static readonly FieldInfo FirstSettingsButton = Reflect.FieldOf<pauseMenuScript>("firstButtonSettings");
    private static readonly FieldInfo ControllerMode = Reflect.FieldOf<pauseMenuScript>("isUsingController");
    private static readonly FieldInfo PauseAction = Reflect.FieldOf<pauseMenuScript>("pauseAction");

    private TMP_FontAsset _font;
    private pauseMenuScript _menu;
    private GameObject _nativeSettings;
    private GameObject _nativeFirstButton;
    private bool _ownsFocus;
    private bool _built;
    private bool _closing;
    private RectTransform _root;
    private TMP_Text _title;
    private Button _backButton;

    private readonly Button[] _sideBtn = new Button[3];
    private readonly TMP_Text[] _sideText = new TMP_Text[3];
    private readonly GameObject[] _sections = new GameObject[3];
    private int _section;

    // General
    private Toggle _fullscreen, _inputVis;
    private RectTransform _frameSlot, _langSlot;
    private Selectable _frameSel, _langSel;
    private Slider _clone;
    private TMP_Text _cloneText;
    private List<string> _fsOptions, _fpsOptions, _langOptions, _frameChoices;
    private readonly List<TMP_Dropdown> _dropdowns = new List<TMP_Dropdown>();
    private GameObject _openFallbackDropdown;

    // Audio
    private Slider _music, _sfx;
    private TMP_Text _musicText, _sfxText;

    // Controls
    private ScrollRect _scroll;
    private RectTransform _controlsContent;
    private Button _resetBtn;
    private TMP_Text _resetText;
    private float _resetArm;
    private readonly List<RowUi> _rows = new List<RowUi>();

    // Rebinding
    private bool _capturing;
    private bool _chatCapture;
    private int _captureFrame;
    private int _rebindEndFrame = -10;
    private RowUi _capRow;
    private bool _capPad;
    private InputAction _suspendedPause;
    private bool _pauseWasEnabled;
    private int _restorePauseFrame = -1;

    private sealed class RowUi
    {
        internal RechargeSettingsBackend.KeybindRow Row;
        internal RectTransform Rect;
        internal Button KbBtn, PadBtn;
        internal TMP_Text KbText, PadText;
        internal CellFlash KbFlash, PadFlash;
    }

    // ------------------------------------------------------------------ build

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
            _backButton = BackButton(root);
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

        _root = SettingsUi.Rect(root, "SettingsRoot", new Vector2(0f, 6f), new Vector2(700f, 500f));
        BuildSidebar();
        _sections[0] = BuildGeneral();
        _sections[1] = BuildAudio();
        _sections[2] = BuildControlsShell();
        PanelWidgets.CreateDivider(root, new Vector2(0f, -222f), 700f);
        _built = true;
        ShowSection(0);
    }

    private Button BackButton(Transform parent)
    {
        var go = PanelWidgets.CreateButton(parent, _font, "Close", new Vector2(0f, -250f), new Vector2(180f, 44f), "Back", 22f,
            ButtonOrange, TextAlignmentOptions.Center, showBackground: false, hoverBackgroundColor: Color.clear);
        Fit(go.GetComponentInChildren<TMP_Text>(true), 22f);
        return go.GetComponent<Button>();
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
        var backText = _backButton.GetComponentInChildren<TMP_Text>(true);
        if (backText != null) Fit(backText, 22f);
        _nativeFirstButton = FirstSettingsButton?.GetValue(_menu) as GameObject;
        _ownsFocus = true;
        FirstSettingsButton?.SetValue(_menu, _sideBtn[_section].gameObject);
        // Let the game set settingsMenuOpen and focus as it normally would. The
        // original controls remain untouched and available to the backend.
        _menu.settingsButtonPressed();
        _nativeSettings.SetActive(false);
        RefreshAll();
        ShowSection(_section);
        _resetArm = 0f;
        _resetText.text = ResetLabel;
        SelectForController(_sideBtn[_section]);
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
        if (_resetArm > 0f)
        {
            _resetArm -= Time.unscaledDeltaTime;
            if (_resetArm <= 0f) _resetText.text = ResetLabel;
        }

        // Gamepad B goes back, except while a rebind is waiting (B is a bindable button) or on the frame one ended.
        var pad = Gamepad.current;
        if (pad != null && pad.buttonEast.wasPressedThisFrame && !_capturing && Time.frameCount != _rebindEndFrame
            && Time.frameCount > _captureFrame) { Back(); return; }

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
            finally { FinishCapture(true, null); }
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

    private void SelectForController(Selectable target)
    {
        if (target != null && EventSystem.current != null && _menu != null && ControllerMode?.GetValue(_menu) is true)
            EventSystem.current.SetSelectedGameObject(target.gameObject);
    }

    // ------------------------------------------------------------------ layout

    private void BuildSidebar()
    {
        SettingsUi.Box(_root, "Sidebar", new Vector2(-254f, 1f), new Vector2(128f, 326f), new Color(0f, 0f, 0f, 0.22f));
        for (int i = 0; i < 3; i++)
        {
            int idx = i;
            var go = PanelWidgets.CreateButton(_root, _font, "Side" + SectionNames[i], new Vector2(-254f, 122f - i * 52f),
                new Vector2(116f, 44f), SectionNames[i], 20f, SettingsUi.Orange, TextAlignmentOptions.Center,
                showBackground: false, hoverBackgroundColor: Color.clear);
            var btn = go.GetComponent<Button>();
            btn.transition = Selectable.Transition.None;
            var hi = SettingsUi.Box(go.transform, "Highlight", Vector2.zero, new Vector2(116f, 44f), new Color(1f, 1f, 1f, 0f));
            hi.transform.SetAsFirstSibling();
            var relay = go.AddComponent<FocusRelay>();
            relay.Highlight = hi;
            relay.OnSelectChanged = sel => { if (sel) ShowSection(idx); };
            btn.onClick.AddListener(() => ShowSection(idx));
            _sideBtn[i] = btn;
            _sideText[i] = go.transform.Find("Text (TMP)").GetComponent<TMP_Text>();
        }
    }

    private RectTransform NewSection(string name, string note)
    {
        var sec = SettingsUi.Rect(_root, "Section" + name, Vector2.zero, new Vector2(700f, 500f));
        PanelWidgets.CreateLabel(sec, _font, new Vector2(-48f, 152f), new Vector2(240f, 28f), name, 24f, Color.white, TextAlignmentOptions.MidlineLeft);
        SettingsUi.Fit(PanelWidgets.CreateLabel(sec, _font, new Vector2(182f, 152f), new Vector2(280f, 20f), note, 11f, SettingsUi.Dim, TextAlignmentOptions.MidlineRight), 8f);
        PanelWidgets.CreateDivider(sec, new Vector2(75f, 132f), 494f);
        return sec;
    }

    /// <summary>A row: dim background, label + one-line hint on the left; the control goes on the right.</summary>
    private Image NewRow(Transform parent, float y, string label, string hint, float labelWidth, out RectTransform row)
    {
        row = SettingsUi.Rect(parent, "Row", new Vector2(75f, y), new Vector2(494f, RowH));
        SettingsUi.Box(row, "Bg", Vector2.zero, new Vector2(494f, RowH - 4f), SettingsUi.RowBg);
        var hi = SettingsUi.Box(row, "Highlight", Vector2.zero, new Vector2(494f, RowH - 4f), new Color(1f, 1f, 1f, 0f));
        SettingsUi.Fit(PanelWidgets.CreateLabel(row, _font, new Vector2(-232f + labelWidth / 2f, 9f), new Vector2(labelWidth, 22f), label, 18f, Color.white, TextAlignmentOptions.MidlineLeft), 12f);
        SettingsUi.Fit(PanelWidgets.CreateLabel(row, _font, new Vector2(-232f + labelWidth / 2f, -11f), new Vector2(labelWidth, 18f), hint, 11f, SettingsUi.Dim, TextAlignmentOptions.MidlineLeft), 8f);
        return hi;
    }

    private static void Relay(Image highlight, Selectable s)
    {
        var relay = s.gameObject.AddComponent<FocusRelay>();
        relay.Highlight = highlight;
    }

    private Toggle NewToggle(RectTransform row, Action<bool> onChanged)
    {
        var toggle = PanelWidgets.CreateToggle(row, _font, new Vector2(ControlRight - 26f, 0f), "", false, onChanged);
        ((RectTransform)toggle.transform).sizeDelta = new Vector2(26f, 30f);
        var label = toggle.transform.Find("Label");
        if (label != null) label.gameObject.SetActive(false);
        toggle.transition = Selectable.Transition.None;
        return toggle;
    }

    private Slider NewSlider(RectTransform row, Action<float> onChanged, out TMP_Text readout)
    {
        var slider = PanelWidgets.CreateSlider(row, _font, new Vector2(90f, 0f), new Vector2(170f, 24f), 0f, 20f, 0f, onChanged, out var built);
        slider.wholeNumbers = true;
        built.gameObject.SetActive(false);
        readout = PanelWidgets.CreateLabel(row, _font, new Vector2(ControlRight - 24f, 0f), new Vector2(48f, 24f), "", 14f, SettingsUi.Orange, TextAlignmentOptions.MidlineRight);
        SettingsUi.Fit(readout, 9f);
        slider.transition = Selectable.Transition.None;
        return slider;
    }

    // ---- General ----

    private GameObject BuildGeneral()
    {
        var sec = NewSection("General", "Changes apply instantly and are saved");
        float y = 100f;

        var hi = NewRow(sec, y, "Fullscreen", "Fill the whole screen.", 250f, out var row);
        _fullscreen = NewToggle(row, on => RechargeSettingsBackend.ApplyFullscreen(on ? 0 : 1, _fsOptions));
        Relay(hi, _fullscreen);

        y -= 54f;
        NewRow(sec, y, "Frame rate", "V-sync follows your monitor.", 200f, out row);
        _frameSlot = row;

        y -= 54f;
        NewRow(sec, y, "Language", "Language of the game text.", 200f, out row);
        _langSlot = row;

        y -= 54f;
        hi = NewRow(sec, y, "Show inputs", "Show your key presses on screen.", 250f, out row);
        _inputVis = NewToggle(row, RechargeSettingsBackend.ApplyInputVis);
        Relay(hi, _inputVis);

        y -= 54f;
        hi = NewRow(sec, y, "Clone hide radius", "Fade clones that get close.", 200f, out row);
        _clone = NewSlider(row, v =>
        {
            _cloneText.text = CloneText(v);
            // Storage stays CloneFadeArea = slider/3; the bar is the 0..1 scalar in 20 steps.
            RechargeSettingsBackend.ApplyCloneRadius(v / 20f * 3f);
        }, out _cloneText);
        Relay(hi, _clone);
        return sec.gameObject;
    }

    private static string CloneText(float v) => v <= 0f ? "Off" : Mathf.RoundToInt(v * 5f) + "%";

    // ---- Audio ----

    private GameObject BuildAudio()
    {
        var sec = NewSection("Audio", "Changes apply instantly and are saved");
        var hi = NewRow(sec, 100f, "Music", "Volume of the soundtrack.", 200f, out var row);
        _music = NewSlider(row, v =>
        {
            _musicText.text = Mathf.RoundToInt(v * 5f) + "%";
            RechargeSettingsBackend.ApplyVolumes(_sfx.value / 20f, v / 20f);
        }, out _musicText);
        Relay(hi, _music);

        hi = NewRow(sec, 46f, "Sound effects", "Volume of jumps, dashes and menus.", 200f, out row);
        _sfx = NewSlider(row, v =>
        {
            _sfxText.text = Mathf.RoundToInt(v * 5f) + "%";
            RechargeSettingsBackend.ApplyVolumes(v / 20f, _music.value / 20f);
        }, out _sfxText);
        Relay(hi, _sfx);
        return sec.gameObject;
    }

    // ---- Dropdowns (the game's own TMP_Dropdown, cloned) ----

    /// <summary>(Re)creates one dropdown in its row so it shows the current value; returns the selectable to navigate to.</summary>
    private Selectable MakeDropdown(RectTransform slot, string fieldName, IList<string> options, int index, Action<int> onChanged)
    {
        var old = slot.Find("Dropdown");
        if (old != null) { old.gameObject.SetActive(false); Destroy(old.gameObject); }
        _dropdowns.RemoveAll(d => d == null || d.transform.parent == slot);
        var hi = slot.Find("Highlight").GetComponent<Image>();
        var size = new Vector2(190f, 32f);
        var pos = new Vector2(ControlRight - 95f, 0f);

        var source = RechargeSettingsBackend.DropdownTemplate(fieldName);
        if (source != null)
        {
            // Instantiate the real Unity control instead of rebuilding its popup.
            // Change the cloned listener only: the source continues to drive vanilla SettingsScript.
            var native = Instantiate(source, slot, false);
            var go = native.gameObject;
            go.SetActive(false);
            go.name = "Dropdown";
            go.transform.localScale = Vector3.one;
            Place((RectTransform)go.transform, pos, size);
            ModLabel.StripLocalizers(go);
            native.onValueChanged = new TMP_Dropdown.DropdownEvent();
            native.MultiSelect = false;
            native.alphaFadeSpeed = 0f;
            native.ClearOptions();
            native.AddOptions(new List<string>(options));
            native.SetValueWithoutNotify(Mathf.Clamp(index, 0, options.Count - 1));
            native.RefreshShownValue();

            // All lists open downwards and stay within the settings frame.
            var template = native.template;
            template.anchorMin = new Vector2(0f, 0f);
            template.anchorMax = new Vector2(1f, 0f);
            template.pivot = new Vector2(0.5f, 1f);
            template.anchoredPosition = new Vector2(0f, -3f);
            template.sizeDelta = new Vector2(0f, Mathf.Min(4, options.Count) * 34f + 10f);
            var item = native.itemText.GetComponentInParent<Toggle>(true);
            if (item != null)
            {
                var rect = (RectTransform)item.transform;
                rect.anchorMin = new Vector2(rect.anchorMin.x, 0.5f);
                rect.anchorMax = new Vector2(rect.anchorMax.x, 0.5f);
                rect.sizeDelta = new Vector2(rect.sizeDelta.x, 34f);
            }
            DropdownText(native.captionText, 17f);
            DropdownText(native.itemText, 16f);
            if (native.captionText != null && native.captionText.transform.parent == go.transform)
            {
                var caption = native.captionText.rectTransform;
                caption.anchorMin = Vector2.zero;
                caption.anchorMax = Vector2.one;
                caption.offsetMin = new Vector2(10f, 3f);
                caption.offsetMax = new Vector2(-28f, -3f);
            }
            if (native.targetGraphic != null) native.targetGraphic.raycastTarget = true;
            // The game's FPS dropdown carries its own small title label; the row already has one.
            foreach (var extra in go.GetComponentsInChildren<TMP_Text>(true))
                if (extra != native.captionText && extra != native.itemText && !extra.transform.IsChildOf(template))
                    extra.gameObject.SetActive(false);
            native.onValueChanged.AddListener(value => onChanged?.Invoke(value));
            native.interactable = true;
            native.enabled = true;
            template.gameObject.SetActive(false);
            go.SetActive(true);
            go.AddComponent<FocusRelay>().Highlight = hi;
            _dropdowns.Add(native);
            return native;
        }

        // A missing native template (e.g. after a game update) can still use the
        // existing mod API widget rather than removing the setting entirely.
        Debug.LogWarning("[RechargeSettings] no native dropdown template for " + fieldName);
        GameObject dropdown = null;
        dropdown = PanelWidgets.CreateDropdown(slot, _font, pos, size, options, index,
            onChanged, opened =>
            {
                if (opened)
                {
                    if (_openFallbackDropdown != dropdown) CloseDropdown();
                    _openFallbackDropdown = dropdown;
                }
                else if (_openFallbackDropdown == dropdown) _openFallbackDropdown = null;
            });
        var header = dropdown.transform.Find("Header").GetComponent<Button>();
        header.gameObject.AddComponent<FocusRelay>().Highlight = hi;
        return header;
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

    private void CloseDropdown()
    {
        foreach (var dropdown in _dropdowns)
            if (dropdown != null && dropdown.IsExpanded) dropdown.Hide();
        var open = _openFallbackDropdown;
        _openFallbackDropdown = null;
        if (open != null && open.transform.Find("List")?.gameObject.activeSelf == true)
            open.transform.Find("Header")?.GetComponent<Button>()?.onClick.Invoke();
    }

    // ---- Controls (one scrolling list: Action / Keyboard / Controller) ----

    private GameObject BuildControlsShell()
    {
        var sec = NewSection("Controls", "Click a key to rebind it");
        PanelWidgets.CreateLabel(sec, _font, new Vector2(-107f, 116f), new Vector2(120f, 16f), "Action", 12f, SettingsUi.Dim, TextAlignmentOptions.MidlineLeft);
        PanelWidgets.CreateLabel(sec, _font, new Vector2(51f, 116f), new Vector2(160f, 16f), "Keyboard", 12f, SettingsUi.Orange);
        PanelWidgets.CreateLabel(sec, _font, new Vector2(221f, 116f), new Vector2(160f, 16f), "Controller", 12f, SettingsUi.Orange);

        var view = SettingsUi.Rect(sec, "Viewport", new Vector2(71f, CtlViewTop - CtlViewH / 2f - 2f), new Vector2(486f, CtlViewH));
        view.gameObject.AddComponent<Image>().color = new Color(1f, 1f, 1f, 0f);
        view.gameObject.AddComponent<RectMask2D>();
        var content = SettingsUi.Rect(view, "Content", Vector2.zero, new Vector2(0f, CtlRowH));
        content.anchorMin = new Vector2(0f, 1f); content.anchorMax = new Vector2(1f, 1f); content.pivot = new Vector2(0.5f, 1f);
        content.anchoredPosition = Vector2.zero;
        _controlsContent = content;

        var sbRt = SettingsUi.Rect(sec, "Scrollbar", new Vector2(320f, CtlViewTop - CtlViewH / 2f - 2f), new Vector2(6f, CtlViewH));
        sbRt.gameObject.AddComponent<Image>().color = new Color(1f, 1f, 1f, 0.1f);
        var sb = sbRt.gameObject.AddComponent<Scrollbar>();
        sb.direction = Scrollbar.Direction.BottomToTop;
        sb.transition = Selectable.Transition.None;
        sb.navigation = new Navigation { mode = Navigation.Mode.None };
        var slide = SettingsUi.Rect(sbRt, "Sliding Area", Vector2.zero, Vector2.zero);
        SettingsUi.Stretch(slide);
        var handle = SettingsUi.Rect(slide, "Handle", Vector2.zero, Vector2.zero);
        SettingsUi.Stretch(handle);
        var handleImg = handle.gameObject.AddComponent<Image>();
        handleImg.color = SettingsUi.Orange;
        sb.handleRect = handle; sb.targetGraphic = handleImg;

        _scroll = view.gameObject.AddComponent<ScrollRect>();
        _scroll.viewport = view; _scroll.content = content;
        _scroll.horizontal = false; _scroll.vertical = true;
        _scroll.movementType = ScrollRect.MovementType.Clamped;
        _scroll.scrollSensitivity = 22f;
        _scroll.verticalScrollbar = sb;
        _scroll.verticalScrollbarVisibility = ScrollRect.ScrollbarVisibility.Permanent;

        var rb = PanelWidgets.CreateButton(sec, _font, "Reset", new Vector2(215f, -198f), new Vector2(190f, 28f), ResetLabel, 15f,
            SettingsUi.Orange, TextAlignmentOptions.Center, showBackground: true);
        _resetBtn = rb.GetComponent<Button>();
        _resetBtn.transition = Selectable.Transition.None;
        _resetText = rb.transform.Find("Text (TMP)").GetComponent<TMP_Text>();
        var hi = SettingsUi.Box(rb.transform, "Highlight", Vector2.zero, new Vector2(190f, 28f), new Color(1f, 1f, 1f, 0f));
        hi.transform.SetAsFirstSibling();
        rb.AddComponent<FocusRelay>().Highlight = hi;
        _resetBtn.onClick.AddListener(OnResetClicked);
        return sec.gameObject;
    }

    private void OnResetClicked()
    {
        if (_resetArm <= 0f)
        {
            _resetArm = 3f;
            _resetText.text = "Click again to confirm";
            return;
        }
        _resetArm = 0f;
        _resetText.text = ResetLabel;
        CancelCapture();
        RechargeSettingsBackend.ResetAllBindings();
        BuildControlsRows();
        WireNav();
    }

    private void BuildControlsRows()
    {
        for (int i = _controlsContent.childCount - 1; i >= 0; i--)
        {
            var child = _controlsContent.GetChild(i).gameObject;
            child.SetActive(false);
            Destroy(child);
        }
        _rows.Clear();
        var rows = RechargeSettingsBackend.GetKeybindRows();
        _controlsContent.sizeDelta = new Vector2(0f, Mathf.Max(CtlRowH, rows.Count * CtlRowH));
        _controlsContent.anchoredPosition = Vector2.zero;
        for (int i = 0; i < rows.Count; i++) _rows.Add(MakeControlRow(rows[i], i));
    }

    private RowUi MakeControlRow(RechargeSettingsBackend.KeybindRow row, int i)
    {
        var ui = new RowUi { Row = row };
        var rt = SettingsUi.Rect(_controlsContent, "Row" + i, Vector2.zero, new Vector2(486f, CtlRowH));
        rt.anchorMin = rt.anchorMax = new Vector2(0.5f, 1f);
        rt.anchoredPosition = new Vector2(0f, -(i * CtlRowH + CtlRowH / 2f));
        ui.Rect = rt;
        SettingsUi.Box(rt, "Bg", Vector2.zero, new Vector2(486f, CtlRowH - 3f), i % 2 == 0 ? SettingsUi.RowBg : new Color(0f, 0f, 0f, 0.1f));
        var hi = SettingsUi.Box(rt, "Highlight", Vector2.zero, new Vector2(486f, CtlRowH - 3f), new Color(1f, 1f, 1f, 0f));
        SettingsUi.Fit(PanelWidgets.CreateLabel(rt, _font, new Vector2(-173f, 0f), new Vector2(130f, 24f), row.Label, 15f, Color.white, TextAlignmentOptions.MidlineLeft), 10f);

        if (RechargeSettingsBackend.CanRebind(row, false)) MakeCell(rt, hi, ui, false, -20f);
        else MakeStaticCell(rt, "NONE", -20f);
        if (row.IsChat) MakeStaticCell(rt, "-", 150f);
        else if (row.GamepadReadOnly) MakeStaticCell(rt, RechargeSettingsBackend.BindingDisplay(row, true), 150f);
        else if (RechargeSettingsBackend.CanRebind(row, true)) MakeCell(rt, hi, ui, true, 150f);
        else MakeStaticCell(rt, "NONE", 150f);
        return ui;
    }

    private void MakeStaticCell(RectTransform row, string text, float x)
    {
        SettingsUi.Fit(PanelWidgets.CreateLabel(row, _font, new Vector2(x, 0f), new Vector2(160f, 24f), text, 13f, SettingsUi.Dim), 8f);
    }

    private void MakeCell(RectTransform row, Image rowHighlight, RowUi ui, bool pad, float x)
    {
        var go = PanelWidgets.CreateButton(row, _font, pad ? "PadCell" : "KbCell", new Vector2(x, 0f), new Vector2(160f, 24f),
            RechargeSettingsBackend.BindingDisplay(ui.Row, pad), 13f, SettingsUi.Binding);
        var btn = go.GetComponent<Button>();
        btn.transition = Selectable.Transition.None;
        var text = go.transform.Find("Text (TMP)").GetComponent<TMP_Text>();
        text.enableAutoSizing = true; text.fontSizeMin = 7f; text.fontSizeMax = 13f;
        text.textWrappingMode = TextWrappingModes.Normal;
        var flash = go.AddComponent<CellFlash>();
        flash.Label = text;
        var relay = go.AddComponent<FocusRelay>();
        relay.Highlight = rowHighlight; relay.Scroll = _scroll; relay.RowRect = ui.Rect; relay.RowHeight = CtlRowH;
        btn.onClick.AddListener(() => StartRebind(ui, pad));
        if (pad) { ui.PadBtn = btn; ui.PadText = text; ui.PadFlash = flash; }
        else { ui.KbBtn = btn; ui.KbText = text; ui.KbFlash = flash; }
    }

    // ------------------------------------------------------------------ navigation

    private Selectable FirstOf(int section)
    {
        switch (section)
        {
            case 0: return _fullscreen;
            case 1: return _music;
            default: return _rows.Count > 0 && _rows[0].KbBtn != null ? (Selectable)_rows[0].KbBtn : _resetBtn;
        }
    }

    private void WireNav()
    {
        for (int i = 0; i < 3; i++)
            SettingsUi.Nav(_sideBtn[i], i > 0 ? _sideBtn[i - 1] : null, i < 2 ? _sideBtn[i + 1] : null, null, FirstOf(i));

        // General order: fullscreen, frame rate, language, show inputs, clone slider. Sliders keep left/right free
        // so the arrows change their value; the sidebar is one Up away from the first row (or Left on the others).
        var g = new List<Selectable> { _fullscreen, _frameSel, _langSel, _inputVis, _clone };
        var side = _sideBtn[0];
        for (int i = 0; i < g.Count; i++)
        {
            bool slider = g[i] is Slider;
            SettingsUi.Nav(g[i], i > 0 ? g[i - 1] : side, i < g.Count - 1 ? g[i + 1] : null, slider ? null : side, null);
        }
        SettingsUi.Nav(_music, _sideBtn[1], _sfx, null, null);
        SettingsUi.Nav(_sfx, _music, null, null, null);

        side = _sideBtn[2];
        for (int i = 0; i < _rows.Count; i++)
        {
            var r = _rows[i];
            Selectable upKb = null, downKb = null, upPad = null, downPad = null;
            for (int j = i - 1; j >= 0 && upKb == null; j--) upKb = _rows[j].KbBtn;
            for (int j = i + 1; j < _rows.Count && downKb == null; j++) downKb = _rows[j].KbBtn;
            for (int j = i - 1; j >= 0 && upPad == null; j--) upPad = _rows[j].PadBtn;
            for (int j = i + 1; j < _rows.Count && downPad == null; j++) downPad = _rows[j].PadBtn;
            SettingsUi.Nav(r.KbBtn, upKb != null ? upKb : side, downKb != null ? downKb : _resetBtn, side, r.PadBtn);
            if (r.PadBtn != null)
                SettingsUi.Nav(r.PadBtn, upPad != null ? upPad : (Selectable)r.KbBtn, downPad != null ? downPad : _resetBtn, r.KbBtn, null);
        }
        Selectable lastKb = side;
        for (int i = _rows.Count - 1; i >= 0 && lastKb == side; i--) if (_rows[i].KbBtn != null) lastKb = _rows[i].KbBtn;
        SettingsUi.Nav(_resetBtn, lastKb, null, side, null);
    }

    // ------------------------------------------------------------------ state

    private void RefreshAll()
    {
        _fsOptions = RechargeSettingsBackend.FullscreenOptions();
        _fpsOptions = RechargeSettingsBackend.FpsOptions();
        _langOptions = RechargeSettingsBackend.LanguageOptions();
        _frameChoices = RechargeSettingsBackend.FrameRateChoices(_fpsOptions);

        _fullscreen.SetIsOnWithoutNotify(RechargeSettingsBackend.ReadFullscreenIndex(_fsOptions) == 0);
        _inputVis.SetIsOnWithoutNotify(RechargeSettingsBackend.ReadInputVis());
        _frameSel = MakeDropdown(_frameSlot, "FPS", _frameChoices, RechargeSettingsBackend.ReadFrameRateChoice(_fpsOptions),
            i => RechargeSettingsBackend.ApplyFrameRateChoice(i, _fpsOptions));
        _langSel = MakeDropdown(_langSlot, "languageDropdown", _langOptions, RechargeSettingsBackend.ReadLanguageIndex(_langOptions),
            i => RechargeSettingsBackend.ApplyLanguage(i, _langOptions));

        float scalar = Mathf.Clamp01(RechargeSettingsBackend.ReadCloneSliderValue() / 3f);
        _clone.SetValueWithoutNotify(Mathf.Round(scalar * 20f));
        _cloneText.text = CloneText(_clone.value);
        _music.SetValueWithoutNotify(Mathf.Round(RechargeSettingsBackend.ReadMusicVolume() * 20f));
        _musicText.text = Mathf.RoundToInt(_music.value * 5f) + "%";
        _sfx.SetValueWithoutNotify(Mathf.Round(RechargeSettingsBackend.ReadSfxVolume() * 20f));
        _sfxText.text = Mathf.RoundToInt(_sfx.value * 5f) + "%";

        BuildControlsRows();
        WireNav();
    }

    private void ShowSection(int index)
    {
        if (index < 0 || index >= 3 || !_built) return;
        if (_capturing) CancelCapture();
        bool changed = _section != index;
        _section = index;
        CloseDropdown();
        for (int i = 0; i < 3; i++)
        {
            if (_sections[i] != null) _sections[i].SetActive(i == index);
            _sideText[i].color = i == index ? SettingsUi.Orange : SettingsUi.OrangeDim;
        }
        if (_menu != null && _ownsFocus) FirstSettingsButton?.SetValue(_menu, _sideBtn[index].gameObject);
        if (changed && index == 2 && _controlsContent != null) _controlsContent.anchoredPosition = Vector2.zero;
    }

    // ------------------------------------------------------------------ rebinding

    private const string WaitKeyText = "Press a key... (Esc cancels)";
    private const string WaitButtonText = "Press a button... (Esc/Start)";

    private void StartRebind(RowUi ui, bool pad)
    {
        if (_capturing) CancelCapture();
        if (!RechargeSettingsBackend.CanRebind(ui.Row, pad)) return;
        CloseDropdown();
        SuspendPause();
        _capturing = true;
        _chatCapture = ui.Row.IsChat;
        _capRow = ui;
        _capPad = pad;
        _captureFrame = Time.frameCount;
        var text = pad ? ui.PadText : ui.KbText;
        if (text != null) text.text = pad ? WaitButtonText : WaitKeyText;
        // A controller Submit must be captured as a possible binding, not click the cell again.
        EventSystem.current?.SetSelectedGameObject(null);
        if (!ui.Row.IsChat && !RechargeSettingsBackend.BeginRebind(ui.Row, pad, (saved, swapped) => FinishCapture(saved, swapped), pad ? null : IsCancelClick))
            FinishCapture(false, null);
    }

    /// <summary>A mouse click on any button of this panel cancels a keyboard rebind instead of binding the mouse button.</summary>
    private bool IsCancelClick(InputControl control)
    {
        var mouse = Mouse.current;
        if (mouse == null || control != mouse.leftButton) return false;
        var canvas = GetComponentInParent<Canvas>();
        var camera = canvas != null && canvas.renderMode != RenderMode.ScreenSpaceOverlay ? canvas.worldCamera : null;
        var point = mouse.position.ReadValue();
        foreach (var button in GetComponentsInChildren<Button>(false))
            if (RectTransformUtility.RectangleContainsScreenPoint((RectTransform)button.transform, point, camera)) return true;
        return false;
    }

    private void CancelCapture()
    {
        if (!_capturing) return;
        if (!_chatCapture) RechargeSettingsBackend.CancelRebind();
        if (_capturing) FinishCapture(false, null);
    }

    private void FinishCapture(bool saved, List<RechargeSettingsBackend.KeybindRow> swapped)
    {
        if (!_capturing) return;
        _capturing = _chatCapture = false;
        _rebindEndFrame = Time.frameCount;
        _suspendedPause?.Disable();
        _restorePauseFrame = Time.frameCount + 2;
        var ui = _capRow;
        bool pad = _capPad;
        _capRow = null;
        if (ui != null)
        {
            RefreshCell(ui, pad);
            if (saved && swapped != null)
            {
                var own = pad ? ui.PadFlash : ui.KbFlash;
                if (own != null) own.Flash();
            }
        }
        if (swapped != null)
            foreach (var other in swapped)
                foreach (var r in _rows)
                {
                    if (r.Row != other) continue;
                    RefreshCell(r, pad);
                    var f = pad ? r.PadFlash : r.KbFlash;
                    if (f != null) f.Flash();
                }
        if (_closing || !isActiveAndEnabled || ui == null) return;
        var cell = pad ? ui.PadBtn : ui.KbBtn;
        SelectForController(cell != null ? (Selectable)cell : _sideBtn[2]);
    }

    private void RefreshCell(RowUi ui, bool pad)
    {
        var text = pad ? ui.PadText : ui.KbText;
        if (text != null) text.text = RechargeSettingsBackend.BindingDisplay(ui.Row, pad);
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
