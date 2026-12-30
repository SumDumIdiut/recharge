using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using Recharge.App.Amp;
using Recharge.Core.Json;

namespace Recharge.App.Bridge
{
    /// <summary>Bridge commands for the Amplifier map editor: amp.load reads a map folder's map.json, amp.save writes it.</summary>
    public static class AmpCommands
    {
        public static void Register(CommandRegistry registry)
        {
            registry.Register("amp.load", Load);
            registry.Register("amp.save", Save);
            registry.Register("amp.preview", Preview);
            registry.Register("amp.nativeArt", NativeArt);
        }

        private static Task<JsonNode> NativeArt(JsonObject args)
        {
            string? game = GameFinder.Find();
            if (game == null) return Task.FromResult<JsonNode>(JsonNull.Instance);
            string path = Path.Combine(Path.GetDirectoryName(AmpService.MapsDir(game))!, "textures", "native-objects-v1.json");
            if (!File.Exists(path) || new FileInfo(path).Length > AmpService.MaxBytes) return Task.FromResult<JsonNode>(JsonNull.Instance);
            return Task.FromResult<JsonNode>(new JsonString(File.ReadAllText(path)));
        }

        private static Task<JsonNode> Load(JsonObject args)
        {
            string game = GameFinder.Find() ?? throw new InvalidOperationException("IGTAP was not found");
            string id = Required(args, "id");
            string map = AmpService.Load(game, id);
            var result = new JsonObject();
            result["id"] = new JsonString(id);
            result["map"] = new JsonString(map);
            // the bytes of the map's own images, as data URLs the editor draws (map.json carries only their names)
            var assets = new JsonObject();
            foreach (var (name, dataUrl) in AmpService.ReadAssets(game, id, AmpService.ImageNames(map)))
                assets[name] = new JsonString(dataUrl);
            result["assets"] = assets;
            return Task.FromResult<JsonNode>(result);
        }

        private static Task<JsonNode> Preview(JsonObject args)
        {
            string game = GameFinder.Find() ?? throw new InvalidOperationException("IGTAP was not found");
            string? since = args.TryGetValue("since", out JsonNode s) && s is JsonString ss ? ss.Value : null;
            var (rev, map, same) = AmpService.Preview(game, Required(args, "id"), since);
            var result = new JsonObject();
            result["rev"] = new JsonString(rev);
            result["map"] = map is null ? JsonNull.Instance : new JsonString(map);
            result["same"] = same ? JsonBool.True : JsonBool.False;
            return Task.FromResult<JsonNode>(result);
        }

        private static Task<JsonNode> Save(JsonObject args)
        {
            string game = GameFinder.Find() ?? throw new InvalidOperationException("IGTAP was not found");
            string? id = args.TryGetValue("id", out JsonNode node) && node is JsonString s && !string.IsNullOrEmpty(s.Value) ? s.Value : null;
            string folder = AmpService.Save(game, id, Required(args, "name"), Required(args, "map"));
            // freshly uploaded images ride along as base64 and land in the map's assets/ folder
            AmpService.WriteAssets(game, folder, ReadAssetArgs(args));
            // imported music travels as a path on disk and is copied into the same folder
            AmpService.CopyMusic(game, folder, ReadMusicArgs(args));
            Library.InstalledCache.Invalidate();
            var result = new JsonObject();
            result["id"] = new JsonString(folder);
            return Task.FromResult<JsonNode>(result);
        }

        /// <summary>The `assets` argument: a list of { name, b64 } the editor sends for images whose bytes are not on disk yet.</summary>
        private static List<(string Name, byte[] Bytes)> ReadAssetArgs(JsonObject args)
        {
            var list = new List<(string, byte[])>();
            if (!args.TryGetValue("assets", out JsonNode node) || node is not JsonArray arr) return list;
            foreach (JsonNode item in arr)
            {
                if (item is not JsonObject obj) continue;
                if (!obj.TryGetValue("name", out JsonNode n) || n is not JsonString name || string.IsNullOrEmpty(name.Value)) continue;
                if (!obj.TryGetValue("b64", out JsonNode d) || d is not JsonString b64) continue;
                byte[] bytes;
                try { bytes = Convert.FromBase64String(b64.Value); }
                catch (FormatException) { throw new ArgumentException("image '" + name.Value + "' is not valid base64"); }
                list.Add((name.Value, bytes));
            }
            return list;
        }

        /// <summary>The `music` argument: a list of { name, path } for imported music files not yet copied into the map's assets/ folder.</summary>
        private static List<(string Name, string Source)> ReadMusicArgs(JsonObject args)
        {
            var list = new List<(string, string)>();
            if (!args.TryGetValue("music", out JsonNode node) || node is not JsonArray arr) return list;
            foreach (JsonNode item in arr)
            {
                if (item is not JsonObject obj) continue;
                if (!obj.TryGetValue("name", out JsonNode n) || n is not JsonString name || string.IsNullOrEmpty(name.Value)) continue;
                if (!obj.TryGetValue("path", out JsonNode p) || p is not JsonString path || string.IsNullOrEmpty(path.Value)) continue;
                list.Add((name.Value, path.Value));
            }
            return list;
        }

        private static string Required(JsonObject args, string key)
        {
            if (!args.TryGetValue(key, out JsonNode node) || node is not JsonString value || string.IsNullOrEmpty(value.Value))
                throw new ArgumentException("missing string argument: " + key);
            return value.Value;
        }
    }
}
