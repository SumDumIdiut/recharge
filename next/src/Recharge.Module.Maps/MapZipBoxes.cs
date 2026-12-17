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

    private readonly List<RaycastHit2D> _hits = new List<RaycastHit2D>();
    private readonly Dictionary<MapPhysicsBox, float> _travel = new Dictionary<MapPhysicsBox, float>();
    private MapWorld _world;
    private PlatformMover _mover;
    private Rigidbody2D _body;
    private Collider2D[] _surfaces;
    private Bounds? _localBounds;
    private bool _boxStarts;
    private bool _hadRider;
    private float _startDelay;
    private float _startAt = -1f;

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

        foreach (var surface in interaction._surfaces)
            if (surface.attachedRigidbody == body && surface.enabled && !surface.isTrigger)
                world.ZipLayers |= 1 << surface.gameObject.layer;
        foreach (var box in world.PhysicsBoxes)
            if (box != null) box.Collider.includeLayers = (int)box.Collider.includeLayers | world.ZipLayers;
    }

    public static IEnumerator Wrap(IEnumerator motion, PlatformMover mover)
    {
        var interaction = mover.GetComponent<MapZipBoxes>();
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
    }

    private void FixedUpdate()
    {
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

    // Broad check in world space before casting any of the mover's individual tiles.
    // The footprint is stored relative to the mover so floating-origin shifts are harmless.
    private bool BoxesNearby(Vector2 delta)
    {
        var position = transform.position;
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
        return _world.PhysicsBoxes.Exists(box => IsActive(box) && Overlaps2D(start, box.Collider.bounds));
    }

    private static bool Overlaps2D(Bounds a, Bounds b) => a.min.x < b.max.x && b.min.x < a.max.x
        && a.min.y < b.max.y && b.min.y < a.max.y;

    private static bool Rides(MapPhysicsBox box, Bounds support)
    {
        var bounds = box.Collider.bounds;
        float width = Mathf.Min(bounds.max.x, support.max.x) - Mathf.Max(bounds.min.x, support.min.x);
        return box.Body.linearVelocity.y <= Contact && width > Contact
            && Mathf.Abs(bounds.min.y - support.max.y) <= Contact;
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

    private static bool Approaches(Collider2D moving, RaycastHit2D hit, Vector2 direction, MapPhysicsBox box)
    {
        var normal = hit.normal;
        if (hit.distance <= MinTravel)
        {
            // A cast starting in contact can report a fallback normal opposite
            // the cast even when the mover is retreating from the box.
            if (box != null) return PushesContact(moving.bounds, box.Collider.bounds, direction);
            var separation = moving.Distance(hit.collider);
            if (separation.isValid) normal = separation.normal;
        }
        return Vector2.Dot(normal, direction) < -MinTravel;
    }

    private void CastBox(MapPhysicsBox box, Vector2 direction, float distance)
    {
        _hits.Clear();
        var filter = new ContactFilter2D();
        int layers = Physics2D.GetLayerCollisionMask(box.gameObject.layer) | (int)box.Collider.includeLayers;
        filter.SetLayerMask(layers & ~(int)box.Collider.excludeLayers);
        box.Collider.Cast(direction, filter, _hits, distance);
    }

    private bool MoveBoxes(Vector2 delta)
    {
        float distance = delta.magnitude;
        if (distance <= MinTravel || !BoxesNearby(delta)) return true;
        var direction = delta / distance;
        _travel.Clear();
        foreach (var box in _world.PhysicsBoxes)
            if (IsActive(box) && RidesPlatform(box)) AddTravel(box, distance);
        foreach (var surface in _surfaces)
        {
            if (!surface.isActiveAndEnabled || surface.isTrigger || surface.attachedRigidbody != _body) continue;
            _hits.Clear();
            surface.Cast(direction, new ContactFilter2D(), _hits, distance);
            foreach (var hit in _hits)
            {
                var box = HitBox(hit);
                if (box != null && Approaches(surface, hit, direction, box)) AddTravel(box, distance - hit.distance);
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
                var bounds = box.Collider.bounds;
                foreach (var other in _world.PhysicsBoxes)
                    if (other != box && IsActive(other) && Rides(other, bounds)) changed |= AddTravel(other, amount);
                CastBox(box, direction, amount);
                foreach (var hit in _hits)
                {
                    var other = HitBox(hit);
                    if (other != null && Approaches(box.Collider, hit, direction, other)) changed |= AddTravel(other, amount - hit.distance);
                }
            }
            if (!changed) break;
        }

        foreach (var entry in _travel)
        {
            var box = entry.Key;
            CastBox(box, direction, entry.Value);
            foreach (var hit in _hits)
            {
                if (hit.rigidbody == _body) continue;
                var other = HitBox(hit);
                if (!Approaches(box.Collider, hit, direction, other)) continue;
                float movingWithUs = other != null && _travel.TryGetValue(other, out float amount) ? amount : 0f;
                if (hit.distance + movingWithUs + MinTravel < entry.Value) return false;
            }
        }
        foreach (var entry in _travel) entry.Key.Body.position += direction * entry.Value;
        return true;
    }
}
