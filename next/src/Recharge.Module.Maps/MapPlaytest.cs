using System;
using System.Collections;
using System.IO;
using System.Threading.Tasks;
using Recharge.Loader.Core.Maps;
using Recharge.ModApi;
using UnityEngine;

namespace Recharge.Module.Maps;

// Editor tests use their own disposable native-format save every time. The normal map transition
// handles saving the previous map, clearing its objects, and building the newly saved definition.
internal static class MapPlaytest
{
    private static Task _active;

    public static Task Start(string mapId)
    {
        if (_active != null && !_active.IsCompleted)
            throw new InvalidOperationException("A map test is already loading.");
        if (string.IsNullOrWhiteSpace(mapId) || mapId == "." || mapId == ".." ||
            mapId.IndexOfAny(new[] { '/', '\\', '\0' }) >= 0 || Path.IsPathRooted(mapId))
            throw new ArgumentException("The test needs a map folder name.");
        var result = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        _active = result.Task;
        try { MapManager.GetOrCreate().StartCoroutine(Guard(Run(mapId, result), result)); }
        catch (Exception e) { result.TrySetException(e); }
        return _active;
    }

    // As with the door transition, an unexpected coroutine exception must reach the waiting app.
    private static IEnumerator Guard(IEnumerator inner, TaskCompletionSource<bool> result)
    {
        try
        {
            while (true)
            {
                bool more;
                try { more = inner.MoveNext(); }
                catch (Exception e) { result.TrySetException(e); yield break; }
                if (!more) yield break;
                yield return inner.Current;
            }
        }
        finally { (inner as IDisposable)?.Dispose(); }
    }

    private static IEnumerator Run(string mapId, TaskCompletionSource<bool> result)
    {
        // The loader is initialized during the menu's Awake. An app request can arrive before
        // that menu or the native save redirects have had a chance to initialize.
        yield return null;
        float until = Time.realtimeSinceStartup + 15f;
        pauseMenuScript menu;
        while ((menu = PauseMenuHelper.FindMenu()) == null || !SaveSlots.HasHooks || DoorTransition.Busy ||
            MapManager.Pending || Reflect.GetField<bool>(menu, "changingSceneNow"))
        {
            if (Time.realtimeSinceStartup >= until)
            {
                result.TrySetException(new InvalidOperationException(!SaveSlots.HasHooks
                    ? "IGTAP's save hooks aren't ready. Repair the loader and restart IGTAP."
                    : "IGTAP is still changing scenes. Wait for it to finish and try again."));
                yield break;
            }
            yield return null;
        }

        SaveSession session = null;
        bool loaded = false, finished = false;
        Action<object> onLoaded = payload => { if (payload as string == mapId) loaded = true; };
        Action onReady = () => finished = true;
        var events = MapEvents.Host.Events;
        events.On(MapRules.LoadedEvent, onLoaded);
        MapManager.MapReady += onReady;
        try
        {
            try
            {
                var definition = MapDefinition.Read(mapId);
                if (definition?.Groups == null || definition.Groups.Count == 0)
                    throw new InvalidOperationException("The selected map could not be loaded.");
                session = SaveSlots.PrepareTest(mapId, definition.Player != null);
                MapManager.Instance.PlayMap(mapId, menu, true, session);
            }
            catch (Exception e) { result.TrySetException(e); }
            if (result.Task.IsCompleted) yield break;

            until = Time.realtimeSinceStartup + 85f;
            while (!finished || DoorTransition.Busy)
            {
                if (Time.realtimeSinceStartup >= until)
                {
                    result.TrySetException(new TimeoutException("The map did not finish loading in IGTAP."));
                    yield break;
                }
                yield return null;
            }
            if (loaded && MapManager.CurrentMapId == mapId && SaveSlots.Active == session)
                result.TrySetResult(true);
            else result.TrySetException(new InvalidOperationException("IGTAP could not build the selected map."));
        }
        finally
        {
            events.Off(MapRules.LoadedEvent, onLoaded);
            MapManager.MapReady -= onReady;
            if (session != null && SaveSlots.Active != session && !DoorTransition.Busy && !MapManager.Pending)
                SaveSlots.Discard(session);
        }
    }
}
