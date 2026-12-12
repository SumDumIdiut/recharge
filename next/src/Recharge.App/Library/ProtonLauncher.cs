using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;

namespace Recharge.App.Library
{
    /// <summary>
    /// Launches a standalone game build. A native build for this OS runs directly; a Windows build on Linux runs through Steam's
    /// Proton (each game keeps its own Wine prefix under the app's data). Ported from the old app's games/steam commands.
    /// </summary>
    public static class ProtonLauncher
    {
        /// <summary>The best installed Proton (its launcher script) and the Steam client install dir, or null when none is installed.</summary>
        public static (string Proton, string Client)? FindProton()
        {
            string? client = Bridge.GameFinder.SteamClientRoot();
            if (client == null || !Directory.Exists(Path.Combine(client, "steamapps"))) return null;

            var found = new List<(string Name, string Path)>();
            foreach (string root in Bridge.GameFinder.SteamLibraryRoots())
            {
                string common = Path.Combine(root, "steamapps", "common");
                if (!Directory.Exists(common)) continue;
                foreach (string dir in Directory.EnumerateDirectories(common))
                {
                    string name = Path.GetFileName(dir);
                    string proton = Path.Combine(dir, "proton");
                    if (name.StartsWith("Proton", StringComparison.Ordinal) && File.Exists(proton)) found.Add((name, proton));
                }
            }
            string tools = Path.Combine(client, "compatibilitytools.d");
            if (Directory.Exists(tools))
            {
                foreach (string dir in Directory.EnumerateDirectories(tools))
                {
                    string proton = Path.Combine(dir, "proton");
                    if (File.Exists(proton)) found.Add((Path.GetFileName(dir), proton));
                }
            }
            if (found.Count == 0) return null;

            // Prefer Experimental, then Hotfix, then the newest by name.
            int Rank(string name) => name.Contains("Experimental", StringComparison.OrdinalIgnoreCase) ? 0
                : name.Contains("Hotfix", StringComparison.OrdinalIgnoreCase) ? 1 : 2;
            (string Name, string Path) best = found
                .OrderBy(f => Rank(f.Name))
                .ThenByDescending(f => f.Name, StringComparer.OrdinalIgnoreCase)
                .First();
            return (best.Path, client);
        }

        /// <summary>True when a Windows standalone build has to run through Proton (a Windows build on Linux).</summary>
        public static bool NeedsProton(string type, string platform) =>
            !OperatingSystem.IsWindows() && type == "standalone" && platform == "windows";

        /// <summary>Why a standalone build can't run on this machine, or null when it can.</summary>
        public static string? UnplayableReason(string type, string platform)
        {
            if (type != "standalone") return null;
            string here = OperatingSystem.IsWindows() ? "windows" : OperatingSystem.IsLinux() ? "linux" : "other";
            if (platform == "any" || platform == here) return null;
            if (NeedsProton(type, platform))
                return FindProton() == null
                    ? "This is a Windows build. It runs through Steam's Proton, which isn't installed - install Proton in Steam (Library > Tools)."
                    : null;
            return "This is a " + platform + " build - it can't run on this computer.";
        }

        /// <summary>Starts a standalone game's executable (directly, or through Proton for a Windows build on Linux). Its own Wine prefix lives under <paramref name="prefixRoot"/>.</summary>
        public static void LaunchStandalone(string gameDir, string exeRelative, string platform, string prefixRoot)
        {
            string exe = Path.GetFullPath(Path.Combine(gameDir, exeRelative));
            if (exe != gameDir && !exe.StartsWith(gameDir + Path.DirectorySeparatorChar, StringComparison.Ordinal))
                throw new InvalidOperationException("the game's executable path is invalid");
            if (!File.Exists(exe)) throw new InvalidOperationException("'" + exeRelative + "' is missing from the install - try reinstalling.");

            if (NeedsProton("standalone", platform))
            {
                (string Proton, string Client)? proton = FindProton()
                    ?? throw new InvalidOperationException("Steam's Proton isn't installed");
                string prefix = Path.Combine(prefixRoot, "prefix");
                Directory.CreateDirectory(prefix);
                var info = new ProcessStartInfo(proton.Value.Proton) { UseShellExecute = false, WorkingDirectory = gameDir };
                info.ArgumentList.Add("run");
                info.ArgumentList.Add(exe);
                info.Environment["STEAM_COMPAT_DATA_PATH"] = prefix;
                info.Environment["STEAM_COMPAT_CLIENT_INSTALL_PATH"] = proton.Value.Client;
                info.Environment.Remove("ELECTRON_RUN_AS_NODE");
                Process.Start(info);
                return;
            }

            if (!OperatingSystem.IsWindows())
            {
                // Make sure a native Linux build is executable (a zip can drop the bit).
                try
                {
                    UnixFileMode mode = File.GetUnixFileMode(exe);
                    if ((mode & (UnixFileMode.UserExecute | UnixFileMode.GroupExecute | UnixFileMode.OtherExecute)) == 0)
                        File.SetUnixFileMode(exe, mode | UnixFileMode.UserExecute | UnixFileMode.GroupExecute | UnixFileMode.OtherExecute);
                }
                catch (Exception) { }
            }
            Process.Start(new ProcessStartInfo(exe) { UseShellExecute = false, WorkingDirectory = gameDir });
        }
    }
}
