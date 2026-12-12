using System;
using System.Diagnostics;
using System.Threading.Tasks;
using Recharge.Core.Json;

namespace Recharge.App.Bridge
{
    /// <summary>
    /// Bridge commands for hub "games" (downloadable web builds): games.installed lists what is installed, games.install downloads
    /// and unpacks one, games.remove deletes it, and games.play opens it in its own Recharge window (a second process started with
    /// --game-dir, which serves the build locally and shows it full-window). Games never touch IGTAP's files.
    /// </summary>
    public static class GamesCommands
    {
        public static void Register(CommandRegistry registry)
        {
            registry.Register("games.installed", _ => Task.FromResult<JsonNode>(Service().Installed()));
            registry.Register("games.install", async args => await Service().Install(Required(args, "id")).ConfigureAwait(false));
            registry.Register("games.remove", args => Task.FromResult<JsonNode>(Service().Remove(Required(args, "id"))));
            registry.Register("games.play", Play);
        }

        private static Library.GamesService Service() =>
            new Library.GamesService(Library.LibraryService.DefaultDataDir(), new Library.RealHubSource());

        private static Task<JsonNode> Play(JsonObject args)
        {
            string id = Required(args, "id");
            // A web build opens in its own Recharge window (a second process); a standalone build launches its executable directly or via Proton.
            Service().Play(id, OpenGameWindow);
            return Task.FromResult<JsonNode>(new JsonObject());
        }

        private static void OpenGameWindow(string dir, string title)
        {
            string exe = Environment.ProcessPath ?? throw new InvalidOperationException("no executable path to start the game player");
            var info = new ProcessStartInfo(exe) { UseShellExecute = false };
            info.ArgumentList.Add("--game-dir");
            info.ArgumentList.Add(dir);
            info.ArgumentList.Add("--game-title");
            info.ArgumentList.Add(title);
            // A game window is its own app process; it must never try to self-update or roll back the install it was started from.
            info.Environment["RECHARGE_NO_UPDATE"] = "1";
            Process.Start(info);
        }

        private static string Required(JsonObject args, string key)
        {
            if (!args.TryGetValue(key, out JsonNode node) || node is not JsonString value || string.IsNullOrEmpty(value.Value))
                throw new ArgumentException("missing string argument: " + key);
            return value.Value;
        }
    }
}
