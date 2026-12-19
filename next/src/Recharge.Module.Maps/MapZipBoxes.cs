using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using Newtonsoft.Json.Linq;
using Recharge.ModApi;
using UnityEngine;

namespace Recharge.Module.Maps;

internal sealed class MapZipBoxes : MonoBehaviour
{
    private const float Contact = 0.1f;
    private const float MinTravel = 0.001f;
    private static readonly FieldInfo MotionVelocity = Reflect.FieldOf<PlatformMover>("linearV");
    private static readonly FieldInfo PhaseChanging = Reflect.FieldOf<PlatformMover>("isPhaseChangeInProgess");
    private static readonly FieldInfo Cooldown = Reflect.FieldOf<PlatformMover>("onCooldown");
    private static readonly FieldInfo Reset = Reflect.FieldOf<PlatformMover>("reset");
    private static readonly FieldInfo Positions = Reflect.FieldOf<PlatformMover>("Positions");
    private static readonly FieldInfo Phase = Reflect.FieldOf<PlatformMover>("indexInPositions");
    private static readonly FieldInfo OnEnter = Positions?.FieldType.GetElementType()?.GetField("nextPhaseOnEnter");
    private static readonly WaitForFixedUpdate PhysicsStep = new WaitForFixedUpdate();
    private static readonly Dictionary<(float bounce, PhysicsMaterialCombine2D combine), PhysicsMaterial2D> SurfaceMaterials = new Dictionary<(float, PhysicsMaterialCombine2D), PhysicsMaterial2D>();

    private readonly List<RaycastHit2D> _hits = new List<RaycastHit2D>();
    private readonly List<(Collider2D part, RaycastHit2D hit)> _boxHits = new List<(Collider2D, RaycastHit2D)>();
    private readonly Dictionary<MapPhysicsBox, float> _travel = new Dictionary<MapPhysicsBox, float>();
    private readonly HashSet<MapPhysicsBox> _riders = new HashSet<MapPhysicsBox>();
    private MapWorld _world;
    private PlatformMover _mover;
    private Rigidbody2D _body;
    private Collider2D[] _surfaces;
    private Bounds? _localBounds;
    private bool _boxStarts;
    private bool _hadRider;
    private float _startDelay;
    private float _startAt = -1f;
    internal bool CarryBoxes = true;
    internal bool PushBoxes = true;
    private MapZipMotion _motion;
    private bool _inheritPlayer = true;
    private bool _inheritJump = true;
    private bool _inheritWallJump = true;
    private bool _inheritWalkOff = true;
    private Vector2 _inheritance = Vector2.one;
    private float _playerImpact;
    private Movement _playerImpactContact;
    internal float BoxInheritance { get; private set; }
    private float _boxImpact;
    private readonly HashSet<MapPhysicsBox> _impactContacts = new HashSet<MapPhysicsBox>();
    private readonly HashSet<MapPhysicsBox> _directPushes = new HashSet<MapPhysicsBox>();
    internal MapWorld World => _world;
    internal Vector2 Velocity => MotionVelocity?.GetValue(_mover) is Vector2 velocity ? velocity : Vector2.zero;

