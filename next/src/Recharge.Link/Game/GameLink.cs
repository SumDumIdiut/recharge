using System.Threading.Tasks;

namespace Recharge.Link.Game;

/// <summary>
/// The game's one link to the app (the app admits a single game connection). RechargeLoader owns it and reports running and the
/// current map, and answers play.map and test.map itself; mods that talk to the app (Skinmod, DOTnet) use <see cref="Client"/>.
/// DOTnet plugs multiplayer in through <see cref="Lobby"/>: without it lobby.join and lobby.host fail with "DOTnet isn't installed".
/// </summary>
public static class GameLink
{
    /// <summary>The connection to the app; null when the game wasn't launched by it.</summary>
    public static LinkClient? Client { get; set; }

    /// <summary>Reports running, lobby and map; null when <see cref="Client"/> is.</summary>
    public static GameLinkController? Controller { get; set; }

    /// <summary>Set by DOTnet when it loads; null when DOTnet isn't installed.</summary>
    public static ILobbyLinkHandler? Lobby { get; set; }
}

/// <summary>What DOTnet does for the app's lobby intents.</summary>
public interface ILobbyLinkHandler
{
    /// <summary>True while in a lobby (a map test is refused then).</summary>
    bool InLobby { get; }

    Task JoinLobbyAsync(int lobbyId, RelayAddress? relay);

    Task HostLobbyAsync(HostRequest request, RelayAddress? relay);
}
