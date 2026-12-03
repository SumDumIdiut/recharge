using UnityEngine;

namespace Recharge.Module.Maps;

// A translucent coloured panel drawn where a trigger or node zone sits, so map makers can see their zones in-game.
internal static class ZonePanel
{
    private static Sprite _white;
    public static Sprite White()
    {
        if (_white != null) return _white;
        var tex = new Texture2D(1, 1, TextureFormat.RGBA32, false);
        tex.SetPixel(0, 0, Color.white);
        tex.Apply();
        _white = Sprite.Create(tex, new Rect(0, 0, 1, 1), new Vector2(0.5f, 0.5f), 1f, 0, SpriteMeshType.FullRect);
        return _white;
    }

    public static Color Hex(string h, Color fallback)
    {
        if (string.IsNullOrEmpty(h)) return fallback;
        h = h.TrimStart('#');
        if (h.Length < 6) return fallback;
        try
        {
            return new Color(System.Convert.ToInt32(h.Substring(0, 2), 16) / 255f,
                             System.Convert.ToInt32(h.Substring(2, 2), 16) / 255f,
                             System.Convert.ToInt32(h.Substring(4, 2), 16) / 255f);
        }
        catch { return fallback; }
    }

    // A w x h unit panel centred on go, drawn above the level.
    public static void Add(GameObject go, Color color, float w, float h, float alpha = 0.28f)
    {
        var art = new GameObject("ZoneView");
        art.transform.SetParent(go.transform, false);
        art.transform.localPosition = Vector3.zero;
        art.transform.localScale = new Vector3(w, h, 1f);
        var sr = art.AddComponent<SpriteRenderer>();
        sr.sprite = White();
        color.a = alpha;
        sr.color = color;
        sr.sortingOrder = 500;
    }
}
