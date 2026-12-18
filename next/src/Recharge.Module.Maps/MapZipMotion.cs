using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using Newtonsoft.Json.Linq;
using Recharge.ModApi;
using UnityEngine;

namespace Recharge.Module.Maps;

// The editor's extended zipper settings drive the original platform's body.
// The native collision callbacks and moving-platform velocity still carry the player.
internal sealed class MapZipMotion : MonoBehaviour
{
    private static readonly FieldInfo MotionVelocity = Reflect.FieldOf<PlatformMover>("linearV");
    private static readonly FieldInfo MotionDelta = Reflect.FieldOf<PlatformMover>("diff");
    private static readonly FieldInfo PhaseChanging = Reflect.FieldOf<PlatformMover>("isPhaseChangeInProgess");
    private static readonly FieldInfo Resetting = Reflect.FieldOf<PlatformMover>("reset");
    private static readonly FieldInfo Gears = Reflect.FieldOf<PlatformMover>("gears");
    private static readonly FieldInfo GearSpeed = Reflect.FieldOf<PlatformMover>("GearSpinNormalVelocity");
    private static readonly FieldInfo Audio = Reflect.FieldOf<PlatformMover>("audioPlayer");
    private static readonly FieldInfo PlayerCollider = Reflect.FieldOf<Movement>("normalCollider");
    private static readonly FieldInfo PlayerDead = Reflect.FieldOf<Movement>("isDead");

    private MapWorld _world;
    private PlatformMover _mover;
    private MapZipBoxes _boxes;
    private Rigidbody2D _body;
    private Collider2D[] _surfaces;
    private Vector2 _origin;
    private Vector2[] _points;
    private float[] _lengths;
    private float _length;
    private string _pattern;
    private string _activation;
    private float _outTime, _returnTime, _waitStart, _waitEnd, _startProgress;
    private bool _acceleration, _deceleration, _reverse, _refill, _smooth;
    private bool _enabled, _active, _wasTouching, _wasBox, _moving, _finished;
    private float _clock;
    private int _direction = 1;
    private Animator[] _gears;
    private AudioSource _audio;
    private float _gearSpeed;
    private float _reverseWait;
    private float _initialWait;
    private bool _requested;
    public bool ResetDeath { get; private set; }
    public bool ResetCourse { get; private set; }

    private float Cycle => _waitStart + _outTime + (_pattern == "oneway" ? 0f : _waitEnd) + (_pattern == "pingpong" ? _returnTime : 0f);

    public static MapZipMotion Attach(MapWorld world, PlatformMover mover, MapZipBoxes boxes, JObject zip, JObject control)
    {
        var motion = mover.gameObject.AddComponent<MapZipMotion>();
        motion._world = world;
        motion._mover = mover;
        motion._boxes = boxes;
        motion._body = mover.GetComponent<Rigidbody2D>();
        motion._origin = mover.transform.localPosition;
        motion._surfaces = mover.GetComponentsInChildren<Collider2D>(true);
        motion._pattern = control["motion"]?.Value<string>() ?? "pingpong";
        motion._activation = control["activation"]?.Value<string>() ?? "auto";
        motion._outTime = Seconds(zip, "time", 3f, 0.05f);
        motion._returnTime = Seconds(zip, "backTime", motion._outTime, 0.05f);
        motion._waitStart = Seconds(zip, "pauseMove", 1f, 0f);
        motion._waitEnd = Seconds(zip, "pauseReturn", 0.5f, 0f);
        motion._startProgress = Mathf.Clamp01(Seconds(control, "startProgress", 0f, 0f) / 100f);
        motion._acceleration = control["accelerate"]?.Value<bool>() == true;
        motion._deceleration = control["decelerate"]?.Value<bool>() == true;
        motion._reverse = control["obstruction"]?.Value<string>() == "reverse";
        motion._refill = control["refreshAbilities"]?.Value<bool>() != false;
        motion._smooth = zip["smooth"]?.Value<bool>() == true;
        motion.ResetDeath = control["resetDeath"]?.Value<bool>() == true;
        motion.ResetCourse = control["resetCourse"]?.Value<bool>() == true;
        motion._gears = Gears?.GetValue(mover) as Animator[] ?? Array.Empty<Animator>();
        motion._audio = Audio?.GetValue(mover) as AudioSource;
        motion._gearSpeed = GearSpeed?.GetValue(mover) is float speed ? Mathf.Max(0.01f, speed) : 1f;
        var path = zip["path"] is JArray route ? MapCloneConfig.SampleZipPath(route, zip["smooth"]?.Value<bool>() == true) : null;
        if (path == null)
        {
            var end = zip["end"] as JArray;
            path = new List<Vector2> { Vector2.zero, end != null && end.Count == 2 ? new Vector2(end[0].Value<float>(), end[1].Value<float>()) : Vector2.zero };
        }
        if (motion._pattern == "loop" && path[path.Count - 1] != path[0]) path.Add(path[0]);
        motion._points = path.ToArray();
        motion._lengths = new float[path.Count];
        for (int i = 1; i < path.Count; i++) motion._lengths[i] = motion._lengths[i - 1] + Vector2.Distance(path[i - 1], path[i]);
        motion._length = motion._lengths[path.Count - 1];
        if (!motion._refill)
            foreach (var surface in motion._surfaces)
                if (surface.attachedRigidbody == motion._body && surface.CompareTag("Ground")) surface.gameObject.tag = "Untagged";
        world.ZipMotions.Add(motion);
        return motion;
    }

