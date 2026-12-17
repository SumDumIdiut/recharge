using System;
using System.IO;
using UnityEngine;
using Object = UnityEngine.Object;

namespace Recharge.Module.Maps;

/// <summary>Embedded icons used by the puzzle and its menu buttons.</summary>
public static class PuzzleArt
{
    public static Sprite CreatePiece() => CreateSprite("PuzzlePiece.png");
    public static Sprite CreateStar() => CreateSprite("RainbowStar.png");

    private static Sprite CreateSprite(string name)
    {
        using var source = typeof(PuzzleArt).Assembly.GetManifestResourceStream("Recharge.Module.Maps." + name);
        if (source == null) throw new InvalidOperationException(name + " is missing");
        using var png = new MemoryStream();
        source.CopyTo(png);
        var texture = new Texture2D(2, 2, TextureFormat.RGBA32, false);
        if (!ImageConversion.LoadImage(texture, png.ToArray(), true))
        {
            Object.Destroy(texture);
            throw new InvalidOperationException(name + " could not be decoded");
        }
        texture.wrapMode = TextureWrapMode.Clamp;
        return Sprite.Create(texture, new Rect(0f, 0f, texture.width, texture.height), new Vector2(0.5f, 0.5f),
            100f, 0, SpriteMeshType.FullRect);
    }

    public static void DestroySprite(Sprite sprite)
    {
        if (sprite == null) return;
        Object.Destroy(sprite.texture);
        Object.Destroy(sprite);
    }
}
