using System;
using System.IO;
using System.Runtime.InteropServices;
using Recharge.App.Bridge;
using Recharge.App.Native;
using Recharge.App.Scheme;

namespace Recharge.App
{
    /// <summary>Creates the GTK window and its WebKit view.</summary>
    internal sealed class AppShell
    {
        private static readonly GtkDestroyCallback DestroyCallback = OnDestroy;

        private AppShell(IntPtr window, IntPtr view, BridgeHost bridge)
        {
            Window = window;
            View = view;
            Bridge = bridge;
        }

        internal IntPtr Window { get; }
        internal IntPtr View { get; }
        internal BridgeHost Bridge { get; }

        internal static AppShell Create(AppOptions options)
        {
            string uiRoot = Path.Combine(AppContext.BaseDirectory, "ui");
            string icon = Path.Combine(AppContext.BaseDirectory, "icon.png");

            IntPtr window = Gtk.gtk_window_new(0); // GTK_WINDOW_TOPLEVEL
            Gtk.gtk_window_set_title(window, "Recharge");
            Gtk.gtk_window_set_default_size(window, options.Width, options.Height);
            Gtk.gtk_widget_set_size_request(window, 960, 600);
            if (File.Exists(icon))
            {
                Gtk.gtk_window_set_icon_from_file(window, icon, IntPtr.Zero);
            }

            GObject.g_signal_connect_data(
                window,
                "destroy",
                Marshal.GetFunctionPointerForDelegate(DestroyCallback),
                IntPtr.Zero,
                IntPtr.Zero,
                0);

            UiSchemeHandler.Register(uiRoot);

            IntPtr userContentManager = WebKit.webkit_user_content_manager_new();
            // Tell the UI up front whether WebKit can play audio. When the GStreamer audio sink is
            // missing the event-music code must not create any <audio>, or loading it aborts the
            // whole web process (see Native/GStreamer.cs).
            InjectAudioCapability(userContentManager);
            IntPtr view = WebKit.webkit_web_view_new_with_user_content_manager(userContentManager);

            IntPtr settings = WebKit.webkit_web_view_get_settings(view);
            WebKit.webkit_settings_set_enable_smooth_scrolling(settings, 1);
            // Note: media-stream/WebRTC are intentionally NOT enabled. Voice/calling was removed from
            // the app (2026-12-11) and nothing in the UI uses getUserMedia, so arming WebKitGTK's
            // GStreamer media/WebRTC backend was dead weight that crashed the web process a few seconds
            // after load on systems missing the plugins (or the 2.54 build with no RTCPeerConnection).
            WebKit.webkit_settings_set_enable_developer_extras(
                settings,
                Environment.GetEnvironmentVariable("RECHARGE_DEVTOOLS") == "1" ? 1 : 0);

            var background = new GdkRgba
            {
                Red = 0x11 / 255.0,
                Green = 0x11 / 255.0,
                Blue = 0x11 / 255.0,
                Alpha = 1.0,
            };
            WebKit.webkit_web_view_set_background_color(view, ref background);

            var bridge = new BridgeHost(view, options.EvalLog);
            bridge.Attach(userContentManager);

            Gtk.gtk_container_add(window, view);
            Gtk.gtk_widget_show_all(window);

            return new AppShell(window, view, bridge);
        }

        internal void Load(string uri) => WebKit.webkit_web_view_load_uri(View, uri);

        /// <summary>
        /// A standalone game window (used in --game-dir mode, a separate process): a plain WebKit view on the game's local URL, with
        /// no app bridge or recharge:// scheme. Closing it ends the game process, so it quits the GTK loop like the main window.
        /// </summary>
        internal static void CreateGameWindow(string title, string url, int width, int height)
        {
            string icon = Path.Combine(AppContext.BaseDirectory, "icon.png");
            IntPtr window = Gtk.gtk_window_new(0);
            Gtk.gtk_window_set_title(window, title);
            Gtk.gtk_window_set_default_size(window, width, height);
            Gtk.gtk_widget_set_size_request(window, 640, 400);
            if (File.Exists(icon)) Gtk.gtk_window_set_icon_from_file(window, icon, IntPtr.Zero);

            GObject.g_signal_connect_data(window, "destroy", Marshal.GetFunctionPointerForDelegate(DestroyCallback), IntPtr.Zero, IntPtr.Zero, 0);

            IntPtr view = WebKit.webkit_web_view_new_with_user_content_manager(WebKit.webkit_user_content_manager_new());
            IntPtr settings = WebKit.webkit_web_view_get_settings(view);
            WebKit.webkit_settings_set_enable_smooth_scrolling(settings, 1);
            WebKit.webkit_settings_set_enable_developer_extras(settings, Environment.GetEnvironmentVariable("RECHARGE_DEVTOOLS") == "1" ? 1 : 0);

            var background = new GdkRgba { Red = 0, Green = 0, Blue = 0, Alpha = 1.0 };
            WebKit.webkit_web_view_set_background_color(view, ref background);

            Gtk.gtk_container_add(window, view);
            Gtk.gtk_widget_show_all(window);
            WebKit.webkit_web_view_load_uri(view, url);
        }

        private static void OnDestroy(IntPtr widget, IntPtr userData) => Gtk.gtk_main_quit();

        /// <summary>Injects window.__rechargeAudioSink at document start so the UI knows, before it runs,
        /// whether it may create audio elements (false when WebKit's GStreamer audio sink is missing).</summary>
        private static void InjectAudioCapability(IntPtr userContentManager)
        {
            string js = "window.__rechargeAudioSink = " + (GStreamer.HasAudioSink() ? "true" : "false") + ";";
            IntPtr script = WebKit.webkit_user_script_new(
                js, WebKit.UserContentInjectTopFrame, WebKit.UserScriptInjectAtDocumentStart, IntPtr.Zero, IntPtr.Zero);
            WebKit.webkit_user_content_manager_add_script(userContentManager, script);
            WebKit.webkit_user_script_unref(script);
        }
    }
}
