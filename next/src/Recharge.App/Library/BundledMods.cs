using System;
using System.IO;
using System.Linq;
using Recharge.Core.Json;

namespace Recharge.App.Library
{
    /// <summary>
    /// Mods that ship with Recharge (Skinmod) and the old copies of Skinmod and DOTnet left over from before they were split out of
    /// the loader (loader 1.1.0). <see cref="Sync"/> runs whenever the loader is installed or the game is started modded:
    /// - each folder under the app's bundled-mods/ is copied into &lt;game&gt;/Recharge/Mods/&lt;folder&gt;/ (only files that differ; the
    ///   mod's data/ and any other file in its folder stay);
    /// - the pre-split DLLs are removed: Skinmod's old RechargeCustomSkins.dll, and an old DOTnet (mod.json version below 2.1.0) with its
    ///   DLL, keeping identity.json / display.json. DOTnet itself is installed from the Library (opt-in).
    /// The loader skips pre-split copies too (Recharge.Loader.Core.SplitMods); this only tidies the folders.
    /// </summary>
    public static class BundledMods
    {
        public const string SkinmodId = "recharge.customskins";
        public const string DotnetId = "recharge.multiplayer";

        /// <summary>The first versions written for loader 1.1.0; anything older is a pre-split copy.</summary>
        public static readonly Version FirstSplitVersion = new Version(2, 1, 0);

        private static readonly string[] OldSkinmodFiles = { "RechargeCustomSkins.dll" };
        private static readonly string[] OldDotnetFiles = { "RechargeMultiplayer.dll" };

        /// <summary>bundled-mods/ next to the app (see Recharge.App.csproj and tools/stage-bundled-mods.sh).</summary>
        public static string DefaultDir() => Path.Combine(AppContext.BaseDirectory, "bundled-mods");

        /// <summary>Copies the bundled mods into the game and removes pre-split copies. Returns how many files it wrote or removed.</summary>
        public static int Sync(string gameDir, string? bundledDir = null)
        {
            string mods = Path.Combine(gameDir, "Recharge", "Mods");
            int changed = 0;
            string from = bundledDir ?? DefaultDir();
            if (Directory.Exists(from))
            {
                foreach (string mod in Directory.GetDirectories(from).OrderBy(d => d, StringComparer.Ordinal))
                {
                    string name = Path.GetFileName(mod);
                    if (!File.Exists(Path.Combine(mod, "mod.json"))) continue;
                    string target = Path.Combine(mods, name);
                    Directory.CreateDirectory(target);
                    foreach (string file in Directory.GetFiles(mod))
                    {
                        string dest = Path.Combine(target, Path.GetFileName(file));
                        byte[] data = File.ReadAllBytes(file);
                        if (File.Exists(dest) && File.ReadAllBytes(dest).AsSpan().SequenceEqual(data)) continue;
                        string tmp = dest + ".rn-tmp";
                        File.WriteAllBytes(tmp, data);
                        File.Move(tmp, dest, true);
                        changed++;
                    }
                }
            }
            changed += RetireOld(mods);
            return changed;
        }

        private static int RetireOld(string mods)
        {
            int removed = 0;
            string skinmod = Path.Combine(mods, SkinmodId);
            // Only once the new Skinmod is in place: its mod.json no longer names the old DLL.
            if (!IsPreSplit(Path.Combine(skinmod, "mod.json")))
                foreach (string f in OldSkinmodFiles) removed += Delete(Path.Combine(skinmod, f));

            string dotnet = Path.Combine(mods, DotnetId);
            string manifest = Path.Combine(dotnet, "mod.json");
            if (File.Exists(manifest) && IsPreSplit(manifest))
            {
                string? entry = EntryAssembly(manifest);
                if (entry != null && entry == Path.GetFileName(entry)) removed += Delete(Path.Combine(dotnet, entry));
                foreach (string f in OldDotnetFiles) removed += Delete(Path.Combine(dotnet, f));
                removed += Delete(manifest);
            }
            return removed;
        }

        /// <summary>True when the mod.json exists and its version is older than the split (or unreadable).</summary>
        private static bool IsPreSplit(string manifest)
        {
            if (!File.Exists(manifest)) return false;
            try
            {
                if (JsonReader.Parse(File.ReadAllText(manifest)) is JsonObject o && o.TryGetValue("version", out JsonNode v) && v is JsonString s
                    && Version.TryParse(s.Value, out Version? version))
                    return version < FirstSplitVersion;
            }
            catch { /* unreadable: treat as old */ }
            return true;
        }

        private static string? EntryAssembly(string manifest)
        {
            try
            {
                if (JsonReader.Parse(File.ReadAllText(manifest)) is JsonObject o && o.TryGetValue("entryAssembly", out JsonNode v) && v is JsonString s && s.Value.Length > 0)
                    return s.Value;
            }
            catch { /* no readable entry */ }
            return null;
        }

        private static int Delete(string path)
        {
            try { if (File.Exists(path)) { File.Delete(path); return 1; } }
            catch { /* best effort; the loader skips pre-split copies anyway */ }
            return 0;
        }
    }
}
