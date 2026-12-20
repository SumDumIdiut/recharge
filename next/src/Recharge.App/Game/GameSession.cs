using System;
using System.IO;
using System.Threading;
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
        private static readonly TimeSpan TestIntentTimeout = TimeSpan.FromSeconds(110);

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
        private readonly SemaphoreSlim _launchGate = new SemaphoreSlim(1, 1);
        private int _launchGeneration;
        private int _testing;
        private DateTime _startingUntil;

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
            o["testing"] = Volatile.Read(ref _testing) != 0 ? JsonBool.True : JsonBool.False;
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

        /// <summary>One editor test at a time, whether it starts a process or reloads a running one.</summary>
        public async Task<JsonObject> TestMapAsync(string folder, bool hotSwap)
        {
            if (Interlocked.CompareExchange(ref _testing, 1, 0) != 0)
                throw new InvalidOperationException("game: a map test is already loading");
            try
            {
                var args = new JsonObject { ["folder"] = new JsonString(folder) };
                return await LaunchAsync(GameLinkController.TestIntent, args, true, waitForTest: true, connectedOnly: hotSwap).ConfigureAwait(false);
            }
            finally { Volatile.Write(ref _testing, 0); }
        }

        /// <summary>
        /// game.launch: when the game is already connected only the intent is sent; otherwise the build is switched when asked (modded or
        /// vanilla), the game is started, and the intent is sent as soon as it connects. Returns {launched, intent?, build?}.
        /// </summary>
        public Task<JsonObject> LaunchAsync(string? intentKind, JsonNode? intentArgs, bool? modded = null) =>
            LaunchAsync(intentKind, intentArgs, modded, false, false);

        private async Task<JsonObject> LaunchAsync(string? intentKind, JsonNode? intentArgs, bool? modded,
            bool waitForTest, bool connectedOnly)
        {
            await _launchGate.WaitAsync().ConfigureAwait(false);
            try
            {
                string? game = _findGame();
                LinkServer? server = Server;
                var result = new JsonObject();
                if (server != null && server.IsConnected && (game == null || _isRunning == null || _isRunning(game)))
                {
                    result["launched"] = JsonBool.False;
                    if (intentKind != null) result["intent"] = AckJson(await server.SendIntentAsync(intentKind, intentArgs,
                        waitForTest ? TestIntentTimeout : IntentTimeout).ConfigureAwait(false));
                    return result;
                }
                if (connectedOnly) throw new InvalidOperationException("game: start IGTAP with Test in game before using Hot Swap");
                if (game == null) throw new InvalidOperationException("io: IGTAP wasn't found");
                lock (_gate)
                {
                    if (_disposed) throw new ObjectDisposedException(nameof(GameSession));
                    if (DateTime.UtcNow < _startingUntil)
                        throw new InvalidOperationException("game: IGTAP is still starting - try again once it has loaded");
                }
                string appId = ReadAppId(game) ?? AppIdFromManifest(game)
                    ?? throw new InvalidOperationException("io: couldn't find IGTAP's Steam app id (no steam_appid.txt and no Steam app manifest for the game)");
                await WaitForPreviousGameToExit(game).ConfigureAwait(false);

                // Each new process has its own link. The last process can still have a socket briefly as it shuts down.
                LinkServer? previous;
                lock (_gate)
                {
                    if (_disposed) throw new ObjectDisposedException(nameof(GameSession));
                    previous = _server;
                    _server = null;
                    _pending = null;
                }
                previous?.Dispose();
                server = new LinkServer(_options);
                bool deployedModded = false;
                try
                {
                    server.Start();
                    server.Connected += () => OnConnected(server);
                    server.OnRequest("map.sharePrivate", ShareMapPrivatelyAsync);
                    int generation;
                    lock (_gate)
                    {
                        if (_disposed) throw new ObjectDisposedException(nameof(GameSession));
                        _server = server;
                        if (!waitForTest && intentKind != null) _pending = (intentKind, intentArgs);

                        // Invalidate the previous run's revert before deploying this run. The watcher takes the same lock
                        // around its final check and swap, so it cannot restore vanilla between deployment and Steam starting.
                        // Older app builds used this file. Do not start a stale test alongside the new request.
                        if (waitForTest) File.Delete(Path.Combine(game, "Recharge", "Mods", "recharge.maps", "autoplay.txt"));
                        generation = ++_launchGeneration;
                        if (modded != null && _switchBuild != null)
                        {
                            result["build"] = new JsonString(_switchBuild(game, modded.Value));
                            deployedModded = modded.Value;
                        }
                        LinkLaunchFile.Write(game, server.EnvironmentValue);
                        _startingUntil = DateTime.UtcNow + TimeSpan.FromSeconds(90);
                        _launcher.Launch(game, appId, server.EnvironmentValue);
                    }
                    if (_isRunning != null) _ = Task.Run(() => WatchRunAsync(game, generation, modded == true));
                }
                catch
                {
                    lock (_gate)
                    {
                        _startingUntil = DateTime.MinValue;
                        _pending = null;
                        if (_server == server) _server = null;
                        if (deployedModded && _switchBuild != null && _isRunning != null && !_isRunning(game))
                            try { _switchBuild(game, false); } catch { /* best effort after a failed launch */ }
                    }
                    server.Dispose();
                    LinkLaunchFile.Delete(game);
                    throw;
                }
                result["launched"] = JsonBool.True;
                if (waitForTest && intentKind != null)
                {
                    await WaitForConnectionAsync(game, server).ConfigureAwait(false);
                    result["intent"] = AckJson(await server.SendIntentAsync(intentKind, intentArgs, TestIntentTimeout).ConfigureAwait(false));
                }
                return result;
            }
            finally { _launchGate.Release(); }
        }

        private async Task WaitForConnectionAsync(string game, LinkServer server)
        {
            DateTime until = DateTime.UtcNow + TimeSpan.FromSeconds(90);
            bool appeared = false;
            while (!server.IsConnected)
            {
                lock (_gate) { if (_disposed) throw new ObjectDisposedException(nameof(GameSession)); }
                if (_isRunning != null)
                {
                    if (_isRunning(game)) appeared = true;
                    else if (appeared) throw new InvalidOperationException("game: IGTAP closed before Recharge connected");
                }
                if (DateTime.UtcNow >= until) throw new InvalidOperationException("game: Recharge did not connect to IGTAP; check the loader installation");
                await Task.Delay(250).ConfigureAwait(false);
            }
        }

        /// <summary>Track the process requested by this launch, and return a modded run to vanilla after it closes.</summary>
        private async Task WatchRunAsync(string game, int generation, bool revert)
        {
            DateTime appearBy = DateTime.UtcNow + TimeSpan.FromSeconds(90);
            while (!_isRunning!(game))
            {
                lock (_gate) { if (_disposed || generation != _launchGeneration) return; }
                if (DateTime.UtcNow >= appearBy) return;
                await Task.Delay(500).ConfigureAwait(false);
            }
            lock (_gate)
            {
                if (_disposed || generation != _launchGeneration) return;
                _startingUntil = DateTime.MinValue;
            }
            while (true)
            {
                while (_isRunning(game))
                {
                    lock (_gate) { if (_disposed || generation != _launchGeneration) return; }
                    await Task.Delay(1000).ConfigureAwait(false);
                }
                await Task.Delay(1500).ConfigureAwait(false); // let files release before the swap
                lock (_gate)
                {
                    if (_disposed || generation != _launchGeneration) return;
                    if (_isRunning(game)) continue;
                    LinkLaunchFile.Delete(game);
                    if (revert && _switchBuild != null)
                        try { _switchBuild(game, false); } catch { /* best-effort; a failed revert just stays modded */ }
                    return;
                }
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

        private void OnConnected(LinkServer connected)
        {
            (string Kind, JsonNode? Args)? pending;
            LinkServer? server;
            lock (_gate)
            {
                if (_server != connected) return;
                pending = _pending; _pending = null; server = _server; _startingUntil = DateTime.MinValue;
            }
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
