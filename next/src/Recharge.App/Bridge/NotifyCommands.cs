using System;
using System.Diagnostics;
using System.Threading.Tasks;
using Recharge.Core.Json;

namespace Recharge.App.Bridge
{
    /// <summary>notify.show {title, body}: a best-effort OS notification (notify-send on Linux, a tray balloon toast via PowerShell on Windows).</summary>
    internal static class NotifyCommands
    {
        internal static Task<JsonNode> Show(JsonObject args)
        {
            string title = Str(args, "title");
            string body = Str(args, "body");
            bool shown = false;
            try { shown = Send(title.Length > 0 ? title : "Recharge", body); }
            catch (Exception) { /* best effort */ }
            var result = new JsonObject();
            result["shown"] = shown ? JsonBool.True : JsonBool.False;
            return Task.FromResult<JsonNode>(result);
        }

        private static string Str(JsonObject args, string key) =>
            args.TryGetValue(key, out JsonNode n) && n is JsonString s ? s.Value : "";

        private static bool Send(string title, string body)
        {
            ProcessStartInfo info;
            if (OperatingSystem.IsWindows())
            {
                // Text goes in through environment variables, so no quoting of user text ever reaches the script.
                info = new ProcessStartInfo("powershell.exe") { UseShellExecute = false, CreateNoWindow = true };
                foreach (string a in new[] { "-NoProfile", "-WindowStyle", "Hidden", "-Command",
                    "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $n=New-Object System.Windows.Forms.NotifyIcon; $n.Icon=[System.Drawing.SystemIcons]::Information; $n.Visible=$true; $n.ShowBalloonTip(5000,$env:RC_TITLE,$env:RC_BODY,'Info'); Start-Sleep -Seconds 6; $n.Dispose()" })
                    info.ArgumentList.Add(a);
                info.Environment["RC_TITLE"] = title;
                info.Environment["RC_BODY"] = string.IsNullOrEmpty(body) ? " " : body;
            }
            else
            {
                info = new ProcessStartInfo("notify-send") { UseShellExecute = false, CreateNoWindow = true };
                info.ArgumentList.Add("--app-name=Recharge");
                info.ArgumentList.Add("--");
                info.ArgumentList.Add(title);
                info.ArgumentList.Add(body);
            }
            using Process? p = Process.Start(info);
            return p is not null;
        }
    }
}
