using System;
using System.IO;
using System.Threading.Tasks;
using Recharge.Core.Json;
using Recharge.Link;
using Recharge.Link.Game;

namespace Recharge.App.Game
{
    /// <summary>Starts the game process. The real one asks Steam; tests use a fake that connects a LinkClient in-process.</summary>
    public interface IGameLauncher
    {
        void Launch(string gameDir, string appId, string linkEnvironmentValue);
    }

    /// <summary>The app's side of one game run: owns the LinkServer, starts the game with RECHARGE_LINK, and delivers intents (queued until the game connects).</summary>
    public sealed class GameSession : IDisposable
    {
        public static readonly TimeSpan IntentTimeout = TimeSpan.FromSeconds(30);

        private readonly Func<string?> _findGame;
        private readonly IGameLauncher _launcher;
        private readonly LinkOptions? _options;
        private readonly Func<string, bool, string>? _switchBuild;
        private readonly Func<string, bool>? _isRunning;
        private readonly TimeSpan _closeWait;
        private readonly object _gate = new object();
        private LinkServer? _server;
        private (string Kind, JsonNode? Args)? _pending;
        private bool _disposed;
        private bool _watching;

        /// <param name="switchBuild">Deploys the vanilla (false) or modded (true) build in the game folder before a launch; returns a detail line.</param>
        public GameSession(Func<string?> findGame, IGameLauncher launcher, LinkOptions? options = null, Func<string, bool, string>? switchBuild = null,
            Func<string, bool>? isRunning = null, TimeSpan? closeWait = null)
        {
            _isRunning = isRunning;
            _closeWait = closeWait ?? TimeSpan.FromSeconds(20);
            _findGame = findGame;
            _launcher = launcher;
            _options = options;
            _switchBuild = switchBuild;
        }

        public LinkServer? Server { get { lock (_gate) return _server; } }

        public bool IsRunning { get { lock (_gate) return _server != null && _server.IsConnected; } }

        /// <summary>The latest state the game reported (lobby, map, ...) plus running (bool, true while connected).</summary>
        public JsonObject State()
        {
            var o = new JsonObject();
            LinkServer? s = Server;
            if (s != null) foreach (var kv in s.State) o[kv.Key] = kv.Value;
            // "running" is always a bool: true only while a game is connected to the app.
            o["running"] = IsRunning ? JsonBool.True : JsonBool.False;
            return o;
        }

        /// <summary>The Steam appid in the game folder's steam_appid.txt; null when missing or not a number.</summary>
        public static string? ReadAppId(string gameDir)
        {
            try
            {
                string text = File.ReadAllText(Path.Combine(gameDir, "steam_appid.txt")).Trim();
                return text.Length > 0 && text.Length <= 12 && IsDigits(text) ? text : null;
            }
            catch (Exception) { return null; }
        }

        private static bool IsDigits(string s)
        {
            foreach (char c in s) if (c < '0' || c > '9') return false;
            return true;
        }

        /// <summary>The Steam appid from the game's app manifest (steamapps/appmanifest_&lt;id&gt;.acf whose installdir matches the game
        /// folder), or null. Steam-installed games usually have no steam_appid.txt, so this is the normal way to learn the appid.</summary>
        public static string? AppIdFromManifest(string gameDir)
        {
            try
            {
                string installName = new DirectoryInfo(gameDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)).Name;
                string? common = Path.GetDirectoryName(gameDir);                         // .../steamapps/common
                string? steamapps = common != null ? Path.GetDirectoryName(common) : null; // .../steamapps
                if (steamapps == null || !Directory.Exists(steamapps)) return null;
                foreach (string acf in Directory.EnumerateFiles(steamapps, "appmanifest_*.acf"))
                {
                    string text = File.ReadAllText(acf);
                    string? dir = VdfValue(text, "installdir");
                    if (dir != null && dir.Equals(installName, StringComparison.OrdinalIgnoreCase))
                    {
                        string? id = VdfValue(text, "appid");
                        if (id != null && id.Length > 0 && id.Length <= 12 && IsDigits(id)) return id;
                    }
                }
            }
            catch (Exception) { }
            return null;
        }

