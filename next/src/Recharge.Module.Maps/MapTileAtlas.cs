using System;
using System.IO;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Recharge.Module.Maps;

// Amplifier's connectors name pixels in the editor's untrimmed atlas.
// Use that same art, independent of how Unity has packed the live sprites.
internal static class MapTileAtlas
{
    private static JObject _index;
    private static Color32[] _pixels;
    private static int _width, _height;
    private static bool _loaded;

    private static void Load()
    {
        if (_loaded) return;
        _loaded = true;
        var assembly = typeof(MapTileAtlas).Assembly;
        Texture2D texture = null;
        try
        {
            using var index = new StreamReader(assembly.GetManifestResourceStream("Recharge.Module.Maps.EditorAtlasIndex"));
            var text = index.ReadToEnd();
            int start = text.IndexOf('{');
            _index = JObject.Parse(text.Substring(start, text.LastIndexOf('}') - start + 1));
            using var png = assembly.GetManifestResourceStream("Recharge.Module.Maps.EditorAtlas.png");
            using var bytes = new MemoryStream();
            png.CopyTo(bytes);
            texture = new Texture2D(2, 2, TextureFormat.RGBA32, false);
            if (!ImageConversion.LoadImage(texture, bytes.ToArray())) throw new InvalidOperationException("invalid editor atlas");
            _width = texture.width;
            _height = texture.height;
            _pixels = texture.GetPixels32();
        }
        catch (Exception e) { Debug.LogWarning("[RechargeMaps] couldn't read the editor tile atlas: " + e.Message); }
        finally { if (texture != null) UnityEngine.Object.Destroy(texture); }
    }

    public static Color32[] Pixels(string name, out int w, out int h)
    {
        w = h = 0;
        Load();
        if (_pixels == null || name == null || _index?[name] is not JArray rect || rect.Count != 4) return null;
        int x = rect[0].Value<int>(), y = rect[1].Value<int>();
        w = rect[2].Value<int>(); h = rect[3].Value<int>();
        if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > _width || y + h > _height) return null;
        var result = new Color32[w * h];
        // The index counts from the top; Unity's texture rows count from the bottom.
        for (int row = 0; row < h; row++)
            Array.Copy(_pixels, (_height - y - h + row) * _width + x, result, row * w, w);
        return result;
    }
}
