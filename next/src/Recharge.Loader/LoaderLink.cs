using System;
using System.Collections.Concurrent;
using System.Threading.Tasks;
using Recharge.Core.Json;
using Recharge.Link;
using Recharge.Link.Game;
using Recharge.Loader.Core.Maps;
using Recharge.ModApi;
using UnityEngine;

/// <summary>
/// The loader's end of the app link: reports running and the current map, runs play.map and test.map itself, and hands
/// lobby.join / lobby.host to DOTnet (<see cref="GameLink.Lobby"/>) when it is installed. Mods reach the link through <see cref="GameLink"/>.
/// </summary>
internal sealed class LoaderLink : IGameLinkHost
{
    public const string LoadRequestedEvent = "recharge.maps.load_requested";
    private const string NoDotnet = "DOTnet isn't installed. Install it from the Library to play multiplayer.";

    private readonly LinkClient _client;
    private readonly GameLinkController _controller;
    private readonly EventBus _events;
    private readonly Func<string, IRechargeMod> _findMod;
    private readonly ConcurrentQueue<Action> _main = new ConcurrentQueue<Action>();

    private LoaderLink(LinkClient client, EventBus events, RechargeTicker ticker, Func<string, IRechargeMod> findMod)
    {
        _client = client;
        _events = events;
        _findMod = findMod;
        _controller = new GameLinkController(client, this);
        _client.OnIntent(GameLinkController.TestIntent, TestMapAsync, deferred: true);
        ticker.Tick += Drain;
        GameLink.Client = client;
        GameLink.Controller = _controller;
    }

    /// <summary>Sets up the link's handlers and reports; connecting is left to the caller, once every mod has registered its own.</summary>
    public static LoaderLink Start(LinkClient client, EventBus events, RechargeTicker ticker, Func<string, IRechargeMod> findMod)
    {
        if (client == null) return null;
        var link = new LoaderLink(client, events, ticker, findMod);
        link.Wire();
        return link;
    }

    private void Wire()
    {
        _ = _controller.ReportRunningAsync(true);
        _ = _controller.ReportLobbyAsync(0, null, false);
        _ = _controller.ReportMapAsync(null);

        _events.On(LoadRequestedEvent, payload =>
        {
            if (payload is string folder && GameLinkController.IsSafeFolder(folder)) _ = _controller.ReportMapAsync(folder);
        });
        // The Navigator raises these for every way a map can load, not only load_requested.
        _events.On("recharge.maps.loaded", payload =>
        {
            if (payload is string folder && GameLinkController.IsSafeFolder(folder)) _ = _controller.ReportMapAsync(folder);
        });
        _events.On("recharge.maps.unloaded", payload => _ = _controller.ReportMapAsync(null));
        Application.quitting += () =>
        {
            try { _controller.ReportRunningAsync(false).Wait(500); } catch (Exception) { }
            _client.Dispose();
        };
    }

    private void Drain()
    {
        while (_main.TryDequeue(out var action))
        {
            try { action(); }
            catch (Exception e) { Debug.LogError("[Recharge] app link: " + e); }
        }
    }

    public Task JoinLobbyAsync(int lobbyId, RelayAddress relay)
    {
        var lobby = GameLink.Lobby;
        if (lobby == null) throw new InvalidOperationException(NoDotnet);
        return lobby.JoinLobbyAsync(lobbyId, relay);
    }

    public Task HostLobbyAsync(HostRequest request, RelayAddress relay)
    {
        var lobby = GameLink.Lobby;
        if (lobby == null) throw new InvalidOperationException(NoDotnet);
        return lobby.HostLobbyAsync(request, relay);
    }

    public void PlayMap(string folder)
    {
        _main.Enqueue(() => _events.Emit(LoadRequestedEvent, folder));
    }

    private Task TestMapAsync(JsonNode args)
    {
        if (!(args is JsonObject o) || !o.TryGetValue("folder", out var f) || !(f is JsonString folder) ||
            !GameLinkController.IsSafeFolder(folder.Value)) throw new ArgumentException("test.map needs a plain map folder name");
        var result = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        _main.Enqueue(async () =>
        {
            try
            {
                if (GameLink.Lobby != null && GameLink.Lobby.InLobby) throw new InvalidOperationException("Leave the DOTnet lobby before starting a map test.");
                var maps = _findMod(MapRules.ModuleId) as IMapPlaytest
                    ?? throw new InvalidOperationException("The Navigator module is unavailable.");
                await maps.TestMapAsync(folder.Value);
                result.TrySetResult(true);
            }
            catch (Exception e) { result.TrySetException(e); }
        });
        return result.Task;
    }
}
