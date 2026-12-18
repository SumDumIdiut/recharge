using System;
using System.Runtime.InteropServices;

namespace Recharge.App.Native
{
    /// <summary>
    /// A tiny GStreamer probe. WebKitGTK plays all HTML5 audio through GStreamer, and when the
    /// "autoaudiosink" element (shipped in gst-plugins-good) is missing it fails to build the audio
    /// pipeline, connects a signal to a NULL element, and aborts the whole WebKitWebProcess. So before
    /// the UI ever creates an &lt;audio&gt; element we check the sink exists; if it doesn't, the UI is told
    /// to leave audio alone entirely. libgstreamer is always present here because WebKitGTK links it.
    /// </summary>
    internal static class GStreamer
    {
        private const string Lib = "libgstreamer-1.0.so.0";

        // gboolean gst_init_check(int *argc, char **argv[], GError **err) - NULL args are valid.
        [DllImport(Lib)]
        private static extern int gst_init_check(IntPtr argc, IntPtr argv, IntPtr err);

        // GstElementFactory *gst_element_factory_find(const gchar *name) - transfer full, so unref it.
        [DllImport(Lib)]
        private static extern IntPtr gst_element_factory_find([MarshalAs(UnmanagedType.LPUTF8Str)] string name);

        [DllImport(Lib)]
        private static extern void gst_object_unref(IntPtr obj);

        /// <summary>
        /// True if WebKit can build an audio pipeline (the "autoaudiosink" element is installed).
        /// Fails OPEN (true) if GStreamer can't be probed at all, so audio is never suppressed on a
        /// healthy system — a system without libgstreamer couldn't run WebKit's media anyway.
        /// </summary>
        internal static bool HasAudioSink()
        {
            try
            {
                gst_init_check(IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
                IntPtr factory = gst_element_factory_find("autoaudiosink");
                if (factory == IntPtr.Zero) return false;
                gst_object_unref(factory);
                return true;
            }
            catch
            {
                return true;
            }
        }
    }
}