    public static void Attach(MapWorld world, PlatformMover mover, JObject zip)
    {
        var body = mover.GetComponent<Rigidbody2D>();
        if (body == null) return;
        var interaction = mover.gameObject.AddComponent<MapZipBoxes>();
        interaction._world = world;
        interaction._mover = mover;
        interaction._body = body;
        interaction._surfaces = mover.GetComponentsInChildren<Collider2D>(true);
        interaction._boxStarts = zip["auto"]?.Value<bool>() != true && zip["boxStarts"]?.Value<bool>() == true;
        interaction._startDelay = Mathf.Max(0f, zip["pauseMove"]?.Value<float>() ?? 0f);
        if (zip["momentum"] is JObject momentum)
        {
            interaction._inheritPlayer = momentum["inheritPlayer"]?.Value<bool>() != false;
            interaction._inheritJump = momentum["inheritJump"]?.Value<bool>() != false;
            interaction._inheritWallJump = momentum["inheritWallJump"]?.Value<bool>() != false;
            interaction._inheritWalkOff = momentum["inheritWalkOff"]?.Value<bool>() != false;
            interaction._inheritance = new Vector2(MapMomentum.Percent(momentum["inheritHorizontal"]), MapMomentum.Percent(momentum["inheritVertical"]));
            if (momentum["launchPlayer"]?.Value<bool>() == true) interaction._playerImpact = MapMomentum.Percent(momentum["playerImpactStrength"]);
            if (momentum["inheritBox"]?.Value<bool>() == true) interaction.BoxInheritance = MapMomentum.Percent(momentum["boxInheritStrength"]);
            if (momentum["launchBox"]?.Value<bool>() == true) interaction._boxImpact = MapMomentum.Percent(momentum["boxImpactStrength"]);
        }

        var ground = world.RealTilemap("ground");
        int boxLayer = ground != null ? 1 << ground.gameObject.layer : 0;
        foreach (var surface in interaction._surfaces)
        {
            if (surface.attachedRigidbody != body || !surface.enabled || surface.isTrigger) continue;
            world.ZipLayers |= 1 << surface.gameObject.layer;
            // The native zip collider excludes Ground. Let physics boxes make
            // contact even while the mover waits or briefly changes its layer.
            surface.excludeLayers = (int)surface.excludeLayers & ~boxLayer;
            surface.includeLayers = (int)surface.includeLayers | boxLayer;
            // Carrying is explicit; friction must not give a landing box
            // additional speed before it joins the mover's riders.
            if (surface.friction > 0f) surface.sharedMaterial = SurfaceMaterial(surface);
        }
        foreach (var box in world.PhysicsBoxes)
            if (box != null) foreach (var part in box.Colliders) part.includeLayers = (int)part.includeLayers | world.ZipLayers;
        if (zip["control"] is JObject control)
        {
            interaction._boxStarts = false;
            interaction.CarryBoxes = control["carryBoxes"]?.Value<bool>() != false;
            interaction.PushBoxes = control["pushBoxes"]?.Value<bool>() != false;
            interaction._motion = MapZipMotion.Attach(world, mover, interaction, zip, control);
        }
    }

    private static PhysicsMaterial2D SurfaceMaterial(Collider2D surface)
    {
        var key = (bounce: surface.bounciness, combine: surface.bounceCombine);
        if (SurfaceMaterials.TryGetValue(key, out var material) && material != null) return material;
        material = new PhysicsMaterial2D("Recharge zip")
        {
            friction = 0f,
            frictionCombine = PhysicsMaterialCombine2D.Mean,
            bounciness = key.bounce,
            bounceCombine = key.combine,
        };
        SurfaceMaterials[key] = material;
        return material;
    }

    public static IEnumerator Wrap(IEnumerator motion, PlatformMover mover)
    {
        var interaction = mover.GetComponent<MapZipBoxes>();
        if (interaction != null && interaction._motion != null) return interaction._motion.NativeStart(motion);
        return interaction != null ? interaction.Advance(motion) : motion;
    }

    // Keep the native phase suspended at its physics yield while a box is blocked.
    // Its next step, easing, and phase changes still come from PlatformMover.
    private IEnumerator Advance(IEnumerator motion)
    {
        try
        {
            while (motion.MoveNext())
            {
                var wait = motion.Current;
                if (wait is WaitForFixedUpdate && _world.PhysicsBoxes.Count > 0)
                {
                    var velocity = _body.linearVelocity;
                    while (!MoveBoxes(velocity * Time.fixedDeltaTime))
                    {
                        _body.linearVelocity = Vector2.zero;
                        MotionVelocity?.SetValue(_mover, Vector2.zero);
                        yield return PhysicsStep;
                        if (!isActiveAndEnabled || Reset?.GetValue(_mover) is true) break;
                    }
                    if (isActiveAndEnabled && Reset?.GetValue(_mover) is not true && _body.linearVelocity != velocity)
                    {
                        _body.linearVelocity = velocity;
                        MotionVelocity?.SetValue(_mover, velocity);
                    }
                }
                yield return wait;
            }
        }
        finally { (motion as IDisposable)?.Dispose(); }
    }

    private void OnDisable()
    {
        _hadRider = false;
        _startAt = -1f;
        _localBounds = null;
        ResetMomentum();
    }

    internal void ResetMomentum()
    {
        _impactContacts.Clear();
        _playerImpactContact = null;
        if (_world == null) return;
        foreach (var box in _world.PhysicsBoxes)
            if (box != null) box.ClearCarrier(this);
    }

