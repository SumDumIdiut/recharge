using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using UnityEngine;

namespace Recharge.Module.Maps;


// Per-world signal receivers. A signal belongs to a configured one-shot
// trigger/node, rather than a physics overlap or a particular map coordinate.
internal sealed class MapTradeSignals
{
    private readonly Dictionary<string, List<(Component owner, Action<Movement, bool> fire, Func<bool> available)>> _receivers = new Dictionary<string, List<(Component, Action<Movement, bool>, Func<bool>)>>();
    private MapTradeSignalRunner _runner;

    public void Add(string name, Component owner, Action<Movement, bool> fire, Func<bool> available = null)
    {
        if (string.IsNullOrWhiteSpace(name)) return;
        if (!_receivers.TryGetValue(name, out var list)) _receivers[name] = list = new List<(Component, Action<Movement, bool>, Func<bool>)>();
        list.Add((owner, fire, available));
    }

    public bool Has(string name) => !string.IsNullOrEmpty(name) && _receivers.TryGetValue(name, out var list) && list.Any(r => r.owner != null && (r.available == null || r.available()));

    // A named receiver may itself be hidden by a group. Its coroutine still
    // belongs to the loaded map and must be able to finish the requested move.
    public Coroutine Start(MapWorld world, IEnumerator routine)
    {
        if (_runner == null) _runner = world.Root.gameObject.AddComponent<MapTradeSignalRunner>();
        return _runner.StartCoroutine(routine);
    }

    public void Fire(string name, Movement player, bool restoring = false)
    {
        if (string.IsNullOrEmpty(name) || !_receivers.TryGetValue(name, out var list)) return;
        foreach (var receiver in list.ToList())
        {
            if (receiver.owner == null || (receiver.available != null && !receiver.available())) continue;
            try { receiver.fire(player, restoring); }
            catch (Exception e) { Debug.LogWarning("[RechargeMaps] trade signal '" + name + "': " + e.Message); }
        }
    }
}

internal sealed class MapTradeSignalRunner : MonoBehaviour { }