        /// <summary>First quoted value after a quoted key in a Steam VDF blob (enough for an appmanifest).</summary>
        private static string? VdfValue(string vdf, string key)
        {
            int i = vdf.IndexOf("\"" + key + "\"", StringComparison.OrdinalIgnoreCase);
            if (i < 0) return null;
            int q1 = vdf.IndexOf('"', i + key.Length + 2); if (q1 < 0) return null;
            int q2 = vdf.IndexOf('"', q1 + 1); if (q2 < 0) return null;
            return vdf.Substring(q1 + 1, q2 - q1 - 1).Trim();
        }

        /// <summary>
        /// Zips the named local map folder and uploads it to the hub as a private (unlisted) map, returning { id }. The
        /// game calls this over the link when hosting a map that was never published, so multiplayer peers can download
        /// it by that id. The folder name is validated to a plain child of the game's maps directory.
        /// </summary>
        private async Task<JsonNode> ShareMapPrivatelyAsync(JsonNode args)
        {
            var o = args as JsonObject ?? throw new InvalidOperationException("bad request");
            string folder = (o.TryGetValue("folder", out var f) && f is JsonString fs) ? fs.Value : "";
            string name = (o.TryGetValue("name", out var n) && n is JsonString ns) ? ns.Value : "";
            string author = (o.TryGetValue("author", out var a) && a is JsonString aus) ? aus.Value : "";
            if (folder.Length == 0) throw new InvalidOperationException("no map folder given");
            string game = _findGame() ?? throw new InvalidOperationException("IGTAP wasn't found");
            string path = Recharge.App.Create.CreateService.Child(Recharge.App.Create.CreateService.MapsDir(game), folder);
            string id = await Recharge.App.Account.MapShare.UploadPrivateAsync(path, name, author).ConfigureAwait(false);
            var res = new JsonObject();
            res["id"] = new JsonString(id);
            return res;
        }

        /// <summary>
        /// game.launch: when the game is already connected only the intent is sent; otherwise the build is switched when asked (modded or
        /// vanilla), the game is started, and the intent is sent as soon as it connects. Returns {launched, intent?, build?}.
        /// </summary>
        public async Task<JsonObject> LaunchAsync(string? intentKind, JsonNode? intentArgs, bool? modded = null)
        {
            LinkServer server;
            bool alreadyRunning;
            lock (_gate)
            {
                if (_disposed) throw new ObjectDisposedException(nameof(GameSession));
                if (_server == null)
                {
                    _server = new LinkServer(_options);
                    _server.Start();
                    _server.Connected += OnConnected;
                    // The game asks the app to share a local map privately (for multiplayer): the app holds the hub
                    // login, so the game sends only the folder name and the app zips + uploads it from disk.
                    _server.OnRequest("map.sharePrivate", ShareMapPrivatelyAsync);
                }
                server = _server;
                alreadyRunning = server.IsConnected;
                if (!alreadyRunning && intentKind != null) _pending = (intentKind, intentArgs);
            }

            var result = new JsonObject();
            if (alreadyRunning)
            {
                result["launched"] = JsonBool.False;
                if (intentKind != null) result["intent"] = AckJson(await server.SendIntentAsync(intentKind, intentArgs, IntentTimeout).ConfigureAwait(false));
                return result;
            }

            string game = _findGame() ?? throw new InvalidOperationException("io: IGTAP wasn't found");
            string appId = ReadAppId(game) ?? AppIdFromManifest(game)
                ?? throw new InvalidOperationException("io: couldn't find IGTAP's Steam app id (no steam_appid.txt and no Steam app manifest for the game)");
            await WaitForPreviousGameToExit(game).ConfigureAwait(false);
            if (modded != null && _switchBuild != null)
            {
                try { result["build"] = new JsonString(_switchBuild(game, modded.Value)); }
                catch
                {
                    lock (_gate) _pending = null;
                    throw;
                }
            }
            LinkLaunchFile.Write(game, server.EnvironmentValue);
            _launcher.Launch(game, appId, server.EnvironmentValue);
            // Modded leaves a hooked build on disk; revert to vanilla once this run ends so a plain Steam launch isn't modded.
            if (modded == true) StartRevertWatch(game);
            result["launched"] = JsonBool.True;
            return result;
        }