    internal Vector2 Inherit(Vector2 velocity, bool wall, bool walkingOff)
    {
        if (!_inheritPlayer || (walkingOff ? !_inheritWalkOff : wall ? !_inheritWallJump : !_inheritJump)) return Vector2.zero;
        return _inheritance == Vector2.one ? velocity : Vector2.Scale(velocity, _inheritance);
    }

    private void OnCollisionEnter2D(Collision2D collision)
    {
        if (_playerImpact <= 0f || _playerImpactContact != null) return;
        if (MapMomentum.ImpactPlayer(collision, Velocity, _playerImpact, false).sqrMagnitude > 0f)
            _playerImpactContact = collision.collider.GetComponentInParent<Movement>();
    }

    private void FixedUpdate()
    {
        if (_impactContacts.Count > 0) _impactContacts.RemoveWhere(box => !IsActive(box) || !Touches(box));
        if (_playerImpactContact != null)
        {
            var collider = MapPhysicsBox.GetPlayerCollider(_playerImpactContact);
            if (!MapPhysicsBox.PlayerIsActive(_playerImpactContact) || collider == null || !Touches(collider.bounds)) _playerImpactContact = null;
        }
        if (!_boxStarts) return;
        bool rider = _world.PhysicsBoxes.Exists(box => IsActive(box) && RidesPlatform(box));
        if (rider && !_hadRider && CanStart()) _startAt = Time.fixedTime + _startDelay;
        _hadRider = rider;
        if (_startAt < 0f) return;
        if (!CanStart()) _startAt = -1f;
        else if (Time.fixedTime >= _startAt)
        {
            _startAt = -1f;
            _mover.ForceNextPhase();
        }
    }

    private bool CanStart()
    {
        if (!globalStats.globalUpgradeDict.TryGetValue(globalStats.globalUpgradeSet.zipMoversUnlocked, out var unlocked) || unlocked == 0) return false;
        if (PhaseChanging?.GetValue(_mover) is true || Cooldown?.GetValue(_mover) is true) return false;
        return Positions?.GetValue(_mover) is Array positions && Phase?.GetValue(_mover) is int index
            && index >= 0 && index < positions.Length && OnEnter?.GetValue(positions.GetValue(index)) is true;
    }

    private static bool IsActive(MapPhysicsBox box) => box != null && box.isActiveAndEnabled && box.Body.simulated && box.Collider.enabled;

    private bool RidesPlatform(MapPhysicsBox box)
    {
        foreach (var surface in _surfaces)
            if (surface.isActiveAndEnabled && !surface.isTrigger && surface.attachedRigidbody == _body && Rides(box, surface.bounds)) return true;
        return false;
    }

    internal bool HasBoxOnTop() => _world.PhysicsBoxes.Exists(box => IsActive(box) && RidesPlatform(box));

    internal bool Supports(MapPhysicsBox box)
    {
        if (!CarryBoxes || !isActiveAndEnabled) return false;
        if (RidesPlatform(box)) return true;
        // A rider can be on another box. Follow the stack down to the actual platform.
        foreach (var other in _world.PhysicsBoxes)
            if (other != box && IsActive(other) && other.Bounds.center.y < box.Bounds.center.y
                && Rides(box, other) && Supports(other)) return true;
        return false;
    }

    private bool Touches(MapPhysicsBox box)
    {
        foreach (var part in box.Colliders) if (Touches(part.bounds)) return true;
        return false;
    }

    private bool Touches(Bounds bounds)
    {
        bounds.Expand(Contact * 4f);
        foreach (var surface in _surfaces)
            if (surface.isActiveAndEnabled && !surface.isTrigger && surface.attachedRigidbody == _body && Overlaps2D(bounds, surface.bounds)) return true;
        return false;
    }

