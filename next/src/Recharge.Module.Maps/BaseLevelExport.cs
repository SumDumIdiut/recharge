using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using UnityEngine;
using UnityEngine.Tilemaps;

namespace Recharge.Module.Maps;

// Dev tool: dump the live base-game level's tilemaps to a file the new Amplifier editor can load as the
// read-only backdrop behind overlay maps (which store only their edits, not the base geometry).
//
// Run it with a PRISTINE base scene — load a custom (pocket) map, whose edits never touch the real
// tilemaps — by dropping an empty "export-basemap.txt" beside autoplay.txt. The output is written to
// <maps>/basemap-v2.json in this editor's own foreign shape ({ overlay, mats, tileLayers:[{tilemap,names,runs}] }),
// so core/foreign.ts loads it with no new parser. One run per flag; the flag is deleted after.
internal static class BaseLevelExport
{
    public static void MaybeRun(MapWorld world)
    {
        string flag;
        try { flag = Path.Combine(MapPaths.MapsDir, "export-basemap.txt"); } catch { return; }
        if (!File.Exists(flag)) return;
        try { File.Delete(flag); } catch { /* best effort; a stale flag just re-exports next load */ }
        try { Run(world); }
        catch (Exception e) { Debug.LogError("[RechargeMaps] base-level export failed: " + e); }
    }

    private static void Run(MapWorld world)
    {
        var started = Time.realtimeSinceStartup;
        // Pick the live world's copy of each tilemap (highest scene rank), skipping the map's own and title-scene copies.
        var best = new Dictionary<string, (Tilemap tm, int rank)>();
        foreach (var tm in Resources.FindObjectsOfTypeAll<Tilemap>())
        {
            if (tm == null || !tm.gameObject.scene.IsValid() || MapWorld.IsMapObject(tm.transform)) continue;
            var key = tm.gameObject.name == "new awesome nikki ground" ? "ground" : tm.gameObject.name;
            var rank = MapWorld.SceneRank(tm.transform);
            if (!best.TryGetValue(key, out var cur) || rank > cur.rank) best[key] = (tm, rank);
        }

        // Shared matrix table: identity is always index 0 so an untransformed tile needs no lookup.
        var mats = new List<float[]> { new[] { 1f, 0f, 0f, 1f } };
        var matIndex = new Dictionary<string, int> { [MatKey(1f, 0f, 0f, 1f)] = 0 };

        var layers = new JArray();
        int totalCells = 0;
        foreach (var kv in best.OrderBy(k => k.Key, StringComparer.Ordinal))
        {
            var layer = ExportLayer(kv.Key, kv.Value.tm, mats, matIndex, out int cells);
            if (layer != null) { layers.Add(layer); totalCells += cells; }
        }

        var matsJson = new JArray();
        foreach (var m in mats) matsJson.Add(new JArray(m[0], m[1], m[2], m[3]));

        // The base scene's own placeable objects (springs/checkpoints/signs) so the overlay's
        // clone/hide edits have visible targets. The reference tilemap gives the shared Grid the
        // tile runs used, so object cells line up with the tiles.
        var refTm = best.TryGetValue("ground", out var g) ? g.tm : best.Values.Select(v => v.tm).FirstOrDefault();
        var objects = ExportObjects(refTm);

        var doc = new JObject
        {
            ["formatVersion"] = 1,
            ["name"] = "base game",
            ["overlay"] = true,
            ["source"] = "base-level-export",
            ["mats"] = matsJson,
            ["tileLayers"] = layers,
            ["groups"] = new JArray(new JObject { ["objects"] = objects }),
        };
        // The forest moss has its own 64-unit grid. Its cell coordinates are
        // relative to a different origin than the 32-unit ground grid.
        if (refTm != null && best.TryGetValue("moss", out var moss))
        {
            var origin = moss.tm.CellToWorld(Vector3Int.zero);
            var right = moss.tm.CellToWorld(Vector3Int.right) - origin;
            var up = moss.tm.CellToWorld(Vector3Int.up) - origin;
            if ((right - new Vector3(64f, 0f, 0f)).sqrMagnitude < 0.01f && (up - new Vector3(0f, 64f, 0f)).sqrMagnitude < 0.01f)
            {
                var offset = origin - refTm.CellToWorld(Vector3Int.zero);
                doc["nativeMossOrigin"] = new JArray(offset.x, offset.y);
            }
        }

        var outPath = Path.Combine(MapPaths.MapsDir, "basemap-v2.json");
        File.WriteAllText(outPath, doc.ToString(Formatting.None));
        Debug.Log("[RechargeMaps] base-level export: " + layers.Count + " tilemaps, " + totalCells + " cells, " +
                  objects.Count + " objects, " + mats.Count + " matrices -> " + outPath + " in " +
                  Mathf.RoundToInt((Time.realtimeSinceStartup - started) * 1000f) + " ms");
    }

    // Height a thing sits above the bottom of its cell, matching the editor's objects.ts LIFT so the
    // reverse round((y - lift) / 32) lands it back in the same cell. (x uses the cell centre, +16.)
    private const float SignLift = 16f, SpringLift = 64f, CheckpointLift = 48f;

