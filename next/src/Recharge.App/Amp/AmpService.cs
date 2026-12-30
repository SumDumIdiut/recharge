using System;
using System.Collections.Generic;
using System.IO;
using Recharge.App.Create;
using Recharge.App.Library;
using Recharge.Core.Json;

namespace Recharge.App.Amp
{
    /// <summary>
    /// Reads and writes the maps the Amplifier edits: a folder under the game's Mods/recharge.maps/maps with a
    /// map.json in the format the game's map loader reads (MapDefinition.cs). The editor builds the JSON; this
    /// checks it is a map file, picks the folder and writes it safely (temp file, then replace).
    /// </summary>
    public static class AmpService
    {
        public const string MapFile = "map.json";
        public const int MaxBytes = 64 * 1024 * 1024;

        public static string MapsDir(string game) => CreateService.MapsDir(game);

        /// <summary>The map.json text of a map folder.</summary>
        public static string Load(string game, string id)
        {
            string dir = CreateService.Child(MapsDir(game), id);
            string file = Path.Combine(dir, MapFile);
            if (!File.Exists(file)) throw new FileNotFoundException("that map has no " + MapFile);
            return File.ReadAllText(file);
        }

        /// <summary>
        /// Writes the map. With an id the existing folder's map.json is replaced (its other files stay); without one a new
        /// folder is made from the name. Returns the folder name.
        /// </summary>
        public static string Save(string game, string? id, string name, string mapJson)
        {
            Validate(mapJson);
            string root = MapsDir(game);
            string dir;
            if (!string.IsNullOrEmpty(id))
            {
                dir = CreateService.Child(root, id);
            }
            else
            {
                Directory.CreateDirectory(root);
                dir = FolderStore.NewFolder(root, name, Guid.NewGuid().ToString("N"));
            }
            Directory.CreateDirectory(dir);
            string file = Path.Combine(dir, MapFile);
            string temp = file + ".tmp-" + Environment.ProcessId;
            File.WriteAllText(temp, mapJson);
            File.Move(temp, file, true);
            return Path.GetFileName(dir);
        }

        /// <summary>An uploaded image bigger than this is rejected (the editor caps it too).</summary>
        public const int MaxAssetBytes = 8 * 1024 * 1024;

        /// <summary>
        /// Writes the map's own image files into its <c>assets/</c> folder (made if needed). Each name must be a plain
        /// file name; a path separator or <c>..</c> is refused. Existing files of the same name are replaced atomically.
        /// </summary>
        public static void WriteAssets(string game, string id, IReadOnlyList<(string Name, byte[] Bytes)> assets)
        {
            if (assets == null || assets.Count == 0) return;
            string dir = Path.Combine(CreateService.Child(MapsDir(game), id), "assets");
            Directory.CreateDirectory(dir);
            foreach (var (name, bytes) in assets)
            {
                string safe = SafeAssetName(name);
                if (bytes.Length > MaxAssetBytes) throw new ArgumentException("image '" + safe + "' is too large");
                string file = Path.Combine(dir, safe);
                string temp = file + ".tmp-" + Environment.ProcessId;
                File.WriteAllBytes(temp, bytes);
                File.Move(temp, file, true);
            }
        }

        /// <summary>An imported music file bigger than this is refused (a long song as .ogg is a few MB; .wav runs larger).</summary>
        public const long MaxMusicBytes = 100L * 1024 * 1024;

        private static readonly string[] MusicExtensions = { ".ogg", ".mp3", ".wav" };

        /// <summary>
        /// Copies the map's freshly imported music files into its <c>assets/</c> folder: each (name, source path) pair names the file
        /// to write and the file on disk to copy. The name must be a plain file name and both must be .ogg, .mp3 or .wav (what the
        /// game can play); a missing source is refused with its name. Existing files of the same name are replaced atomically.
        /// </summary>
        public static void CopyMusic(string game, string id, IReadOnlyList<(string Name, string Source)> music)
        {
            if (music == null || music.Count == 0) return;
            string dir = Path.Combine(CreateService.Child(MapsDir(game), id), "assets");
            Directory.CreateDirectory(dir);
            foreach (var (name, source) in music)
            {
                string safe = SafeAssetName(name);
                if (Array.IndexOf(MusicExtensions, Path.GetExtension(safe).ToLowerInvariant()) < 0 || Array.IndexOf(MusicExtensions, Path.GetExtension(source).ToLowerInvariant()) < 0)
                    throw new ArgumentException("'" + safe + "' is not an .ogg, .mp3 or .wav file");
                if (!File.Exists(source)) throw new ArgumentException("the music file was not found: " + Path.GetFileName(source));
                if (new FileInfo(source).Length > MaxMusicBytes) throw new ArgumentException("'" + Path.GetFileName(source) + "' is over 100 MB");
                string file = Path.Combine(dir, safe);
                if (string.Equals(Path.GetFullPath(source), Path.GetFullPath(file), StringComparison.Ordinal)) continue; // already in place
                string temp = file + ".tmp-" + Environment.ProcessId;
                File.Copy(source, temp, true);
                File.Move(temp, file, true);
            }
        }