    // Broad check in world space before casting any of the mover's individual tiles.
    // The footprint is stored relative to the mover so floating-origin shifts are harmless.
    private bool BoxesNearby(Vector2 delta)
    {
        // Collider bounds follow the physics pose, including when rendering
        // interpolates the moving platform between fixed updates.
        var position = (Vector3)_body.position;
        if (!_localBounds.HasValue)
        {
            Bounds? bounds = null;
            foreach (var surface in _surfaces)
            {
                if (!surface.isActiveAndEnabled || surface.isTrigger || surface.attachedRigidbody != _body) continue;
                var area = bounds ?? surface.bounds;
                area.Encapsulate(surface.bounds);
                bounds = area;
            }
            if (!bounds.HasValue) return false;
            var local = bounds.Value;
            local.center -= position;
            _localBounds = local;
        }
        var start = _localBounds.Value;
        start.center += position;
        var end = start;
        end.center += (Vector3)delta;
        start.Encapsulate(end);
        start.Expand(Contact * 2f);
        return _world.PhysicsBoxes.Exists(box => IsActive(box) && Overlaps2D(start, box.Bounds));
    }

    private static bool Overlaps2D(Bounds a, Bounds b) => a.min.x < b.max.x && b.min.x < a.max.x
        && a.min.y < b.max.y && b.min.y < a.max.y;

    private static bool Rides(MapPhysicsBox box, Bounds support)
    {
        if (box.Body.linearVelocity.y > Contact) return false;
        foreach (var part in box.Colliders)
        {
            var bounds = part.bounds;
            float width = Mathf.Min(bounds.max.x, support.max.x) - Mathf.Max(bounds.min.x, support.min.x);
            if (width > Contact && Mathf.Abs(bounds.min.y - support.max.y) <= Contact) return true;
        }
        return false;
    }

    private static bool Rides(MapPhysicsBox box, MapPhysicsBox support)
    {
        foreach (var part in support.Colliders) if (Rides(box, part.bounds)) return true;
        return false;
    }

    // Test the top face directly: a zip can move through terrain, including
    // the floor a box is resting on. The terrain must not hide that contact.
    private static float LiftTravel(Bounds surface, Bounds box, Vector2 delta)
    {
        if (delta.y <= MinTravel) return 0f;
        float gap = box.min.y - surface.max.y;
        if (gap > delta.y || (gap < -Contact && box.min.y < surface.center.y)) return 0f;
        float time = Mathf.Clamp01(gap / delta.y);
        float x = delta.x * time;
        float width = Mathf.Min(surface.max.x + x, box.max.x) - Mathf.Max(surface.min.x + x, box.min.x);
        if (width <= Contact) return 0f;
        // A straight vertical lift can also clear a small existing overlap.
        float overlap = Mathf.Abs(delta.x) <= MinTravel ? Mathf.Max(0f, -gap) : 0f;
        return delta.magnitude * (1f - time) + overlap;
    }

    private bool AddTravel(MapPhysicsBox box, float distance)
    {
        if (distance <= MinTravel || (_travel.TryGetValue(box, out float old) && distance <= old + MinTravel)) return false;
        _travel[box] = distance;
        return true;
    }

    private MapPhysicsBox HitBox(RaycastHit2D hit)
    {
        var body = hit.rigidbody;
        var box = body != null ? body.GetComponent<MapPhysicsBox>() : null;
        return IsActive(box) && box.World == _world ? box : null;
    }

    private static bool PushesContact(Bounds moving, Bounds box, Vector2 direction)
    {
        float overlapX = Mathf.Min(moving.max.x - box.min.x, box.max.x - moving.min.x);
        float overlapY = Mathf.Min(moving.max.y - box.min.y, box.max.y - moving.min.y);
        bool towardX = direction.x * (box.center.x - moving.center.x) > 0f;
        bool towardY = direction.y * (box.center.y - moving.center.y) > 0f;
        if (Mathf.Abs(overlapX - overlapY) <= MinTravel) return towardX && towardY;
        return overlapX < overlapY ? towardX : towardY;
    }

    internal static bool Approaches(Collider2D moving, RaycastHit2D hit, Vector2 direction, MapPhysicsBox box)
    {
        var normal = hit.normal;
        if (hit.distance <= MinTravel)
        {
            // A cast starting in contact can report a fallback normal opposite
            // the cast even when the mover is retreating from the box.
            if (box != null) return PushesContact(moving.bounds, hit.collider.bounds, direction);
            var separation = moving.Distance(hit.collider);
            if (separation.isValid) normal = separation.normal;
        }
        return Vector2.Dot(normal, direction) < -MinTravel;
    }

