using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Threading.Tasks;
using Recharge.Core.Json;

namespace Recharge.App.Library
{
    /// <summary>
    /// Install / list / remove of hub "games" (downloadable web builds). Unlike mods or maps these never touch IGTAP's files;
    /// each is unpacked into the app's own data under [data]/games/[id]/, with a small marker written beside the build:
    ///   [data]/games/[id]/index.html            the Unity WebGL build (a static site)
    ///   [data]/games/[id]/.recharge-game.json   {id, name, type, version, installedAt}
    /// A game is "installed" when its marker is present. The catalog (names, types, sizes) still comes from the hub list.
    /// </summary>
    public sealed class GamesService
    {
        public const string Marker = ".recharge-game.json";
        public const long MaxGameBytes = 600L * 1024 * 1024;

        private readonly string _data;
        private readonly IHubSource _hub;
        private readonly Func<DateTime> _now;

        public GamesService(string dataDir, IHubSource hub, Func<DateTime>? now = null)
        {
            _data = dataDir;
            _hub = hub;
            _now = now ?? (() => DateTime.Now);
        }

        private string GamesRoot => Path.Combine(_data, "games");
        public string GameDir(string id) => Path.Combine(GamesRoot, id);
        private string MarkerPath(string id) => Path.Combine(GameDir(id), Marker);
        public bool IsInstalled(string id) => FolderStore.SafeId(id) && File.Exists(MarkerPath(id));

        /// <summary>The installed games as their marker records: [{id, name, type, version, installedAt}, ...].</summary>
        public JsonArray Installed()
        {
            var list = new JsonArray();
            if (!Directory.Exists(GamesRoot)) return list;
            foreach (string dir in Directory.EnumerateDirectories(GamesRoot))
            {
                string marker = Path.Combine(dir, Marker);
                if (!File.Exists(marker)) continue;
                try
                {
                    if (JsonReader.Parse(File.ReadAllText(marker)) is JsonObject rec) list.Add(rec);
                }
                catch (Exception e) when (e is IOException || e is FormatException) { }
            }
            return list;
        }

        /// <summary>An installed game read from its marker.</summary>
        public sealed record GameInfo(string Id, string Name, string Type, string Platform, string Exe, string Version);

        private string PrefixDir(string id) => Path.Combine(_data, "games-prefix", id);

        /// <summary>Downloads a hub game, unpacks it and marks it installed. Returns {id, name, kind:"games"}.</summary>
        public async Task<JsonObject> Install(string id)
        {
            if (!FolderStore.SafeId(id)) throw new ArgumentException("bad game id");

            Meta meta = await Catalog(id).ConfigureAwait(false);

            Directory.CreateDirectory(GamesRoot);
            string target = GameDir(id);
            string staging = Path.Combine(GamesRoot, ".unpack-" + id);
            string tmpZip = Path.Combine(GamesRoot, ".download-" + id + ".zip");
            FolderStore.TryDelete(staging);
            try { File.Delete(tmpZip); } catch (Exception) { }

            try
            {
                await _hub.DownloadToFile("/api/games/" + Uri.EscapeDataString(id) + "/file", tmpZip, MaxGameBytes).ConfigureAwait(false);
                Directory.CreateDirectory(staging);
                using (FileStream fs = File.OpenRead(tmpZip))
                using (ZipArchive zip = FolderStore.OpenZip(fs))
                    FolderStore.ExtractSafely(zip, staging);

                string root = Unwrap(staging);
                if (meta.Type == "webgl" && !File.Exists(Path.Combine(root, "index.html")))
                    throw new InvalidOperationException("this game's download has no index.html - it may not be a web build");
                if (meta.Type == "standalone" && meta.Exe.Length > 0 && !File.Exists(Path.Combine(root, meta.Exe)))
                    throw new InvalidOperationException("this game's download is missing its program ('" + meta.Exe + "')");

                var marker = new JsonObject
                {
                    ["id"] = new JsonString(id),
                    ["name"] = new JsonString(meta.Name),
                    ["type"] = new JsonString(meta.Type),
                    ["platform"] = new JsonString(meta.Platform),
                    ["exe"] = new JsonString(meta.Exe),
                    ["version"] = new JsonString(meta.Version),
                    ["installedAt"] = new JsonString(_now().ToUniversalTime().ToString("o")),
                };
                File.WriteAllText(Path.Combine(root, Marker), JsonWriter.Write(marker, 2));

                FolderStore.TryDelete(target);
                Directory.Move(root, target);
            }
            finally
            {
                try { File.Delete(tmpZip); } catch (Exception) { }
                FolderStore.TryDelete(staging);
            }

            return new JsonObject { ["id"] = new JsonString(id), ["name"] = new JsonString(meta.Name), ["kind"] = new JsonString("games") };
        }

