using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Newtonsoft.Json;
using Recharge.ModApi;
using UnityEngine;

namespace Recharge.Module.Maps;

// The app runs outside Unity. Export a representative frame of each native
// object from the installed game, including each sprite's offset, scale and
// rotation. This cache belongs to the local game, never to a map or upload.
internal static class MapNativeArt
{
    private const string CacheFile = "native-objects-v1.json";
    private static readonly string[] Decorations = { "battery", "piston", "pistonBroken1", "pistonBroken2", "flywheel", "machinery" };

    public static void Export()
    {
        try
        {
            var path = Path.Combine(MapPaths.TexturesDir, CacheFile);
            if (File.Exists(path)) return;
            var art = new Dictionary<string, object[]>();
            foreach (var variant in new[] { "dash", "jump", "full" })
            {
                var drop = MapNativeObjects.OrbSource(variant);
                if (drop == null) continue;
                // Use the charged orb renderers, even if the source is disabled
                // by the player's unlocks or belongs to an inactive area.
                var renderers = Reflect.GetField<SpriteRenderer[]>(drop, "srs");
                Capture(art, variant, drop.transform, renderers);
            }
            var teleporter = MapNativeObjects.TeleporterSource();
            if (teleporter != null)
                Capture(art, "teleporter", teleporter.transform, teleporter.GetComponentsInChildren<SpriteRenderer>(true)
                    .Where(r => r.transform == teleporter.transform || r.name == "GroundBlock" || r.name == "Checkpoint"));
            foreach (var variant in Decorations)
            {
                var source = MapNativeObjects.DecorationSource(variant);
                if (source != null) Capture(art, variant, source, source.GetComponentsInChildren<SpriteRenderer>(true));
            }
            if (art.Count != 3 + 1 + Decorations.Length)
            {
                Debug.LogWarning("[RechargeMaps] native editor art incomplete (" + art.Count + " objects); will retry on next world load");
                return;
            }
            Directory.CreateDirectory(MapPaths.TexturesDir);
            var temp = path + ".tmp";
            File.WriteAllText(temp, JsonConvert.SerializeObject(art, Formatting.None));
            File.Move(temp, path);
            Debug.Log("[RechargeMaps] exported native editor art for " + art.Count + " objects");
        }
        catch (Exception e) { Debug.LogWarning("[RechargeMaps] native editor art export: " + e.Message); }
    }

    private static void Capture(Dictionary<string, object[]> art, string variant, Transform root, IEnumerable<SpriteRenderer> renderers)
    {
        var parts = new List<object>();
        foreach (var renderer in renderers.Where(r => r != null && r.sprite != null)
            .OrderBy(r => SortingLayer.GetLayerValueFromID(r.sortingLayerID)).ThenBy(r => r.sortingOrder).ThenByDescending(r => r.transform.position.z))
        {
            try
            {
                var sprite = renderer.sprite;
                var bytes = RealAssetPalette.ExtractSpritePng(sprite);
                if (bytes == null || bytes.Length == 0) continue;
                var local = sprite.bounds.center;
                if (renderer.flipX) local.x = -local.x;
                if (renderer.flipY) local.y = -local.y;
                var offset = renderer.transform.TransformPoint(local) - root.position;
                var scale = renderer.transform.lossyScale;
                var color = renderer.color;
                parts.Add(new
                {
                    image = "data:image/png;base64," + Convert.ToBase64String(bytes),
                    x = offset.x, y = offset.y,
                    width = Mathf.Abs(sprite.bounds.size.x * scale.x), height = Mathf.Abs(sprite.bounds.size.y * scale.y),
                    rotation = renderer.transform.eulerAngles.z,
                    flipX = renderer.flipX != (scale.x < 0f), flipY = renderer.flipY != (scale.y < 0f),
                    color = new[] { color.r, color.g, color.b, color.a > 0f ? color.a : 1f },
                });
            }
            catch (Exception e) { Debug.LogWarning("[RechargeMaps] native editor sprite '" + variant + "': " + e.Message); }
        }
        if (parts.Count > 0) art[variant] = parts.ToArray();
    }
}