    private static float Seconds(JObject obj, string key, float fallback, float min)
    {
        var value = obj[key]?.Value<float>() ?? fallback;
        return float.IsNaN(value) || float.IsInfinity(value) ? fallback : Mathf.Max(min, value);
    }

    // Native phases are disabled for configured movers. Dispose any native
    // motion that another script requests, leaving its collision callbacks live.
    internal IEnumerator NativeStart(IEnumerator original)
    {
        (original as IDisposable)?.Dispose();
        yield break;
    }

    public void Trigger()
    {
        if (_activation == "trigger") _requested = true;
    }

    private void OnDisable()
    {
        if (_body != null) SetVelocity(Vector2.zero);
        _enabled = false;
    }

    private void OnDestroy() => _world?.ZipMotions.Remove(this);

    private float Ease(float t)
    {
        if (_acceleration && _deceleration) return t * t * (3f - 2f * t);
        if (_acceleration) return t * t;
        if (_deceleration) return 1f - (1f - t) * (1f - t);
        return t;
    }

    private float InitialClock()
    {
        if (_startProgress <= 0f) return 0f;
        if (_startProgress >= 1f) return _waitStart + _outTime;
        float lo = 0f, hi = 1f;
        for (int i = 0; i < 20; i++)
        {
            float mid = (lo + hi) / 2f;
            if (Ease(mid) < _startProgress) lo = mid; else hi = mid;
        }
        return _waitStart + _outTime * (lo + hi) / 2f;
    }

    private float Progress(float t)
    {
        if (t <= _waitStart) return 0f;
        t -= _waitStart;
        if (t < _outTime) return Ease(t / _outTime);
        if (_pattern != "pingpong" || t < _outTime + _waitEnd) return 1f;
        t -= _outTime + _waitEnd;
        return 1f - Ease(Mathf.Clamp01(t / _returnTime));
    }

    private Vector2 Position(float clock)
    {
        float distance = Progress(clock) * _length;
        Vector2 offset = _points[0];
        for (int i = 1; i < _points.Length; i++)
        {
            offset = _points[i];
            if (distance > _lengths[i]) continue;
            float leg = _lengths[i] - _lengths[i - 1];
            offset = Vector2.Lerp(_points[i - 1], _points[i], leg > 0f ? (distance - _lengths[i - 1]) / leg : 0f);
            break;
        }
        return transform.parent != null ? (Vector2)transform.parent.TransformPoint(_origin + offset) : _origin + offset;
    }

    // At high speeds a single physics step could otherwise cut diagonally
    // across a sharp corner. Finish that straight leg before moving on.
    private static bool Crosses(float a, float b, float point) =>
        (a < point - 0.00001f && b > point) || (a > point + 0.00001f && b < point);

    private float LimitStep(float current, float next)
    {
        float boundary = _waitStart;
        if (Crosses(current, next, boundary)) next = boundary;
        boundary += _outTime;
        if (Crosses(current, next, boundary)) next = boundary;
        boundary += _waitEnd;
        if (Crosses(current, next, boundary)) next = boundary;
        if (_smooth || _length <= 0f) return next;
        float a = Progress(current), b = Progress(next), target = b;
        if (a == b) return next;
        for (int i = 1; i < _lengths.Length - 1; i++)
        {
            var incoming = (_points[i] - _points[i - 1]).normalized;
            var outgoing = (_points[i + 1] - _points[i]).normalized;
            if (Mathf.Abs(incoming.x * outgoing.y - incoming.y * outgoing.x) <= 0.000001f && Vector2.Dot(incoming, outgoing) > 0f) continue;
            float corner = _lengths[i] / _length;
            if (Crosses(a, target, corner)) target = corner;
        }
        if (target == b) return next;
        float lo = 0f, hi = 1f;
        for (int i = 0; i < 20; i++)
        {
            float mid = (lo + hi) / 2f, at = Progress(current + (next - current) * mid);
            if ((at < target) == (a < b)) lo = mid; else hi = mid;
        }
        return current + (next - current) * (lo + hi) / 2f;
    }

