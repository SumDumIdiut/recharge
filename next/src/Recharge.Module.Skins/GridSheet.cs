using UnityEngine;

namespace Recharge.Module.Skins
{
    // Converts Unity's bottom-up pixels for the Unity-free skin color sampler.
    internal static class GridSheet
    {
        public static byte[] ToBytes(Color32[] pixels)
        {
            var bytes = new byte[pixels.Length * 4];
            for (int i = 0; i < pixels.Length; i++)
            {
                bytes[i * 4] = pixels[i].r;
                bytes[i * 4 + 1] = pixels[i].g;
                bytes[i * 4 + 2] = pixels[i].b;
                bytes[i * 4 + 3] = pixels[i].a;
            }
            return bytes;
        }
    }
}
