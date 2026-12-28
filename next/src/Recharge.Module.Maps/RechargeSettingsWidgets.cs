using System;
using TMPro;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.UI;

namespace Recharge.Module.Maps;

/// <summary>Small layout helpers for the Settings panel (plain rects, images and labels).</summary>
internal static class SettingsUi
{
    internal static readonly Color Orange = new Color(1f, 0.55f, 0.15f, 1f);          // same as the Back button
    internal static readonly Color OrangeDim = new Color(0.6f, 0.33f, 0.09f, 1f);
    internal static readonly Color Dim = new Color(1f, 1f, 1f, 0.6f);
    internal static readonly Color Binding = new Color(1f, 0.78f, 0.35f, 1f);
    internal static readonly Color RowBg = new Color(0f, 0f, 0f, 0.18f);

    internal static RectTransform Rect(Transform parent, string name, Vector2 pos, Vector2 size)
    {
        var go = new GameObject(name, typeof(RectTransform));
        go.transform.SetParent(parent, false);
        var rt = (RectTransform)go.transform;
        rt.anchoredPosition = pos;
        rt.sizeDelta = size;
        return rt;
    }

    internal static Image Box(Transform parent, string name, Vector2 pos, Vector2 size, Color color)
    {
        var img = Rect(parent, name, pos, size).gameObject.AddComponent<Image>();
        img.color = color;
        img.raycastTarget = false;
        return img;
    }

    internal static TMP_Text Fit(TMP_Text t, float min)
    {
        t.raycastTarget = false;
        t.enableAutoSizing = true;
        t.fontSizeMin = min;
        t.fontSizeMax = t.fontSize;
        t.textWrappingMode = TextWrappingModes.NoWrap;
        return t;
    }

    internal static void Stretch(RectTransform rt, float l = 0f, float b = 0f, float r = 0f, float t = 0f)
    {
        rt.anchorMin = Vector2.zero;
        rt.anchorMax = Vector2.one;
        rt.offsetMin = new Vector2(l, b);
        rt.offsetMax = new Vector2(-r, -t);
    }

    internal static void Nav(Selectable s, Selectable up, Selectable down, Selectable left, Selectable right)
    {
        if (s == null) return;
        s.navigation = new Navigation
        {
            mode = Navigation.Mode.Explicit,
            selectOnUp = up, selectOnDown = down, selectOnLeft = left, selectOnRight = right,
        };
    }
}

/// <summary>Plain selection highlight: a flat tint on the row while its control is selected or hovered, and keeps selection in view in a scroll list.</summary>
internal sealed class FocusRelay : MonoBehaviour, ISelectHandler, IDeselectHandler, IPointerEnterHandler, IPointerExitHandler
{
    public Image Highlight;
    public Action<bool> OnSelectChanged;
    public ScrollRect Scroll;
    public RectTransform RowRect;
    public float RowHeight;
    private bool _selected, _hover;

    private void Refresh()
    {
        if (Highlight != null) Highlight.color = new Color(1f, 1f, 1f, _selected ? 0.16f : (_hover ? 0.07f : 0f));
    }

    private void OnDisable() { _selected = _hover = false; Refresh(); }

    public void OnSelect(BaseEventData eventData)
    {
        _selected = true;
        Refresh();
        OnSelectChanged?.Invoke(true);
        ScrollIntoView();
    }

    public void OnDeselect(BaseEventData eventData) { _selected = false; Refresh(); OnSelectChanged?.Invoke(false); }
    public void OnPointerEnter(PointerEventData eventData) { _hover = true; Refresh(); }
    public void OnPointerExit(PointerEventData eventData) { _hover = false; Refresh(); }

    private void ScrollIntoView()
    {
        if (Scroll == null || Scroll.content == null || Scroll.viewport == null || RowRect == null) return;
        var content = Scroll.content;
        float top = -RowRect.anchoredPosition.y - RowHeight / 2f, bottom = top + RowHeight;
        float viewH = Scroll.viewport.rect.height;
        float y = content.anchoredPosition.y;
        if (top < y) y = top;
        else if (bottom > y + viewH) y = bottom - viewH;
        y = Mathf.Clamp(y, 0f, Mathf.Max(0f, content.rect.height - viewH));
        Scroll.velocity = Vector2.zero;
        content.anchoredPosition = new Vector2(content.anchoredPosition.x, y);
    }
}

/// <summary>Briefly turns a label white, then back to its colour (marks the two cells of a swapped duplicate binding).</summary>
internal sealed class CellFlash : MonoBehaviour
{
    public TMP_Text Label;
    public Color Normal = SettingsUi.Binding;
    private float _t;

    public void Flash() { _t = 1f; if (Label != null) Label.color = Color.white; }

    private void Update()
    {
        if (_t <= 0f || Label == null) return;
        _t = Mathf.MoveTowards(_t, 0f, Time.unscaledDeltaTime * 1.6f);
        Label.color = Color.Lerp(Normal, Color.white, _t);
    }
}