        /// <summary>After a modded launch, restore the vanilla build once the game closes so Steam launches aren't still modded.</summary>
        private void StartRevertWatch(string game)
        {
            if (_switchBuild == null || _isRunning == null) return;
            lock (_gate) { if (_watching) return; _watching = true; }
            _ = Task.Run(() => WatchAndRevertAsync(game));
        }

        private async Task WatchAndRevertAsync(string game)
        {
            try
            {
                // Wait until the game is actually seen running before arming the revert, so a slow Steam start isn't swapped out from under it.
                DateTime appearBy = DateTime.UtcNow + TimeSpan.FromSeconds(90);
                while (!_isRunning!(game))
                {
                    if (_disposed) return;
                    if (DateTime.UtcNow >= appearBy) return; // launch never came up: leave the build as set
                    await Task.Delay(500).ConfigureAwait(false);
                }
                while (_isRunning(game))
                {
                    if (_disposed) return;
                    await Task.Delay(1000).ConfigureAwait(false);
                }
                await Task.Delay(1500).ConfigureAwait(false); // let files release before the swap
                if (_disposed) return;
                try { _switchBuild!(game, false); } catch { /* best-effort; a failed revert just stays modded */ }
            }
            finally
            {
                lock (_gate) _watching = false;
            }
        }

        /// <summary>
        /// A game that was just closed can still be shutting down; starting Steam's launch then (or switching builds under it) leaves the new one
        /// on a black window. Waits for the old process to go, and refuses with a plain reason when it doesn't within the limit.
        /// </summary>
        private async Task WaitForPreviousGameToExit(string game)
        {
            if (_isRunning == null || !_isRunning(game)) return;
            DateTime until = DateTime.UtcNow + _closeWait;
            while (_isRunning(game))
            {
                if (DateTime.UtcNow >= until)
                {
                    lock (_gate) _pending = null;
                    throw new InvalidOperationException("game: IGTAP is still running or closing - wait for it to close, then try again");
                }
                await Task.Delay(250).ConfigureAwait(false);
            }
            await Task.Delay(1000).ConfigureAwait(false); // let Steam notice the exit before it is asked to launch again
        }

        /// <summary>game.intent: sends to a connected game; throws when none is connected.</summary>
        public async Task<JsonObject> SendIntentAsync(string kind, JsonNode? args)
        {
            LinkServer? s = Server;
            if (s == null || !s.IsConnected) throw new InvalidOperationException("game: the game isn't running");
            return AckJson(await s.SendIntentAsync(kind, args, IntentTimeout).ConfigureAwait(false));
        }

        private void OnConnected()
        {
            (string Kind, JsonNode? Args)? pending;
            LinkServer? server;
            lock (_gate) { pending = _pending; _pending = null; server = _server; }
            if (pending == null || server == null) return;
            _ = server.SendIntentAsync(pending.Value.Kind, pending.Value.Args, IntentTimeout);
        }

        private static JsonObject AckJson(IntentAck ack)
        {
            var o = new JsonObject();
            o["ok"] = ack.Ok ? JsonBool.True : JsonBool.False;
            if (ack.Error != null) o["error"] = new JsonString(ack.Error);
            return o;
        }

        public void Dispose()
        {
            LinkServer? s;
            lock (_gate) { _disposed = true; s = _server; _server = null; }
            s?.Dispose();
        }
    }
}
