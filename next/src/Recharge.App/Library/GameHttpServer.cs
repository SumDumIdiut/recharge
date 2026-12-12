using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Threading.Tasks;

namespace Recharge.App.Library
{
    /// <summary>
    /// A read-only HTTP server on 127.0.0.1 that serves one installed game's folder (a Unity WebGL build is a static site).
    /// A plain file:// load can't set the Content-Encoding header Unity's Brotli (*.br) and gzip (*.gz) files need, so the build
    /// is served from here instead. The address carries a random token made for this run so another program can't guess it;
    /// only GET and HEAD are answered, and nothing outside the game folder is served.
    /// </summary>
    public sealed class GameHttpServer : IDisposable
    {
        private static readonly Dictionary<string, string> Types = new(StringComparer.OrdinalIgnoreCase)
        {
            [".html"] = "text/html; charset=utf-8",
            [".js"] = "application/javascript",
            [".mjs"] = "application/javascript",
            [".css"] = "text/css",
            [".json"] = "application/json",
            [".wasm"] = "application/wasm",
            [".data"] = "application/octet-stream",
            [".png"] = "image/png",
            [".jpg"] = "image/jpeg",
            [".jpeg"] = "image/jpeg",
            [".gif"] = "image/gif",
            [".ico"] = "image/x-icon",
            [".svg"] = "image/svg+xml",
            [".mp3"] = "audio/mpeg",
            [".ogg"] = "audio/ogg",
            [".wav"] = "audio/wav",
            [".txt"] = "text/plain; charset=utf-8",
        };

        private readonly HttpListener _listener;
        private readonly string _root;
        private readonly string _token;

        public int Port { get; }
        /// <summary>The address of the build's index.html (its own randomly-tokened path).</summary>
        public string IndexUrl => "http://127.0.0.1:" + Port + "/" + _token + "/index.html";

        private GameHttpServer(HttpListener listener, int port, string token, string root)
        {
            _listener = listener;
            Port = port;
            _token = token;
            _root = root;
        }

        public static GameHttpServer Start(string gameDir)
        {
            string root = Path.GetFullPath(gameDir);
            byte[] raw = RandomNumberGenerator.GetBytes(16);
            string token = Convert.ToHexString(raw).ToLowerInvariant();
            for (int attempt = 0; attempt < 20; attempt++)
            {
                int port = FreePort();
                var listener = new HttpListener();
                listener.Prefixes.Add("http://127.0.0.1:" + port + "/");
                try { listener.Start(); }
                catch (Exception e) when (e is HttpListenerException || e is SocketException)
                {
                    listener.Close();
                    continue;
                }
                var server = new GameHttpServer(listener, port, token, root);
                _ = Task.Run(server.Loop);
                return server;
            }
            throw new InvalidOperationException("could not start the game server");
        }

        private static int FreePort()
        {
            var probe = new TcpListener(IPAddress.Loopback, 0);
            probe.Start();
            try { return ((IPEndPoint)probe.LocalEndpoint).Port; }
            finally { probe.Stop(); }
        }

        /// <summary>The file a request path maps to inside the game folder, or null when the token or shape is wrong or it escapes the folder.</summary>
        public static string? ResolveFile(string root, string rawPath, string token)
        {
            string path = rawPath;
            int cut = path.IndexOfAny(new[] { '?', '#' });
            if (cut >= 0) path = path.Substring(0, cut);
            string head = "/" + token + "/";
            if (!path.StartsWith(head, StringComparison.Ordinal)) return null;
            string rel;
            try { rel = Uri.UnescapeDataString(path.Substring(head.Length)); }
            catch (Exception) { return null; }
            if (rel.Length == 0 || rel.EndsWith("/", StringComparison.Ordinal)) rel += "index.html";
            string full = Path.GetFullPath(Path.Combine(root, rel.TrimStart('/')));
            if (full != root && !full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.Ordinal)) return null;
            return full;
        }

        private async Task Loop()
        {
            while (_listener.IsListening)
            {
                HttpListenerContext context;
                try { context = await _listener.GetContextAsync().ConfigureAwait(false); }
                catch (Exception e) when (e is HttpListenerException || e is ObjectDisposedException || e is InvalidOperationException) { return; }
                _ = Task.Run(() => Handle(context));
            }
        }

        private void Handle(HttpListenerContext context)
        {
            HttpListenerResponse response = context.Response;
            try
            {
                string method = context.Request.HttpMethod;
                if (method != "GET" && method != "HEAD") { Finish(response, 405, "Method not allowed."); return; }
                string? file = ResolveFile(_root, context.Request.RawUrl ?? "", _token);
                if (file == null) { Finish(response, 403, "Forbidden."); return; }
                if (!File.Exists(file)) { Finish(response, 404, "Not found."); return; }

                string typeName = file;
                if (file.EndsWith(".br", StringComparison.OrdinalIgnoreCase)) { response.Headers["Content-Encoding"] = "br"; typeName = file.Substring(0, file.Length - 3); }
                else if (file.EndsWith(".gz", StringComparison.OrdinalIgnoreCase)) { response.Headers["Content-Encoding"] = "gzip"; typeName = file.Substring(0, file.Length - 3); }
                response.ContentType = Types.TryGetValue(Path.GetExtension(typeName), out string? t) ? t : "application/octet-stream";
                response.Headers["Cache-Control"] = "no-cache";

                using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                response.ContentLength64 = stream.Length;
                if (method == "GET")
                {
                    var buffer = new byte[64 * 1024];
                    int n;
                    while ((n = stream.Read(buffer, 0, buffer.Length)) > 0) response.OutputStream.Write(buffer, 0, n);
                }
                response.Close();
            }
            catch (Exception)
            {
                try { response.Abort(); } catch (Exception) { }
            }
        }

        private static void Finish(HttpListenerResponse response, int code, string message)
        {
            response.StatusCode = code;
            response.ContentType = "text/plain; charset=utf-8";
            byte[] body = System.Text.Encoding.UTF8.GetBytes(message);
            response.ContentLength64 = body.Length;
            response.OutputStream.Write(body, 0, body.Length);
            response.Close();
        }

        public void Dispose()
        {
            try { _listener.Close(); } catch (Exception) { }
        }
    }
}
