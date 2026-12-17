using UnityEngine;
using UnityEngine.UI;

internal static class PuzzleMenuButton
{
    public static Button Create(Transform parent, Image frame, Sprite artwork, string name, string iconName,
        float iconInset = 0.1f)
    {
        var go = new GameObject(name, typeof(RectTransform), typeof(Image), typeof(Button));
        go.SetActive(false);
        go.layer = frame.gameObject.layer;
        var rect = (RectTransform)go.transform;
        rect.SetParent(parent, false);

        var image = go.GetComponent<Image>();
        image.sprite = frame.overrideSprite;
        image.color = frame.color;
        image.type = frame.type;
        image.pixelsPerUnitMultiplier = frame.pixelsPerUnitMultiplier;

        var icon = new GameObject(iconName, typeof(RectTransform), typeof(Image));
        icon.layer = go.layer;
        var iconRect = (RectTransform)icon.transform;
        iconRect.SetParent(rect, false);
        iconRect.anchorMin = Vector2.one * iconInset;
        iconRect.anchorMax = Vector2.one - iconRect.anchorMin;
        iconRect.offsetMin = iconRect.offsetMax = Vector2.zero;
        var iconImage = icon.GetComponent<Image>();
        iconImage.sprite = artwork;
        iconImage.preserveAspect = true;
        iconImage.raycastTarget = false;

        var button = go.GetComponent<Button>();
        button.targetGraphic = image;
        button.transition = Selectable.Transition.None;
        return button;
    }
}