        /// <summary>Deletes an installed game (and its Proton prefix, if any). Returns {id, kind:"games"}.</summary>
        public JsonObject Remove(string id)
        {
            if (!FolderStore.SafeId(id)) throw new ArgumentException("bad game id");
            string target = GameDir(id);
            if (!Directory.Exists(target)) throw new InvalidOperationException("that game isn't installed");
            FolderStore.TryDelete(target);
            FolderStore.TryDelete(PrefixDir(id));
            return new JsonObject { ["id"] = new JsonString(id), ["kind"] = new JsonString("games") };
        }

        /// <summary>The installed game's marker fields. Throws if it isn't installed.</summary>
        public GameInfo ReadInstalled(string id)
        {
            if (!IsInstalled(id)) throw new InvalidOperationException("that game isn't installed");
            JsonObject rec = JsonReader.Parse(File.ReadAllText(MarkerPath(id))) as JsonObject
                ?? throw new InvalidOperationException("this game's install is damaged - reinstall it");
            return new GameInfo(id, Str(rec, "name") ?? id, Str(rec, "type") ?? "webgl", Str(rec, "platform") ?? "any", Str(rec, "exe") ?? "", Str(rec, "version") ?? "");
        }

        /// <summary>
        /// Opens an installed game. A web build is served locally and opened in its own Recharge window (a second process started by
        /// <paramref name="openWindow"/>); a standalone build's executable is launched directly, or through Proton for a Windows build on Linux.
        /// </summary>
        public void Play(string id, Action<string, string> openWindow)
        {
            GameInfo game = ReadInstalled(id);
            string dir = GameDir(id);
            if (game.Type == "standalone")
            {
                string? why = ProtonLauncher.UnplayableReason(game.Type, game.Platform);
                if (why != null) throw new InvalidOperationException(why);
                if (game.Exe.Length == 0) throw new InvalidOperationException("this game has no program listed");
                ProtonLauncher.LaunchStandalone(dir, game.Exe, game.Platform, PrefixDir(id));
                return;
            }
            // webgl: its own Recharge window on the local build.
            if (!File.Exists(Path.Combine(dir, "index.html"))) throw new InvalidOperationException("this game's files are incomplete - reinstall it");
            openWindow(dir, game.Name);
        }

        private readonly record struct Meta(string Name, string Type, string Platform, string Exe, string Version);

        /// <summary>Catalog fields from the hub's game list (it has no per-id endpoint).</summary>
        private async Task<Meta> Catalog(string id)
        {
            (int status, string body) = await _hub.GetJson("/api/games").ConfigureAwait(false);
            if (status == 200 && JsonReader.Parse(body) is JsonArray rows)
            {
                foreach (JsonNode row in rows)
                {
                    if (row is not JsonObject g || Str(g, "id") != id) continue;
                    return new Meta(Str(g, "name") ?? id, Str(g, "type") ?? "webgl", Str(g, "platform") ?? "any", Str(g, "exe") ?? "", Str(g, "version") ?? "");
                }
            }
            return new Meta(id, "webgl", "any", "", "");
        }

        /// <summary>The real content root: the staging folder, or the single sub-folder when the zip wraps everything in one directory.</summary>
        private static string Unwrap(string staging)
        {
            string[] entries = Directory.GetFileSystemEntries(staging);
            if (entries.Length == 1 && Directory.Exists(entries[0])) return entries[0];
            return staging;
        }

        private static string? Str(JsonObject obj, string key) => obj.TryGetValue(key, out JsonNode n) && n is JsonString s ? s.Value : null;
    }
}