    public void ResetMotion()
    {
        if (_body == null) return;
        _clock = InitialClock();
        _initialWait = _startProgress > 0f ? _waitStart : 0f;
        _direction = 1;
        _active = _activation == "auto";
        _requested = false;
        _wasTouching = _wasBox = _finished = false;
        _reverseWait = 0f;
        SetVelocity(Vector2.zero);
        _body.position = Position(_clock);
        _enabled = true;
    }

    private bool ContactWithPlayer(Movement player, bool top, bool excludeBottom = false)
    {
        if (player == null || PlayerDead?.GetValue(player) is true) return false;
        var col = PlayerCollider?.GetValue(player) as Collider2D ?? player.GetComponent<Collider2D>();
        if (col == null) return false;
        var b = col.bounds;
        foreach (var surface in _surfaces)
        {
            if (!surface.isActiveAndEnabled || surface.isTrigger || surface.attachedRigidbody != _body) continue;
            var a = surface.bounds;
            float width = Mathf.Min(a.max.x, b.max.x) - Mathf.Max(a.min.x, b.min.x);
            if (top)
            {
                if (width > 0.1f && Mathf.Abs(b.min.y - a.max.y) <= 1.5f) return true;
            }
            else if (width > -0.5f && b.min.y <= a.max.y + 0.5f && a.min.y <= b.max.y + 0.5f
                && (!excludeBottom || b.max.y > a.min.y + 0.5f)) return true;
        }
        return false;
    }

    private void SetVelocity(Vector2 delta)
    {
        var v = delta / Mathf.Max(0.0001f, Time.fixedDeltaTime);
        _body.linearVelocity = v;
        MotionVelocity?.SetValue(_mover, v);
        MotionDelta?.SetValue(_mover, delta);
        bool moving = delta.sqrMagnitude > 0.000001f;
        PhaseChanging?.SetValue(_mover, moving);
        foreach (var gear in _gears)
            if (gear != null) gear.speed = Mathf.Min(2f, (Mathf.Abs(v.x) + Mathf.Abs(v.y)) / _gearSpeed);
        if (_audio != null && moving != _moving) { if (moving) _audio.Play(); else _audio.Stop(); }
        _moving = moving;
    }

    private void FixedUpdate()
    {
        if (_body == null) return;
        if (Resetting?.GetValue(_mover) is true) { _enabled = false; SetVelocity(Vector2.zero); return; }
        if (!_enabled) ResetMotion();
        var player = _world.ZipPlayer;
        bool touching = (_activation == "player" || _activation == "either") && ContactWithPlayer(player, false);
        bool occupied = _activation == "occupied" && ContactWithPlayer(player, true);
        bool box = (_activation == "box" || _activation == "either" || _activation == "occupied") && _boxes.HasBoxOnTop();
        if (_refill && ContactWithPlayer(player, false, true))
        {
            player.wallJumpsLeft = player.maxWallJumps;
            player.airJumpsLeft = player.maxAirJumps;
            player.airDashesLeft = player.maxAirDashes;
        }
        bool start = _activation == "auto" || _requested
            || ((_activation == "player" || _activation == "either") && touching && !_wasTouching)
            || ((_activation == "box" || _activation == "either") && box && !_wasBox);
        _requested = false;
        _wasBox = box; _wasTouching = touching;
        if (start) _active = true;
        if (_activation == "occupied") _active = occupied || box;
        if (_finished || !_active || _length <= 0.001f || _reverseWait > 0f)
        {
            _reverseWait = Mathf.Max(0f, _reverseWait - Time.fixedDeltaTime);
            SetVelocity(Vector2.zero);
            return;
        }
        if (_initialWait > 0f)
        {
            _initialWait = Mathf.Max(0f, _initialWait - Time.fixedDeltaTime);
            SetVelocity(Vector2.zero);
            return;
        }
        float next = LimitStep(_clock, Mathf.Clamp(_clock + _direction * Time.fixedDeltaTime, 0f, Cycle));
        var delta = Position(next) - _body.position;
        if (!_boxes.MoveBoxes(delta))
        {
            if (_reverse)
            {
                _direction = -_direction;
                _reverseWait = 0.1f;
            }
            SetVelocity(Vector2.zero);
            return;
        }
        // At the endpoint the next lap starts at the same physical position.
        SetVelocity(delta);
        _clock = next;
        if ((_direction > 0 && next >= Cycle) || (_direction < 0 && next <= 0f))
        {
            if (_pattern == "oneway") { _active = false; _finished = true; }
            else
            {
                _clock = _direction > 0 ? 0f : Cycle;
                _active = _activation == "auto" || _activation == "occupied";
            }
        }
    }
}

// Each course gate triggers this once on entry, just like the normal gate.
internal sealed class MapZipCourseReset : MonoBehaviour
{
    public MapWorld World;

    private void OnTriggerEnter2D(Collider2D other)
    {
        if (World == null || other.GetComponentInParent<Movement>() == null) return;
        foreach (var zip in World.ZipMotions)
            if (zip != null && zip.ResetCourse) zip.ResetMotion();
    }
}
