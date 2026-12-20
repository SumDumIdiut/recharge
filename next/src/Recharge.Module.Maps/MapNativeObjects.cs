using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Newtonsoft.Json.Linq;
using Recharge.Loader.Core.Maps;
using Recharge.ModApi;
using UnityEngine;

namespace Recharge.Module.Maps;

// Dedicated editor objects use the game's own components and animations. Copy
// from the live level, including inactive areas, and configure before waking up.
internal static class MapNativeObjects
{
    private const BindingFlags Any = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
    private static readonly FieldInfo Up = typeof(TeleporterScript).GetField("upTeleporter", Any);
    private static readonly FieldInfo Down = typeof(TeleporterScript).GetField("downTeleporter", Any);

    private static T Source<T>(Func<T, bool> matches) where T : Component => Resources.FindObjectsOfTypeAll<T>()
        .Where(c => c != null && c.gameObject.scene.IsValid() && !MapWorld.IsMapObject(c.transform) && matches(c))
        .OrderByDescending(c => MapWorld.SceneRank(c.transform)).FirstOrDefault();

    private static bool Named(Component c, string name) => c.name == name || c.name.StartsWith(name + " (", StringComparison.Ordinal);

    private static GameObject Copy(MapWorld w, JObject obj, Transform source)
    {
        if (source == null) throw new Exception("native object template not found");
        var clone = UnityEngine.Object.Instantiate(source.gameObject, w.Staging, false);
        clone.name = source.name;
        clone.SetActive(false);
        clone.transform.SetParent(w.Root, false);
        clone.transform.position = w.Point(obj);
        clone.transform.rotation = source.rotation;
        clone.transform.localScale = source.lossyScale;
        return clone;
    }

    private static void Finish(MapWorld w, JObject obj, GameObject clone)
    {
        MapGroups.Add(w, obj, clone);
        if (obj["order"] != null) w.Stacked.Add((obj["order"].Value<int>(), clone));
        if (obj["behind"]?.Value<bool>() == true) (obj["depth"]?.Value<int>() == 2 ? w.BehindWalls : w.Behind).Add(clone);
        clone.SetActive(true);
    }

    internal static JiggleDropScript OrbSource(string variant)
    {
        var name = variant switch
        {
            "jump" => "JumpResetter",
            "full" => "FullResetter",
            _ => "DashResetter",
        };
        return Source<JiggleDropScript>(c => Named(c, name));
    }

    internal static TeleporterScript TeleporterSource() => Source<TeleporterScript>(c => c.teleportPosition != null && c.teleportPosition.IsChildOf(c.transform));

    public static void SpawnOrb(MapWorld w, JObject obj)
    {
        var source = OrbSource(obj["variant"]?.Value<string>());
        var clone = Copy(w, obj, source?.transform);
        MapUpgrades.PrepareRefresher(clone);
        Finish(w, obj, clone);
    }

    public static void SpawnTeleporter(MapWorld w, JObject obj)
    {
        var source = TeleporterSource();
        var clone = Copy(w, obj, source?.transform);
        var device = clone.GetComponent<TeleporterScript>();
        // A placed endpoint must never retain links to the base game's network.
        Up.SetValue(device, null);
        Down.SetValue(device, null);
        var hide = typeof(TeleporterScript).GetField("objectsToDeactivateIfDisabled", Any);
        if (hide.GetValue(device) is GameObject[] objects)
            hide.SetValue(device, objects.Where(g => g != null && g.transform.IsChildOf(device.transform)).ToArray());
        w.NativeTeleports.Add((device, obj));
        Finish(w, obj, clone);
    }

