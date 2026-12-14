using System;

namespace Recharge.Loader.Core.Skins
{
    /// <summary>A template fitted to the image dimensions. Frame rows are numbered from the top.</summary>
    public readonly struct SkinSheet
    {
        public int Cols { get; }
        public int Rows { get; }
        private readonly int _imageHeight, _cellSize;
        private readonly double _scaleX, _scaleY;

        internal SkinSheet(int cols, int rows, int imageHeight, int cellSize, double scaleX, double scaleY)
        {
            Cols = cols;
            Rows = rows;
            _imageHeight = imageHeight;
            _cellSize = cellSize;
            _scaleX = scaleX;
            _scaleY = scaleY;
        }

        /// <summary>Frame bounds in Unity's bottom-up pixel coordinates, excluding the gutters.</summary>
        public (int X, int Y, int Width, int Height) Frame(int row, int col)
        {
            int pitch = _cellSize + SkinGrid.Gutter;
            int left = SkinGrid.Gutter + col * pitch;
            int top = SkinGrid.Gutter + row * pitch;
            int x = Scale(left, _scaleX);
            int y = Scale(top, _scaleY);
            int right = Scale(left + _cellSize, _scaleX);
            int bottom = Scale(top + _cellSize, _scaleY);
            return (x, _imageHeight - bottom, right - x, bottom - y);
        }

        private static int Scale(int value, double scale) => (int)Math.Round(value * scale, MidpointRounding.AwayFromZero);
    }

    /// <summary>
    /// The Unity-free maths behind skin sheets, ported from SkinMod's GridSheet / SkinController.
    /// A sheet has a 2px gutter around and between cells. Templates can mark these gutters with magenta guide lines.
    /// Pixel buffers are RGBA, 4 bytes per pixel, rows bottom-up (the order of Unity's Texture2D.GetPixels32).
    /// </summary>
    public static class SkinGrid
    {
        public const int Gutter = 2;
        public const int PlayerCols = 9;
        private const int PlayerCellSize = 256;
        private const int DashCellSize = 128;

        /// <summary>Downloads/Character frames are 256x256; a sheet's cells scale against this.</summary>
        public const float ReferenceCellSize = PlayerCellSize;

        /// <summary>Rows of the player sheet, in order (it must match the static template).</summary>
        public static readonly string[] SupportedRowClipNames = { "Idle", "run", "Fall", "Jump", "wallPose", "Dash" };

        /// <summary>The dash indicator sheet: 7 front frames and 5 back frames, 12x1.</summary>
        public const int DashCols = 12;
        public const int DashRows = 1;
        public const int DashFrontFrames = 7;

        public static bool TryPlayerSheet(int width, int height, out SkinSheet sheet) =>
            TrySheet(width, height, PlayerCols, SupportedRowClipNames.Length, PlayerCellSize, out sheet);

        public static bool TryDashSheet(int width, int height, out SkinSheet sheet) =>
            TrySheet(width, height, DashCols, DashRows, DashCellSize, out sheet);

        // Keep this dimension rule in sync with the app preview (skinThumb.ts).
        private static bool TrySheet(int width, int height, int cols, int rows, int referenceCellSize, out SkinSheet sheet)
        {
            sheet = default;
            if (width <= 0 || height <= 0) return false;

            int pitch = Math.Min((width - 1) / cols, (height - 1) / rows);
            int right = width - cols * pitch;
            int bottom = height - rows * pitch;
            int templateW = cols * (referenceCellSize + Gutter) + Gutter;
            int templateH = rows * (referenceCellSize + Gutter) + Gutter;
            double scaleX = (double)width / templateW;
            double scaleY = (double)height / templateH;
            bool scaled = Math.Min(scaleX, scaleY) * referenceCellSize >= 4
                && Math.Abs((long)width * templateH - (long)height * templateW) <= (templateW + templateH) / 2.0;
            bool fixedGutters = pitch >= Gutter + 4 && right >= 1 && right <= Gutter && bottom >= 1 && bottom <= Gutter;

            // A template drawn at a different frame size keeps both 2px outer gutters.
            // Keep the original coordinates if a native-sized sheet lost an outer pixel.
            if (fixedGutters && (!scaled || pitch == referenceCellSize + Gutter || (right == Gutter && bottom == Gutter)))
            {
                sheet = new SkinSheet(cols, rows, height, pitch - Gutter, 1, 1);
                return true;
            }

            // A resized export scales the gutters and frames together.
            if (!scaled) return false;
            sheet = new SkinSheet(cols, rows, height, referenceCellSize, scaleX, scaleY);
            return true;
        }

        /// <summary>The scale of a sheet's cells against the 256px reference frame.</summary>
        public static float CellScale(int cellW) => cellW / ReferenceCellSize;

        /// <summary>Clamps a row index into [0, rowCount-1].</summary>
        public static int ClampRow(int row, int rowCount) => Math.Max(0, Math.Min(row, Math.Max(0, rowCount - 1)));

        /// <summary>Clamps a frame index into [0, frameCount-1] (a row always has at least one frame).</summary>
        public static int ClampFrame(int frame, int frameCount) => Math.Max(0, Math.Min(frame, Math.Max(1, frameCount) - 1));

        /// <summary>The frame of a looping clip: floor(frac * count), where frac is the repeated normalized time.</summary>
        public static int FrameAt(float normalizedTime, int frameCount)
        {
            int count = Math.Max(1, frameCount);
            double frac = normalizedTime - Math.Floor(normalizedTime);
            return ClampFrame((int)Math.Floor(frac * count), count);
        }

        /// <summary>
        /// The average opaque colour (0..1 per channel) inside the frames or across the whole standalone sprite.
        /// </summary>
        public static bool TryAverageColor(byte[] rgba, int width, int height, SkinSheet sheet, out float r, out float g, out float b)
        {
            long sr = 0, sg = 0, sb = 0;
            int count = 0;
            for (int row = 0; row < Math.Max(1, sheet.Rows); row++)
            {
                for (int col = 0; col < Math.Max(1, sheet.Cols); col++)
                {
                    var (x, y, w, h) = sheet.Cols == 0 ? (0, 0, width, height) : sheet.Frame(row, col);
                    for (int line = y; line < y + h; line++)
                    {
                        int start = (line * width + x) * 4;
                        int end = start + w * 4;
                        for (int i = start; i < end; i += 4)
                        {
                            if (rgba[i + 3] < 200) continue;
                            sr += rgba[i];
                            sg += rgba[i + 1];
                            sb += rgba[i + 2];
                            count++;
                        }
                    }
                }
            }
            if (count == 0)
            {
                r = g = b = 1f;
                return false;
            }
            r = sr / 255f / count;
            g = sg / 255f / count;
            b = sb / 255f / count;
            return true;
        }

        /// <summary>The column of a dash indicator frame: front frames 0..6, then back frames 0..4, on one row. -1 past the sheet.</summary>
        public static int DashColumn(bool back, int frame)
        {
            if (frame < 0) return -1;
            int col = back ? DashFrontFrames + frame : frame;
            return col < DashCols ? col : -1;
        }
    }
}
