using System;
using System.IO;
using System.IO.Compression;
using System.Threading.Tasks;
using Recharge.Core.Json;

namespace Recharge.App.Account
{
    /// <summary>
    /// Shares a LOCAL map folder to the hub as a private (unlisted) upload: zips the folder and POSTs it to
    /// /api/submit with visibility=private, returning the new hub id. A private map never appears in the public
    /// library listing - only someone given its id (a multiplayer peer, or later a person it's shared with in a
    /// message) can download it. This is the foundation the in-game multiplayer host flow calls over the link so a
    /// map that was never published can still be played together.
    /// </summary>
    public static class MapShare
    {
        /// <summary>
        /// Zip <paramref name="mapFolder"/> and upload it as a private map. Returns the hub id of the new private
        /// entry. The zip is built in a temp file and deleted afterwards. Throws ArgumentException for a bad folder
        /// and InvalidOperationException for an upload the hub rejected (message is safe to show).
        /// </summary>
        public static async Task<string> UploadPrivateAsync(string mapFolder, string name, string author)
        {
            if (string.IsNullOrWhiteSpace(mapFolder) || !Directory.Exists(mapFolder))
                throw new ArgumentException("That map folder was not found.");
            if (!File.Exists(Path.Combine(mapFolder, "map.json")))
                throw new ArgumentException("That folder is not a map (no map.json).");

            string zip = Path.Combine(Path.GetTempPath(), "rc-share-" + Guid.NewGuid().ToString("N") + ".zip");
            try
            {
                // includeBaseDirectory:false so the archive holds map.json at its root, matching an installed map package.
                ZipFile.CreateFromDirectory(mapFolder, zip, CompressionLevel.Optimal, includeBaseDirectory: false);
                if (new FileInfo(zip).Length > HubSubmit.MaxZipBytes)
                    throw new InvalidOperationException("That map is too large to share (over 200 MB).");

                var fields = new System.Collections.Generic.Dictionary<string, string>
                {
                    ["kind"] = "map",
                    ["name"] = Trimmed(name, "Shared map"),
                    ["author"] = Trimmed(author, "Anonymous"),
                    ["visibility"] = "private",
                };
                JsonNode reply = await HubSubmit.SubmitAsync(fields, zip, Array.Empty<string>()).ConfigureAwait(false);
                if (reply is JsonObject obj && obj.TryGetValue("id", out JsonNode idNode) && idNode is JsonString id && id.Value.Length > 0)
                    return id.Value;
                throw new InvalidOperationException("The hub did not return a map id.");
            }
            finally
            {
                try { if (File.Exists(zip)) File.Delete(zip); } catch (IOException) { /* temp sweep handles it */ }
            }
        }

        private static string Trimmed(string? value, string fallback)
        {
            string v = (value ?? "").Trim();
            if (v.Length == 0) return fallback;
            return v.Length > 80 ? v.Substring(0, 80) : v;
        }
    }
}