    // The base scene's springs, checkpoints and signs as foreign objects the editor's objects.ts fromJson
    // reads: { type, x, y, ... } where x,y are LEVEL (pixel) units, NOT cells. Each world position is turned
    // into a cell on the reference tilemap's shared Grid (so objects line up with the exported tiles), then
    // back to level units as cell*32 + centre/lift. Springs' strength/upForce and a checkpoint's course/trigger
    // are left out so the editor uses the game's own defaults (optional in its reader).
    private static JArray ExportObjects(Tilemap refTm)
    {
        var arr = new JArray();
        if (refTm == null) return arr;
        var scene = refTm.gameObject.scene;
        var seen = new HashSet<string>();
        int springs = 0, checkpoints = 0, signs = 0;

        void Emit(string type, Vector3 world, float lift, string text)
        {
            var cell = refTm.WorldToCell(world);
            if (!seen.Add(type + ":" + cell.x + "," + cell.y)) return; // one per cell, like the editor keeps
            var o = new JObject { ["type"] = type, ["x"] = cell.x * 32f + 16f, ["y"] = cell.y * 32f + lift };
            if (text != null) o["text"] = text;
            arr.Add(o);
        }
        bool Live(Component c) => c != null && c.gameObject.scene == scene && !MapWorld.IsMapObject(c.transform);

        try
        {
            foreach (var s in Resources.FindObjectsOfTypeAll<SpringScript>())
                if (Live(s)) { Emit("spring", s.transform.position, SpringLift, null); springs++; }
        }
        catch (Exception e) { Debug.LogWarning("[RechargeMaps] spring export: " + e.Message); }

        try
        {
            foreach (var c in Resources.FindObjectsOfTypeAll<checkpointScript>())
                if (Live(c)) { Emit("checkpoint", c.transform.position, CheckpointLift, null); checkpoints++; }
        }
        catch (Exception e) { Debug.LogWarning("[RechargeMaps] checkpoint export: " + e.Message); }

        // Signs are plain world-space text (there is no sign component); take only text in the live scene that
        // is NOT under a screen-space canvas (HUD/menus) and isn't blank. Best-effort — may over/under-include.
        try
        {
            foreach (var t in Resources.FindObjectsOfTypeAll<TMPro.TMP_Text>())
            {
                if (!Live(t)) continue;
                var canvas = t.GetComponentInParent<Canvas>();
                if (canvas != null && canvas.renderMode != RenderMode.WorldSpace) continue;
                var txt = t.text;
                if (string.IsNullOrWhiteSpace(txt)) continue;
                Emit("sign", t.transform.position, SignLift, txt.Length > 200 ? txt.Substring(0, 200) : txt);
                signs++;
            }
        }
        catch (Exception e) { Debug.LogWarning("[RechargeMaps] sign export: " + e.Message); }

        Debug.Log("[RechargeMaps] base-level objects: springs=" + springs + " checkpoints=" + checkpoints +
                  " signs=" + signs + " (kept " + arr.Count + " after per-cell dedup)");
        return arr;
    }

    // One tilemap's used cells as runs [y, x, n, nameIndex, matIndex], names being this layer's distinct tile names.
    private static JObject ExportLayer(string key, Tilemap tm, List<float[]> mats, Dictionary<string, int> matIndex, out int cellCount)
    {
        cellCount = 0;
        var bounds = tm.cellBounds;
        if (bounds.size.x <= 0 || bounds.size.y <= 0) return null;

        var names = new List<string>();
        var nameIndex = new Dictionary<string, int>();
        var runs = new List<int>();

        for (int y = bounds.yMin; y < bounds.yMax; y++)
        {
            int runStart = 0, runName = -1, runMat = 0, runLen = 0;
            for (int x = bounds.xMin; x < bounds.xMax; x++)
            {
                var pos = new Vector3Int(x, y, 0);
                var tile = tm.GetTile(pos);
                int ni = -1, mi = 0;
                if (tile != null)
                {
                    var tn = tile.name;
                    if (!nameIndex.TryGetValue(tn, out ni)) { ni = names.Count; names.Add(tn); nameIndex[tn] = ni; }
                    mi = MatOf(tm.GetTransformMatrix(pos), mats, matIndex);
                }
                // Extend the current run when the same tile+matrix continues; else flush and start anew.
                if (ni >= 0 && ni == runName && mi == runMat && x == runStart + runLen) { runLen++; continue; }
                if (runLen > 0) { runs.Add(y); runs.Add(runStart); runs.Add(runLen); runs.Add(runName); runs.Add(runMat); cellCount += runLen; }
                if (ni >= 0) { runStart = x; runName = ni; runMat = mi; runLen = 1; }
                else runLen = 0;
            }
            if (runLen > 0) { runs.Add(y); runs.Add(runStart); runs.Add(runLen); runs.Add(runName); runs.Add(runMat); cellCount += runLen; }
        }

        if (cellCount == 0) return null;
        return new JObject
        {
            ["tilemap"] = key,
            ["names"] = new JArray(names.Cast<object>().ToArray()),
            ["runs"] = new JArray(runs.Cast<object>().ToArray()),
        };
    }

    private static int MatOf(Matrix4x4 m, List<float[]> mats, Dictionary<string, int> matIndex)
    {
        var key = MatKey(m.m00, m.m01, m.m10, m.m11);
        if (matIndex.TryGetValue(key, out var i)) return i;
        i = mats.Count;
        mats.Add(new[] { Round(m.m00), Round(m.m01), Round(m.m10), Round(m.m11) });
        matIndex[key] = i;
        return i;
    }

    private static float Round(float v) => Mathf.Round(v * 1000f) / 1000f;
    private static string MatKey(float a, float b, float c, float d) =>
        string.Format(CultureInfo.InvariantCulture, "{0:0.###},{1:0.###},{2:0.###},{3:0.###}", a, b, c, d);
}
