using System;
using System.Globalization;
using System.Net;
using System.Text;

namespace Recharge.Net
{
    /// <summary>The connection rule: port 443 on a domain name is the public wss relay; plain ws is for loopback only.</summary>
    public static class NetUri
    {
        public const string DefaultHost = "codecade.co.za";
        public const int DefaultPort = 443;

        /// <summary>True for a loopback host (any port, local dev and tests), or a DNS name on port 443. Raw non-loopback IP literals are never allowed, so a crafted address cannot point a client at an arbitrary server.</summary>
        public static bool IsAllowedHost(string? host, int port)
        {
            if (string.IsNullOrWhiteSpace(host)) return false;
            string h = host!.Trim();
            if (h.Length > 2 && h[0] == '[' && h[h.Length - 1] == ']') h = h.Substring(1, h.Length - 2);
            if (h.Equals("localhost", StringComparison.OrdinalIgnoreCase)) return true;
            if (IPAddress.TryParse(h, out var ip)) return IPAddress.IsLoopback(ip);
            if (h.IndexOf(':') >= 0) return false;
            return port == 443;
        }

        public static Uri For(string host, int port)
        {
            if (!IsAllowedHost(host, port)) throw new ArgumentException("relay must be a domain name over wss");
            return port == 443
                ? new Uri("wss://" + host + "/dotnet")
                : new Uri("ws://" + host + ":" + port.ToString(CultureInfo.InvariantCulture) + "/");
        }
    }

    /// <summary>Cleaning of anything from the wire that is meant for display (TextMeshPro rich text).</summary>
    public static class NetText
    {
        public const string DefaultNameColor = "#FFFFFF";
        public const string DefaultDotColor = "#3399FF";

        /// <summary>Replaces &lt; and &gt; with the full-width forms so a name cannot inject rich-text tags.</summary>
        public static string SanitizeForRichText(string? s)
            => string.IsNullOrEmpty(s) ? (s ?? "") : s!.Replace('<', '＜').Replace('>', '＞');

        /// <summary>The client's colour check: exactly seven characters starting with '#'.</summary>
        public static bool IsValidColor(string? c)
            => !string.IsNullOrEmpty(c) && c!.Length == 7 && c[0] == '#';

        public static string ColorOr(string? c, string fallback) => IsValidColor(c) ? c! : fallback;

        /// <summary>"name: text" with the name coloured when the colour is trusted; both parts sanitised.</summary>
        public static string FormatChatLine(string? from, string? fromColor, string? text)
        {
            var safeFrom = SanitizeForRichText(from ?? "?");
            var safeText = SanitizeForRichText(text ?? "");
            var namePart = IsValidColor(fromColor) ? "<color=" + fromColor + ">" + safeFrom + "</color>" : safeFrom;
            return namePart + ": " + safeText;
        }
    }
}
