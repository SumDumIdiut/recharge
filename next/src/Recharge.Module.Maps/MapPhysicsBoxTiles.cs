using System;
using System.Collections.Generic;
using System.IO;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Recharge.Module.Maps;

// Every painted box is one rigidbody. Cover its occupied cells with solid
// rectangles, leaving empty cells free, and draw the same connected art as Amp.
internal static class MapPhysicsBoxTiles
{
    private static readonly Dictionary<int, Sprite> Sprites = new Dictionary<int, Sprite>();
    private static bool _loaded;

    internal static HashSet<Vector2Int> Read(JToken token, int width, int height)
    {
        var cells = new HashSet<Vector2Int>();
        if (token is JArray tiles)
            foreach (var tile in tiles)
                if (tile is JArray pair && pair.Count == 2 && pair[0].Type == JTokenType.Integer && pair[1].Type == JTokenType.Integer)
                {
                    double x = pair[0].Value<double>(), y = pair[1].Value<double>();
                    if (x >= 0 && x < width && y >= 0 && y < height) cells.Add(new Vector2Int((int)x, (int)y));
                }
        if (cells.Count == 0)
            for (int y = 0; y < height; y++) for (int x = 0; x < width; x++) cells.Add(new Vector2Int(x, y));
        return cells;
    }

    internal static List<RectInt> Rectangles(HashSet<Vector2Int> cells, int width, int height)
    {
        var remaining = new HashSet<Vector2Int>(cells);
        var rects = new List<RectInt>();
        for (int y = 0; y < height; y++) for (int x = 0; x < width; x++)
        {
            if (!remaining.Contains(new Vector2Int(x, y))) continue;
            int w = 1;
            while (remaining.Contains(new Vector2Int(x + w, y))) w++;
            int h = 1;
            while (y + h < height)
            {
                bool full = true;
                for (int col = 0; col < w; col++) if (!remaining.Contains(new Vector2Int(x + col, y + h))) { full = false; break; }
                if (!full) break;
                h++;
            }
            rects.Add(new RectInt(x, y, w, h));
            for (int row = 0; row < h; row++) for (int col = 0; col < w; col++) remaining.Remove(new Vector2Int(x + col, y + row));
        }
        return rects;
    }

    internal static int Mask(HashSet<Vector2Int> cells, Vector2Int at)
    {
        bool Has(int x, int y) => cells.Contains(at + new Vector2Int(x, y));
        bool n = Has(0, 1), e = Has(1, 0), s = Has(0, -1), w = Has(-1, 0);
        return (n ? 1 : 0) | (e ? 2 : 0) | (s ? 4 : 0) | (w ? 8 : 0)
            | (n && e && Has(1, 1) ? 16 : 0) | (e && s && Has(1, -1) ? 32 : 0)
            | (s && w && Has(-1, -1) ? 64 : 0) | (w && n && Has(-1, 1) ? 128 : 0);
    }

    internal static Sprite Art(int mask)
    {
        if (!_loaded) Load();
        return Sprites.TryGetValue(mask, out var sprite) ? sprite : null;
    }

    private static void Load()
    {
        _loaded = true;
        var assembly = typeof(MapPhysicsBoxTiles).Assembly;
        try
        {
            using var index = new StreamReader(assembly.GetManifestResourceStream("Recharge.Module.Maps.BoxTileMasks"));
            var text = index.ReadToEnd();
            int start = text.IndexOf('['), end = text.LastIndexOf(']');
            var masks = JArray.Parse(text.Substring(start, end - start + 1));
            using var png = assembly.GetManifestResourceStream("Recharge.Module.Maps.BoxTiles.png");
            using var bytes = new MemoryStream();
            png.CopyTo(bytes);
            var texture = new Texture2D(2, 2, TextureFormat.RGBA32, false);
            if (!ImageConversion.LoadImage(texture, bytes.ToArray())) throw new InvalidOperationException("invalid physics box tiles");
            texture.filterMode = FilterMode.Point;
            texture.wrapMode = TextureWrapMode.Clamp;
            for (int i = 0; i < masks.Count; i++)
                Sprites[masks[i].Value<int>()] = Sprite.Create(texture, new Rect((i % 8) * 32, texture.height - (i / 8 + 1) * 32, 32, 32), new Vector2(0.5f, 0.5f), 1f, 0, SpriteMeshType.FullRect);
        }
        catch (Exception e) { Debug.LogWarning("[RechargeMaps] physics box tiles: " + e.Message); }
    }
}