    // Both endpoints must name each other, even for hand-edited map files.
    // Duplicate ids and incomplete links leave the devices disconnected.
    public static void WireTeleporters(MapWorld w)
    {
        var endpoints = w.NativeTeleports.Where(t => t.device != null && !string.IsNullOrEmpty(t.cfg["id"]?.Value<string>()))
            .GroupBy(t => t.cfg["id"].Value<string>()).Where(g => g.Count() == 1).ToDictionary(g => g.Key, g => g.Single());
        var ids = new HashSet<int>();
        var stats = Singleton<globalStats>.Instance;
        int pairs = 0;
        foreach (var entry in w.NativeTeleports.Where(t => t.device != null).OrderBy(t => t.cfg["id"]?.Value<string>(), StringComparer.Ordinal))
        {
            var (device, cfg) = entry;
            var id = 1000000 + (int)(MapRules.Fnv1a(w.MapId + "/" + (cfg["id"]?.Value<string>() ?? device.name)) % 1000000);
            while (!ids.Add(id)) id++;
            device.ID = id;
        }
        foreach (var entry in endpoints)
        {
            var (device, cfg) = entry.Value;
            var partnerId = cfg["partner"]?.Value<string>();
            if (string.IsNullOrEmpty(partnerId) || partnerId == entry.Key || !endpoints.TryGetValue(partnerId, out var partner) || partner.cfg["partner"]?.Value<string>() != entry.Key) continue;
            // Use the native upward/downward prompts. Horizontal pairs use a
            // consistent left-to-right direction, so the two ends are opposite.
            var delta = partner.device.transform.position - device.transform.position;
            var up = Mathf.Abs(delta.y) > 0.01f ? delta.y > 0 : Mathf.Abs(delta.x) > 0.01f ? delta.x > 0 : string.CompareOrdinal(entry.Key, partnerId) < 0;
            var link = device.gameObject.AddComponent<MapNativeTeleporterLink>();
            link.Device = device;
            link.Partner = partner.device;
            link.Direction = up ? Up : Down;
            link.Refresh();
            if (cfg["requireDiscovery"]?.Value<bool>() != true && stats?.visitedTeleporters != null && !stats.visitedTeleporters.Contains(device.ID))
                stats.visitedTeleporters.Add(device.ID);
            if (string.CompareOrdinal(entry.Key, partnerId) < 0) pairs++;
        }
        if (w.NativeTeleports.Count > 0) Debug.Log("[RechargeMaps] linked " + pairs + " native teleporter pairs (" + w.NativeTeleports.Count + " endpoints)");
        // Unlinked endpoints cannot discover a base-game teleporter by using its ID.
        foreach (var (device, cfg) in w.NativeTeleports)
            if (device != null && device.GetComponent<MapNativeTeleporterLink>() == null)
            {
                device.enabled = false;
                foreach (var trigger in device.GetComponents<Collider2D>())
                    if (trigger.isTrigger) trigger.enabled = false;
            }
    }

    public static void SpawnCameraZone(MapWorld w, JObject obj)
    {
        var source = Source<camZoneScript>(c => Named(c, "staticCameraZone") && c.GetComponent<BoxCollider2D>() != null);
        var clone = Copy(w, obj, source?.transform);
        clone.transform.localScale = Vector3.one;
        clone.transform.rotation = Quaternion.identity;
        var box = clone.GetComponent<BoxCollider2D>();
        box.size = new Vector2(Mathf.Max(1f, obj["width"]?.Value<float>() ?? 640f), Mathf.Max(1f, obj["height"]?.Value<float>() ?? 360f));
        box.offset = Vector2.zero;
        box.isTrigger = true;
        var zone = clone.GetComponent<camZoneScript>();
        Reflect.TrySetField(zone, "targetPlayer", false);
        Reflect.TrySetField(zone, "FocusMode", false);
        var offset = Reflect.GetField<Vector3>(zone, "offset");
        offset.x = obj["offsetX"]?.Value<float>() ?? 0f;
        offset.y = obj["offsetY"]?.Value<float>() ?? 0f;
        Reflect.TrySetField(zone, "offset", offset);
        foreach (var sprite in clone.GetComponentsInChildren<SpriteRenderer>(true)) sprite.enabled = false;
        clone.AddComponent<MapStaticCameraCleanup>();
        Finish(w, obj, clone);
    }

