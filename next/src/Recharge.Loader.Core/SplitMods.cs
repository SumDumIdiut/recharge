using System;
using System.Collections.Generic;

namespace Recharge.Loader.Core
{
    /// <summary>
    /// Skinmod (recharge.customskins) and DOTnet (recharge.multiplayer) were built into the loader until 1.1.0 and are mods again,
    /// each with its own repository. Copies older than <see cref="FirstSplitVersion"/> in a Mods folder predate the split
    /// (the old hub mods that the built-in modules once replaced) and are written against the old loader, so they are not loaded.
    /// </summary>
    public static class SplitMods
    {
        public const string SkinmodId = "recharge.customskins";
        public const string DotnetId = "recharge.multiplayer";

        /// <summary>The first version of each split-out mod written for loader 1.1.0.</summary>
        public static readonly Version FirstSplitVersion = new Version(2, 1, 0);

        public static readonly IReadOnlyList<string> Ids = new[] { SkinmodId, DotnetId };

        /// <summary>True for a Skinmod or DOTnet manifest older than the split (or with no readable version).</summary>
        public static bool IsRetired(string? id, string? version)
        {
            if (id == null) return false;
            bool split = false;
            foreach (string s in Ids) if (string.Equals(s, id, StringComparison.OrdinalIgnoreCase)) split = true;
            if (!split) return false;
            return !Version.TryParse(version ?? "", out Version? v) || v < FirstSplitVersion;
        }
    }
}