        /// <summary>The map's named image files as data URLs, for the editor to draw. Missing or unreadable files are skipped.</summary>
        public static List<(string Name, string DataUrl)> ReadAssets(string game, string id, IEnumerable<string> names)
        {
            var result = new List<(string, string)>();
            string dir = Path.Combine(CreateService.Child(MapsDir(game), id), "assets");
            var seen = new HashSet<string>();
            foreach (string name in names)
            {
                string safe;
                try { safe = SafeAssetName(name); } catch { continue; }
                if (!seen.Add(safe)) continue;
                string file = Path.Combine(dir, safe);
                if (!File.Exists(file)) continue;
                try
                {
                    byte[] bytes = File.ReadAllBytes(file);
                    result.Add((safe, "data:" + MimeOf(safe) + ";base64," + Convert.ToBase64String(bytes)));
                }
                catch { /* skip an unreadable asset */ }
            }
            return result;
        }

        private static string SafeAssetName(string name)
        {
            if (string.IsNullOrEmpty(name)) throw new ArgumentException("an image has no name");
            string n = Path.GetFileName(name);
            if (n != name || n == "." || n == "..") throw new ArgumentException("bad image name: " + name);
            return n;
        }

        private static string MimeOf(string file) => Path.GetExtension(file).ToLowerInvariant() switch
        {
            ".png" => "image/png",
            ".jpg" or ".jpeg" => "image/jpeg",
            ".gif" => "image/gif",
            ".webp" => "image/webp",
            ".bmp" => "image/bmp",
            _ => "application/octet-stream",
        };

        /// <summary>The image file names a map.json declares (its top-level <c>images</c> array), for loading their bytes.</summary>
        public static List<string> ImageNames(string mapJson)
        {
            var names = new List<string>();
            try
            {
                if (JsonFile.Parse(mapJson).Root is JsonObject obj && obj.TryGetValue("images", out JsonNode node) && node is JsonArray arr)
                    foreach (JsonNode item in arr)
                        if (item is JsonString s && !string.IsNullOrEmpty(s.Value)) names.Add(s.Value);
            }
            catch { /* a map with no readable images list just has none */ }
            return names;
        }

        /// <summary>Maps bigger than this are not drawn as a thumbnail. A big hand-built level (tens of thousands of
        /// tile objects) is well over ten megabytes, so the cap is generous; only truly enormous maps are skipped.</summary>
        public const int PreviewMaxBytes = 32 * 1024 * 1024;

        /// <summary>
        /// What the Library needs to draw a map's picture: a revision (size and write time) and the map.json text, or no text
        /// when the revision is the one the caller already has (<paramref name="since"/>) or the map is too big or missing.
        /// </summary>
        public static (string Rev, string? Map, bool Same) Preview(string game, string id, string? since)
        {
            string file = Path.Combine(CreateService.Child(MapsDir(game), id), MapFile);
            var info = new FileInfo(file);
            if (!info.Exists) return ("missing", null, false);
            string rev = info.Length + "-" + info.LastWriteTimeUtc.Ticks;
            if (since == rev) return (rev, null, true);
            if (info.Length > PreviewMaxBytes) return (rev, null, false);
            return (rev, File.ReadAllText(file), false);
        }

        /// <summary>The text must be a JSON object with the pieces the game needs: a name and one group.</summary>
        public static void Validate(string mapJson)
        {
            if (string.IsNullOrWhiteSpace(mapJson) || mapJson.Length > MaxBytes) throw new ArgumentException("not a map file");
            JsonNode root;
            try { root = JsonFile.Parse(mapJson).Root; }
            catch (Exception e) { throw new ArgumentException("the map is not valid JSON: " + e.Message); }
            if (root is not JsonObject obj) throw new ArgumentException("the map must be a JSON object");
            if (!obj.TryGetValue("name", out JsonNode name) || name is not JsonString) throw new ArgumentException("the map has no name");
            if (!obj.TryGetValue("groups", out JsonNode groups) || groups is not JsonArray list || list.Count == 0 || list[0] is not JsonObject)
                throw new ArgumentException("the map has no group");
        }
    }
}
