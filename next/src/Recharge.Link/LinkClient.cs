using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;
using Recharge.Core.Json;

namespace Recharge.Link;

/// <summary>The game's end of the channel (RechargeLoader 2): connects to the app, runs intents, publishes state, reconnects on its own.</summary>
public sealed class LinkClient : IDisposable
{
    public const string EnvironmentVariable = "RECHARGE_LINK";

    private readonly LinkOptions _opt;
    private readonly object _gate = new object();
    private readonly CancellationTokenSource _cts = new CancellationTokenSource();
    private readonly HashSet<string> _deferredIntents = new HashSet<string>(StringComparer.Ordinal);
    private readonly Dictionary<string, Func<JsonNode, Task>> _handlers = new Dictionary<string, Func<JsonNode, Task>>(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, TaskCompletionSource<JsonObject>> _pendingRequests =
        new ConcurrentDictionary<string, TaskCompletionSource<JsonObject>>();
    private readonly Dictionary<string, JsonNode> _state = new Dictionary<string, JsonNode>(StringComparer.Ordinal);
    private long _nextRequest;
    private readonly TaskCompletionSource<bool> _firstConnect = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
    private int _port;
    private string _token;
    private LinkChannel? _channel;
    private Task _loop = Task.CompletedTask;
    private bool _started;
    private bool _disposed;

    public LinkClient(int port, string token, LinkOptions? options = null)
    {
        _port = port;
        _token = token;
        _opt = options ?? new LinkOptions();
    }

    /// <summary>Reads <c>RECHARGE_LINK=&lt;port&gt;:&lt;token&gt;</c>; null when the game wasn't launched by the app.</summary>
    public static LinkClient? FromEnvironment(LinkOptions? options = null) =>
        Parse(Environment.GetEnvironmentVariable(EnvironmentVariable), options);

    public static LinkClient? Parse(string? value, LinkOptions? options = null)
    {
        if (string.IsNullOrEmpty(value)) return null;
        int i = value!.IndexOf(':');
        if (i <= 0 || i == value.Length - 1) return null;
        if (!int.TryParse(value.Substring(0, i), out var port) || port < 1 || port > 65535) return null;
        return new LinkClient(port, value.Substring(i + 1), options);
    }

    public bool IsConnected { get { lock (_gate) return _channel != null; } }

    public event Action? Connected;
    public event Action? Disconnected;

    /// <summary>Points the client at a new server (a restarted app has a new port); takes effect on the next attempt.</summary>
    public void SetEndpoint(int port, string token)
    {
        lock (_gate) { _port = port; _token = token; }
    }

    public void OnIntent(string kind, Func<JsonNode, Task> handler) => OnIntent(kind, handler, false);

    /// <summary>A deferred intent can take longer than the heartbeat timeout; keep reading the channel while it runs.</summary>
    public void OnIntent(string kind, Func<JsonNode, Task> handler, bool deferred)
    {
        lock (_gate)
        {
            _handlers[kind] = handler;
            if (deferred) _deferredIntents.Add(kind); else _deferredIntents.Remove(kind);
        }
    }

    public void OnIntent(string kind, Action<JsonNode> handler) =>
        OnIntent(kind, a => { handler(a); return Task.CompletedTask; });

    /// <summary>Starts connecting (and reconnecting every <see cref="LinkOptions.ReconnectInterval"/>); completes true once the first connection is up, false if cancelled or disposed first.</summary>
    public Task<bool> ConnectAsync(CancellationToken ct = default)
    {
        lock (_gate)
        {
            if (_disposed) throw new ObjectDisposedException(nameof(LinkClient));
            if (!_started)
            {
                _started = true;
                _loop = Task.Run(RunLoop);
            }
        }
        if (!ct.CanBeCanceled) return _firstConnect.Task;
        return WaitFirst(ct);
    }

    private async Task<bool> WaitFirst(CancellationToken ct)
    {
        var cancelled = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        using (ct.Register(() => cancelled.TrySetResult(false)))
        {
            var done = await Task.WhenAny(_firstConnect.Task, cancelled.Task).ConfigureAwait(false);
            return await done.ConfigureAwait(false);
        }
    }

    /// <summary>Records the value (replayed on every reconnect) and sends it if connected.</summary>
    public async Task SetStateAsync(string key, JsonNode value)
    {
        LinkChannel? ch;
        lock (_gate) { _state[key] = value; ch = _channel; }
        if (ch != null) await ch.SendAsync(StateMsg(key, value)).ConfigureAwait(false);
    }

    private static JsonObject StateMsg(string key, JsonNode value)
    {
        var m = Frames.Msg("state");
        m["key"] = new JsonString(key);
        m["value"] = value;
        return m;
    }

    /// <summary>
    /// Asks the app to run a request and waits for its result (the one game→app call direction, mirroring the app's
    /// intents). Returns the app's result node. Throws InvalidOperationException when not connected, on a timeout, a
    /// disconnect, or when the app's handler reported an error (its message is carried through).
    /// </summary>
    public async Task<JsonNode> RequestAsync(string kind, JsonNode? args, TimeSpan timeout)
    {
        LinkChannel? ch;
        lock (_gate) ch = _channel;
        var id = "r" + Interlocked.Increment(ref _nextRequest).ToString();
        if (ch == null) throw new InvalidOperationException("not connected to the app");
        var tcs = new TaskCompletionSource<JsonObject>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pendingRequests[id] = tcs;
        var msg = Frames.Msg("request");
        msg["id"] = new JsonString(id);
        msg["kind"] = new JsonString(kind);
        msg["args"] = args ?? JsonNull.Instance;
        try
        {
            if (!await ch.SendAsync(msg).ConfigureAwait(false))
            {
                _pendingRequests.TryRemove(id, out _);
                throw new InvalidOperationException("not connected to the app");
            }
            var done = await Task.WhenAny(tcs.Task, Task.Delay(timeout)).ConfigureAwait(false);
            if (done != tcs.Task)
            {
                _pendingRequests.TryRemove(id, out _);
                throw new InvalidOperationException("the app did not answer in time");
            }
            JsonObject reply = tcs.Task.Result;
            bool ok = reply.TryGetValue("ok", out var okNode) && okNode is JsonBool b && b.Value;
            if (!ok) throw new InvalidOperationException(Frames.Str(reply, "error") ?? "the app could not do that");
            return reply.TryGetValue("result", out var r) ? r : JsonNull.Instance;
        }
        catch (InvalidOperationException) { throw; }
        catch (Exception e)
        {
            _pendingRequests.TryRemove(id, out _);
            throw new InvalidOperationException(e.Message);
        }
    }

    private void FailPendingRequests(string reason)
    {
        foreach (var kv in _pendingRequests)
            if (_pendingRequests.TryRemove(kv.Key, out var tcs))
            {
                var err = Frames.Msg("response");
                err["ok"] = JsonBool.False;
                err["error"] = new JsonString(reason);
                tcs.TrySetResult(err);
            }
    }

    private async Task RunLoop()
    {
        while (!_cts.IsCancellationRequested)
        {
            var closed = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            LinkChannel? ch = null;
            try { ch = await TryConnect(closed).ConfigureAwait(false); }
            catch (Exception) { }
            if (ch != null)
            {
                try { await closed.Task.ConfigureAwait(false); } catch (Exception) { }
                ch.Dispose();
            }
            try { await Task.Delay(_opt.ReconnectInterval, _cts.Token).ConfigureAwait(false); }
            catch (Exception) { return; }
        }
    }

    private async Task<LinkChannel?> TryConnect(TaskCompletionSource<bool> closed)
    {
        int port; string token;
        lock (_gate) { port = _port; token = _token; }
        var tcp = new TcpClient();
        bool handedOver = false;
        try
        {
            using (_cts.Token.Register(() => { try { tcp.Close(); } catch (Exception) { } }))
            using (var timeout = new CancellationTokenSource(_opt.HelloTimeout + _opt.HelloTimeout))
            using (timeout.Token.Register(() => { try { tcp.Close(); } catch (Exception) { } }))
            {
                await tcp.ConnectAsync(IPAddress.Loopback, port).ConfigureAwait(false);
                var stream = tcp.GetStream();
                var hello = Frames.Msg("hello");
                hello["v"] = JsonNumber.From(1);
                hello["role"] = new JsonString("game");
                hello["token"] = new JsonString(token);
                await Frames.WriteAsync(stream, hello, _opt.MaxFrameBytes, _cts.Token).ConfigureAwait(false);
                var reply = await Frames.ReadAsync(stream, _opt.MaxFrameBytes, _cts.Token).ConfigureAwait(false);
                if (reply == null || Frames.Str(reply, "t") != "welcome") return null;
            }
            LinkChannel? channel = null;
            channel = new LinkChannel(tcp, _opt, OnMessage, () =>
            {
                bool was;
                lock (_gate) { was = ReferenceEquals(_channel, channel); if (was) _channel = null; }
                FailPendingRequests("disconnected from the app");
                closed.TrySetResult(true);
                if (was) Raise(Disconnected);
            });
            KeyValuePair<string, JsonNode>[] replay;
            lock (_gate)
            {
                _channel = channel;
                replay = new KeyValuePair<string, JsonNode>[_state.Count];
                int n = 0;
                foreach (var kv in _state) replay[n++] = kv;
            }
            handedOver = true;
            channel.Start();
            foreach (var kv in replay) await channel.SendAsync(StateMsg(kv.Key, kv.Value)).ConfigureAwait(false);
            _firstConnect.TrySetResult(true);
            Raise(Connected);
            return channel;
        }
        finally
        {
            if (!handedOver) { try { tcp.Close(); } catch (Exception) { } }
        }
    }

    private async Task OnMessage(JsonObject msg)
    {
        if (Frames.Str(msg, "t") == "response")
        {
            var rid = Frames.Str(msg, "id");
            if (rid != null && _pendingRequests.TryRemove(rid, out var rtcs)) rtcs.TrySetResult(msg);
            return;
        }
        if (Frames.Str(msg, "t") != "intent") return;
        var id = Frames.Str(msg, "id");
        var kind = Frames.Str(msg, "kind");
        if (id == null) return;
        Func<JsonNode, Task>? handler = null;
        LinkChannel? ch;
        bool deferred;
        lock (_gate)
        {
            ch = _channel;
            if (kind != null) _handlers.TryGetValue(kind, out handler);
            deferred = kind != null && _deferredIntents.Contains(kind);
        }
        var args = msg.TryGetValue("args", out var a) ? a : JsonNull.Instance;
        var reply = ReplyToIntentAsync(ch, id, handler, args);
        if (!deferred) await reply.ConfigureAwait(false);
    }

    private static async Task ReplyToIntentAsync(LinkChannel? ch, string id, Func<JsonNode, Task>? handler, JsonNode args)
    {
        var ack = Frames.Msg("ack");
        ack["id"] = new JsonString(id);
        if (handler == null)
        {
            ack["ok"] = JsonBool.False;
            ack["error"] = new JsonString("unknown intent");
        }
        else
        {
            try
            {
                await handler(args).ConfigureAwait(false);
                ack["ok"] = JsonBool.True;
            }
            catch (Exception e)
            {
                ack["ok"] = JsonBool.False;
                ack["error"] = new JsonString(e.Message);
            }
        }
        if (ch != null) await ch.SendAsync(ack).ConfigureAwait(false);
    }
    private static void Raise(Action? a)
    {
        try { a?.Invoke(); } catch (Exception) { }
    }

    public void Dispose()
    {
        LinkChannel? ch;
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            ch = _channel;
        }
        try { _cts.Cancel(); } catch (ObjectDisposedException) { }
        _firstConnect.TrySetResult(false);
        FailPendingRequests("the link was closed");
        ch?.Dispose();
        try { _loop.Wait(3000); } catch (Exception) { }
        _cts.Dispose();
    }
}