    internal static Transform DecorationSource(string variant)
    {
        if (variant == "flywheel")
        {
            var wheel = Source<FlywheelAnimController>(c => c.transform.parent != null && Named(c.transform.parent, "Flywheel"));
            return wheel?.transform.parent;
        }
        else
        {
            var name = variant switch
            {
                "piston" => "PistonNormal",
                "pistonBroken1" => "PistonBroken1",
                "pistonBroken2" => "PistonBroken2",
                "machinery" => "weird box",
                _ => "Battery",
            };
            return Source<Animator>(c => Named(c, name))?.transform;
        }
    }

    public static void SpawnDecoration(MapWorld w, JObject obj)
    {
        var source = DecorationSource(obj["variant"]?.Value<string>());
        var clone = Copy(w, obj, source);
        clone.transform.localScale *= Mathf.Max(0.01f, obj["scale"]?.Value<float>() ?? 1f);
        clone.transform.rotation = Quaternion.Euler(0f, 0f, obj["rotation"]?.Value<float>() ?? 0f) * clone.transform.rotation;
        foreach (var collider in clone.GetComponentsInChildren<Collider2D>(true)) collider.enabled = false;
        var speed = Mathf.Max(0f, obj["speed"]?.Value<float>() ?? 1f);
        if (speed != 1f)
            foreach (var animator in clone.GetComponentsInChildren<Animator>(true))
            {
                var random = animator.GetComponent<RandomAnimSpeedComponent>();
                var wheel = animator.GetComponent<FlywheelAnimController>();
                // Scale the native startup settings before Start runs, so a
                // decoration revealed later by a group gets the same speed.
                if (random != null)
                {
                    Reflect.TrySetField(random, "lowerSpeed", Reflect.GetField<float>(random, "lowerSpeed") * speed);
                    Reflect.TrySetField(random, "HigherSpeed", Reflect.GetField<float>(random, "HigherSpeed") * speed);
                }
                else if (wheel != null) Reflect.TrySetField(wheel, "animSpeed", Reflect.GetField<float>(wheel, "animSpeed") * speed);
                else animator.speed *= speed;
            }
        Finish(w, obj, clone);
    }
}

internal class MapNativeTeleporterLink : MonoBehaviour
{
    public TeleporterScript Device;
    public TeleporterScript Partner;
    public FieldInfo Direction;
    private TeleporterScript _target;
    private bool _ready;
    private bool _usable;

    // Native teleporters load their target's area, so both custom endpoints
    // belong to the currently loaded area. A hidden endpoint cannot be used.
    public void Refresh()
    {
        if (Device == null || Direction == null) return;
        var loader = Singleton<ZoneLoader>.Instance;
        if (loader != null)
        {
            Device.zone = loader.activeZone;
            if (Partner != null) Partner.zone = loader.activeZone;
        }
        var target = Partner != null && Partner.gameObject.activeInHierarchy ? Partner : null;
        var usable = target != null && Singleton<globalStats>.Instance?.visitedTeleporters?.Contains(target.ID) == true &&
            globalStats.globalUpgradeDict.TryGetValue(globalStats.globalUpgradeSet.unlockTeleporters, out var unlocked) && unlocked != 0;
        if (_ready && _target == target && _usable == usable) return;
        _ready = true;
        _target = target;
        _usable = usable;
        Direction.SetValue(Device, target);
        Device.updateVisuals();
    }

    private void Start() { _ready = false; Refresh(); }
    private void Update() => Refresh();
    private void OnDisable()
    {
        if (Device != null)
        {
            Device.CancelInvoke();
            Reflect.TrySetField(Device, "StickVectorHasBeenNeutral", false);
        }
        _ready = false;
    }
}

internal class MapStaticCameraCleanup : MonoBehaviour
{
    private void OnDisable()
    {
        var player = MapUpgrades.GamePlayer();
        if (player != null && player.cam != null && player.cam.target == gameObject)
            player.cam.newTarget(player.gameObject, player.cam.defaultoffset, true, Vector2.zero, false);
    }
}
