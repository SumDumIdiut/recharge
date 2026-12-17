using System;
using System.Collections.Generic;
using Recharge.ModApi;
using Recharge.Module.Maps;
using TMPro;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.UI;

internal sealed class PuzzleRainbowMenu : MonoBehaviour
{
    private static bool _enabled;

    private readonly List<TextMeshProUGUI> _visible = new List<TextMeshProUGUI>();
    private readonly Dictionary<TextMeshProUGUI, LabelTint> _painted = new Dictionary<TextMeshProUGUI, LabelTint>();
    private readonly List<TextMeshProUGUI> _released = new List<TextMeshProUGUI>();
    private Transform _start;
    private RectTransform _frame;
    private GameObject _toggle;
    private Sprite _star;

    public static void Install(pauseMenuScript menu)
    {
        if (menu == null || menu.GetComponent<PuzzleRainbowMenu>() != null) return;
        var rainbow = menu.gameObject.AddComponent<PuzzleRainbowMenu>();
        if (SceneManager.GetActiveScene().name == "MainMenu")
        {
            rainbow._start = PauseMenuHelper.MainBit(menu)?.transform.Find("StartGame");
            rainbow._frame = menu.transform.Find("Self promo/DiscordBG") as RectTransform;
        }
    }

    private void LateUpdate()
    {
        if (_start != null)
        {
            bool showToggle = RechargeMapsModule.PuzzleRewardUnlocked && _start.gameObject.activeInHierarchy;
            if (showToggle && _toggle == null && _frame != null) BuildToggle();
            if (_toggle != null && _toggle.activeSelf != showToggle) _toggle.SetActive(showToggle);
        }

        if (!_enabled)
        {
            RestoreLabels();
            return;
        }

        // The layout can hide and create labels while a submenu is open.
        // Use unscaled time so the animation keeps going in the pause menu.
        var rainbow = Color.HSVToRGB(Mathf.Repeat(Time.unscaledTime / 5f, 1f), 0.85f, 1f);
        GetComponentsInChildren(false, _visible);
        foreach (var label in _visible) PaintLabel(label, rainbow);
        foreach (var entry in _painted)
        {
            if (entry.Key != null && entry.Key.isActiveAndEnabled) continue;
            RestoreLabel(entry.Key, entry.Value);
            _released.Add(entry.Key);
        }
        foreach (var label in _released) _painted.Remove(label);
        _released.Clear();
    }

    private void PaintLabel(TextMeshProUGUI label, Color rainbow)
    {
        if (label == null || !label.isActiveAndEnabled) return;
        var current = new TextTint(label);
        var original = _painted.TryGetValue(label, out var previous) ? previous.Restore(current) : current;
        bool orange = original.IsOrange;
        var next = orange ? original.WithRainbow(rainbow) : original;
        next.Apply(label, current);
        if (orange) _painted[label] = new LabelTint(original, next);
        else _painted.Remove(label);
    }

    private void BuildToggle()
    {
        var background = _frame.GetComponent<Image>();
        var canvas = _frame.GetComponentInParent<Canvas>(true)?.rootCanvas;
        if (background == null || canvas == null) return;

        var corners = new Vector3[4];
        _frame.GetWorldCorners(corners);
        var size = (Vector2)(canvas.transform.InverseTransformPoint(corners[2])
            - canvas.transform.InverseTransformPoint(corners[0]));
        if (size.x <= 0f || size.y <= 0f) return;

        try
        {
            _star = PuzzleArt.CreateStar();
            var button = PuzzleMenuButton.Create(canvas.transform, background, _star, "PuzzleRainbowButton", "RainbowStar",
                iconInset: 0.22f);
            _toggle = button.gameObject;
            var rt = (RectTransform)_toggle.transform;
            rt.anchorMin = rt.anchorMax = rt.pivot = Vector2.one;
            rt.anchoredPosition = new Vector2(-8f, -8f);
            rt.sizeDelta = size;
            button.onClick.AddListener(() => _enabled = !_enabled);
        }
        catch (Exception e)
        {
            DestroyToggle();
            _frame = null;
            Debug.LogWarning("[Recharge] Could not add the rainbow button: " + e.Message);
        }
    }

    private void OnDisable()
    {
        if (_toggle != null) _toggle.SetActive(false);
        RestoreLabels();
    }

    private void OnDestroy() => DestroyToggle();

    private void DestroyToggle()
    {
        if (_toggle != null) Destroy(_toggle);
        _toggle = null;
        PuzzleArt.DestroySprite(_star);
        _star = null;
    }

    private void RestoreLabels()
    {
        foreach (var entry in _painted) RestoreLabel(entry.Key, entry.Value);
        _painted.Clear();
    }

    private static void RestoreLabel(TextMeshProUGUI label, LabelTint tint)
    {
        if (label == null) return;
        var current = new TextTint(label);
        tint.Restore(current).Apply(label, current);
    }

    private readonly struct LabelTint
    {
        private readonly TextTint _original, _applied;

        public LabelTint(TextTint original, TextTint applied)
        {
            _original = original;
            _applied = applied;
        }

        // Unity buttons and mods can supply a new tint between frames.
        public TextTint Restore(TextTint current) => new TextTint(
            current.Text == _applied.Text ? _original.Text : current.Text,
            current.Face == _applied.Face ? _original.Face : current.Face,
            current.Renderer == _applied.Renderer ? _original.Renderer : current.Renderer);
    }

    private readonly struct TextTint
    {
        public readonly Color Text, Face, Renderer;

        public TextTint(TextMeshProUGUI label) : this(label.color, label.faceColor, label.canvasRenderer.GetColor()) { }

        public TextTint(Color text, Color face, Color renderer)
        {
            Text = text;
            Face = face;
            Renderer = renderer;
        }

        // Some labels carry their color in the TMP material. Native buttons can
        // also tint their renderer, including green on hover. Respect that state.
        public bool IsOrange => OrangeOrGray(Text) && OrangeOrGray(Face) && OrangeOrGray(Renderer)
            && (IsOrangeTint(Text) || IsOrangeTint(Face) || IsOrangeTint(Renderer));

        private static bool OrangeOrGray(Color color) => IsOrangeTint(color)
            || Mathf.Abs(color.r - color.g) < 0.06f && Mathf.Abs(color.g - color.b) < 0.06f;

        private static bool IsOrangeTint(Color color)
        {
            Color.RGBToHSV(color, out float hue, out float saturation, out _);
            return hue >= 0.035f && hue <= 0.12f && saturation >= 0.6f;
        }

        public TextTint WithRainbow(Color rainbow)
        {
            var combined = Text * Face * Renderer;
            float brightness = Mathf.Max(combined.r, Mathf.Max(combined.g, combined.b));
            return new TextTint(new Color(rainbow.r * brightness, rainbow.g * brightness, rainbow.b * brightness, Text.a),
                new Color(1f, 1f, 1f, Face.a), new Color(1f, 1f, 1f, Renderer.a));
        }

        public void Apply(TextMeshProUGUI label, TextTint current)
        {
            if (Face != current.Face) label.faceColor = Face;
            if (Text != current.Text) label.color = Text;
            if (Renderer != current.Renderer) label.canvasRenderer.SetColor(Renderer);
        }
    }
}