    private void CastBox(MapPhysicsBox box, Vector2 direction, float distance)
    {
        _boxHits.Clear();
        foreach (var part in box.Colliders)
        {
            _hits.Clear();
            var filter = new ContactFilter2D();
            int layers = Physics2D.GetLayerCollisionMask(box.gameObject.layer) | (int)part.includeLayers;
            filter.SetLayerMask(layers & ~(int)part.excludeLayers);
            part.Cast(direction, filter, _hits, distance);
            foreach (var hit in _hits) if (hit.rigidbody != box.Body) _boxHits.Add((part, hit));
        }
    }

    internal bool MoveBoxes(Vector2 delta)
    {
        float distance = delta.magnitude;
        if (distance <= MinTravel || !BoxesNearby(delta)) return true;
        var direction = delta / distance;
        _travel.Clear();
        _riders.Clear();
        _directPushes.Clear();
        foreach (var box in _world.PhysicsBoxes)
        {
            if (!IsActive(box) || box.Body.linearVelocity.y > Contact) continue;
            float travel = RidesPlatform(box) ? distance : 0f;
            if (delta.y > MinTravel)
            {
                foreach (var surface in _surfaces)
                {
                    if (!surface.isActiveAndEnabled || surface.isTrigger || surface.attachedRigidbody != _body) continue;
                    foreach (var part in box.Colliders)
                        travel = Mathf.Max(travel, LiftTravel(surface.bounds, part.bounds, delta));
                }
            }
            if (travel <= MinTravel) continue;
            if (!CarryBoxes) return false;
            _riders.Add(box);
            AddTravel(box, travel);
        }
        foreach (var surface in _surfaces)
        {
            if (!surface.isActiveAndEnabled || surface.isTrigger || surface.attachedRigidbody != _body) continue;
            _hits.Clear();
            surface.Cast(direction, new ContactFilter2D(), _hits, distance);
            foreach (var hit in _hits)
            {
                var box = HitBox(hit);
                if (box != null && Approaches(surface, hit, direction, box))
                {
                    if (!_riders.Contains(box) && !PushBoxes && distance - hit.distance > MinTravel) return false;
                    AddTravel(box, distance - hit.distance);
                    if (distance - hit.distance > MinTravel) _directPushes.Add(box);
                }
            }
        }

        // A box can carry another box on top or pass the push down a row.
        // Resolve these contacts before checking for obstructions.
        for (int pass = 1; pass < _world.PhysicsBoxes.Count && _travel.Count > 0; pass++)
        {
            bool changed = false;
            foreach (var box in _world.PhysicsBoxes)
            {
                if (!_travel.TryGetValue(box, out float amount)) continue;
                foreach (var other in _world.PhysicsBoxes)
                {
                    if (other == box || !IsActive(other) || !Rides(other, box)) continue;
                    if (!CarryBoxes) return false;
                    _riders.Add(other);
                    changed |= AddTravel(other, amount);
                }
                CastBox(box, direction, amount);
                foreach (var (part, hit) in _boxHits)
                {
                    var other = HitBox(hit);
                    if (other != null && Approaches(part, hit, direction, other))
                    {
                        if (!_riders.Contains(other) && !PushBoxes && amount - hit.distance > MinTravel) return false;
                        changed |= AddTravel(other, amount - hit.distance);
                    }
                }
            }
            if (!changed) break;
        }

        foreach (var entry in _travel)
        {
            var box = entry.Key;
            if (!box.CanMoveWithZip(direction * entry.Value)) return false;
            CastBox(box, direction, entry.Value);
            foreach (var (part, hit) in _boxHits)
            {
                if (hit.rigidbody == _body) continue;
                var other = HitBox(hit);
                if (!Approaches(part, hit, direction, other)) continue;
                float movingWithUs = other != null && _travel.TryGetValue(other, out float amount) ? amount : 0f;
                if (hit.distance + movingWithUs + MinTravel < entry.Value) return false;
            }
        }
        foreach (var entry in _travel)
        {
            var box = entry.Key;
            bool riding = _riders.Contains(box);
            box.MoveWithZip(direction * entry.Value, riding, this);
            if (_boxImpact > 0f && !riding && _directPushes.Contains(box) && _impactContacts.Add(box))
            {
                float closing = Vector2.Dot(delta / Time.fixedDeltaTime - box.Body.linearVelocity, direction);
                if (closing > 0f) box.Body.linearVelocity += direction * (closing * _boxImpact);
            }
        }
        return true;
    }
}
