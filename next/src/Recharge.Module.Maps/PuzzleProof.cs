using System;
using System.Collections.Generic;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Recharge.Module.Maps;

internal static class PuzzleProof
{
    public const int TimedCourse = 2139;
    public const int ModsPage = 16857;
    public const int ReverseCourse = 16;

    public static Dictionary<int, string> ForAccount(ulong steamId) => new Dictionary<int, string>
    {
        [TimedCourse] = Create(steamId, TimedCourse),
        [ModsPage] = Create(steamId, ModsPage),
        [ReverseCourse] = Create(steamId, ReverseCourse),
    };

    // Keep this format and the assigned puzzle numbers stable across versions.
    // Proofs bind progress to an account, but are deliberately reproducible offline.
    private static string Create(ulong steamId, int secret)
    {
        if (steamId == 0) throw new ArgumentOutOfRangeException(nameof(steamId));
        var input = "recharge-puzzle-v1:" + steamId.ToString(CultureInfo.InvariantCulture) + ":"
            + secret.ToString(CultureInfo.InvariantCulture);
        using var sha = SHA256.Create();
        return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(input))).Replace("-", "").ToLowerInvariant();
    }
}
