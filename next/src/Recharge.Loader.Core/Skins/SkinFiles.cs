using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using Recharge.Core.Json;

namespace Recharge.Loader.Core.Skins
{
    public enum IndicatorKind { Dash, DoubleJump }

    /// <summary>One skin folder with a usable player image.</summary>
    public sealed class SkinFolder
    {
        public SkinFolder(string folderName, string displayName, string imagePath)
        {
            FolderName = folderName;
            DisplayName = displayName;
            ImagePath = imagePath;
        }

        public string FolderName { get; }
        public string DisplayName { get; }
        public string ImagePath { get; }
    }

    /// <summary>
    /// What is in a skin folder: the player image plus optional dash / double-jump indicator images,
    /// which must never be mistaken for the player image (ported from SkinMod's SkinFiles).
    /// </summary>
    public static class SkinFiles
    {
        public const string HubMetaFile = ".recharge-hub-meta.json";

        private static readonly string[] ImageExtensions = { ".png", ".jpg", ".jpeg" };
        // Krita (.kra) and OpenRaster (.ora) are accepted for the player sheet only
        // (they carry a flattened "mergedimage.png" we extract) - not for the small
        // dash/double-jump indicator images, which the overlay loads as raw PNG/JPEG.
        private static readonly string[] PlayerImageExtensions = { ".png", ".jpg", ".jpeg", ".kra", ".ora" };
        private static readonly string[] DashNames = { "dash" };
        private static readonly string[] DoubleJumpNames = { "doublejump", "double-jump", "double_jump", "jump" };

        private static bool IsImage(string path) =>
            ImageExtensions.Contains(Path.GetExtension(path), StringComparer.OrdinalIgnoreCase);

        private static bool IsPlayerImage(string path) =>
            PlayerImageExtensions.Contains(Path.GetExtension(path), StringComparer.OrdinalIgnoreCase);

        /// <summary>
        /// The decodable PNG/JPEG bytes for a player image. Krita (.kra) and
        /// OpenRaster (.ora) files are ZIP archives holding a flattened
        /// "mergedimage.png" preview, which is pulled out here so an artist can
        /// drop their working file straight into a skin folder. Other formats are
        /// returned unchanged.
        /// </summary>
        public static byte[] ReadPlayerImageBytes(string path)
        {
            var ext = Path.GetExtension(path);
            if (ext.Equals(".kra", StringComparison.OrdinalIgnoreCase) ||
                ext.Equals(".ora", StringComparison.OrdinalIgnoreCase))
            {
                using (var fs = File.OpenRead(path))
                using (var zip = new ZipArchive(fs, ZipArchiveMode.Read))
                {
                    var entry = zip.GetEntry("mergedimage.png")
                        ?? zip.Entries.FirstOrDefault(e =>
                            e.Name.Equals("mergedimage.png", StringComparison.OrdinalIgnoreCase));
                    if (entry == null)
                        throw new InvalidDataException(
                            "'" + Path.GetFileName(path) + "' has no mergedimage.png inside - export a flattened PNG instead");
                    using (var s = entry.Open())
                    using (var ms = new MemoryStream())
                    {
                        s.CopyTo(ms);
                        return ms.ToArray();
                    }
                }
            }
            return File.ReadAllBytes(path);
        }

        private static string[] NamesFor(IndicatorKind kind) => kind == IndicatorKind.Dash ? DashNames : DoubleJumpNames;

        private static bool IsIndicatorImage(string path)
        {
            var stem = Path.GetFileNameWithoutExtension(path);
            return DashNames.Concat(DoubleJumpNames).Contains(stem, StringComparer.OrdinalIgnoreCase);
        }

        public static string? FindPlayerImage(string folder) =>
            Directory.EnumerateFiles(folder).OrderBy(f => f, StringComparer.OrdinalIgnoreCase)
                .FirstOrDefault(f => IsPlayerImage(f) && !IsIndicatorImage(f));

        public static string? FindIndicatorImage(string folder, IndicatorKind kind)
        {
            var names = NamesFor(kind);
            return Directory.EnumerateFiles(folder).OrderBy(f => f, StringComparer.OrdinalIgnoreCase)
                .FirstOrDefault(f => IsImage(f) && names.Contains(Path.GetFileNameWithoutExtension(f), StringComparer.OrdinalIgnoreCase));
        }

        /// <summary>
        /// Skins downloaded by the app live in a slugged folder ("Colon (:)" becomes "colon"); the name they were
        /// published under is kept in a meta file next to them. Null when there is none or it is unreadable.
        /// </summary>
        public static string? ReadDisplayName(string folder)
        {
            try
            {
                var path = Path.Combine(folder, HubMetaFile);
                if (!File.Exists(path)) return null;
                if (!(JsonReader.Parse(File.ReadAllText(path)) is JsonObject o)) return null;
                if (!o.TryGetValue("name", out var n) || !(n is JsonString s)) return null;
                return string.IsNullOrWhiteSpace(s.Value) ? null : s.Value.Trim();
            }
            catch (Exception)
            {
                return null; // unreadable meta: fall back to the folder name
            }
        }

        /// <summary>
        /// The skins in a skins directory that have a player image, ordered by display name then path, as the
        /// pause menu lists them. Folders without an image are reported through <paramref name="skipped"/>.
        /// </summary>
        public static List<SkinFolder> List(string skinsDir, Action<string>? skipped = null)
        {
            var found = new List<(string path, string display)>();
            foreach (var folder in Directory.EnumerateDirectories(skinsDir))
                found.Add((folder, ReadDisplayName(folder) ?? Path.GetFileName(folder)));
            var result = new List<SkinFolder>();
            foreach (var (path, display) in found
                .OrderBy(f => f.display, StringComparer.OrdinalIgnoreCase)
                .ThenBy(f => f.path, StringComparer.OrdinalIgnoreCase))
            {
                var image = FindPlayerImage(path);
                var name = Path.GetFileName(path);
                if (image == null)
                {
                    skipped?.Invoke(name);
                    continue;
                }
                result.Add(new SkinFolder(name, display, image));
            }
            return result;
        }

        /// <summary>The index in <paramref name="skins"/> of the named folder (exact match), or -1.</summary>
        public static int IndexOf(IReadOnlyList<SkinFolder> skins, string? folder)
        {
            if (folder == null) return -1;
            for (int i = 0; i < skins.Count; i++)
                if (skins[i].FolderName == folder) return i;
            return -1;
        }
    }
}
