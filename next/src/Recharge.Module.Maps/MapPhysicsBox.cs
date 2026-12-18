using System;
using System.Reflection;
using Newtonsoft.Json.Linq;
using Recharge.ModApi;
using UnityEngine;
using UnityEngine.Tilemaps;

namespace Recharge.Module.Maps;

internal sealed class MapPhysicsBox : MonoBehaviour
{
    private const float CellSize = 32f;
    private const int MaxTiles = 16;
    private const float WalkPushSpeed = 210f;
    private const float DashLaunchSpeed = 1650f;
    private const float DashLift = 285f;
    private const float MinPercent = 25f;
    private const float MaxPercent = 200f;
    // The game integrates its player's gravity in level units, so Unity's
    // unscaled gravity would barely move a box the size of one terrain cell.
    private const float FallAcceleration = 1250f;
    private static readonly FieldInfo PlayerDead = Reflect.FieldOf<Movement>("isDead");
    private static readonly FieldInfo DashDirection = Reflect.FieldOf<Movement>("dashDirection");
    private static readonly FieldInfo PlayerCollider = Reflect.FieldOf<Movement>("normalCollider");

    private Rigidbody2D _body;
    private Movement _launchedBy;
    private Collider2D _tunedCollider;
    internal Rigidbody2D Body => _body;
    internal BoxCollider2D Collider { get; private set; }
    internal MapWorld World { get; private set; }
    private bool _walkPush;
    private float _pushSpeed;
    private bool _dashLaunch;
    private float _launchForce;
    private double _zipStep = double.NegativeInfinity;
    private Vector2 _zipDelta;

    public static void Spawn(MapWorld world, JObject obj)
    {
        var ground = world.RealTilemap("ground");
        if (ground == null) throw new InvalidOperationException("the map has no ground collision layer");

        var box = new GameObject("PhysicsBox");
        box.transform.SetParent(world.Root, false);
        box.transform.position = world.Point(obj);
        box.layer = ground.gameObject.layer;
        // The movement controller treats this tag as a surface that refills
        // all three abilities, including when its ground and wall probes hit.
        if (obj["refreshAbilities"]?.Type == JTokenType.Boolean && obj["refreshAbilities"].Value<bool>()) box.tag = "Ground";

        var collider = box.AddComponent<BoxCollider2D>();
        var size = new Vector2(Dimension(obj["w"]), Dimension(obj["h"]));
        collider.size = size;
        // Ground layers can exclude themselves because ordinary terrain is
        // static. These dynamic bodies need to hit it and each other.
        collider.includeLayers = (1 << box.layer) | world.ZipLayers;

        var body = box.AddComponent<Rigidbody2D>();
        body.constraints = RigidbodyConstraints2D.FreezeRotation;
        body.collisionDetectionMode = CollisionDetectionMode2D.Continuous;
        body.interpolation = RigidbodyInterpolation2D.Interpolate;
        body.linearDamping = 1f;
        body.gravityScale = FallAcceleration / Mathf.Max(0.01f, -Physics2D.gravity.y);
        var physics = box.AddComponent<MapPhysicsBox>();
        physics._body = body;
        physics.Collider = collider;
        physics.World = world;
        world.PhysicsBoxes.Add(physics);
        physics._walkPush = IsEnabled(obj["walkPush"]);
        physics._pushSpeed = WalkPushSpeed * Multiplier(obj["pushSpeed"]);
        physics._dashLaunch = IsEnabled(obj["dashLaunch"]);
        physics._launchForce = Multiplier(obj["launchForce"]);
        if (!physics._walkPush || physics._pushSpeed != WalkPushSpeed || !physics._dashLaunch || physics._launchForce != 1f)
        {
            physics._tunedCollider = collider;
            var player = MapUpgrades.GamePlayer();
            if (player != null)
                physics.IgnorePlayerImpulse(PlayerCollider?.GetValue(player) as Collider2D ?? player.GetComponent<Collider2D>());
        }

        var terrain = ground.GetComponent<TilemapRenderer>();
        AddFace(box.transform, terrain, size, new Color32(83, 62, 53, 255), 1);
        AddFace(box.transform, terrain, size * 0.8f, new Color32(182, 129, 82, 255), 2);
        MapGroups.Add(world, obj, box);
    }

    private static float Dimension(JToken token)
    {
        var size = token?.Value<float>() ?? CellSize;
        if (float.IsNaN(size) || float.IsInfinity(size)) return CellSize;
        return Mathf.Clamp(Mathf.Floor(size / CellSize + 0.5f), 1f, MaxTiles) * CellSize;
    }

    private static float Multiplier(JToken token)
    {
        if (token?.Type is not (JTokenType.Integer or JTokenType.Float)) return 1f;
        var percent = token.Value<float>();
        return float.IsNaN(percent) || float.IsInfinity(percent) ? 1f : Mathf.Clamp(percent, MinPercent, MaxPercent) / 100f;
    }

    private static bool IsEnabled(JToken token) => token?.Type != JTokenType.Boolean || token.Value<bool>();

    // Keep the box solid to the player. The scripted contact below applies the
    // configured speed without an extra Unity impulse from their collider.
    private void IgnorePlayerImpulse(Collider2D playerCollider)
    {
        if (_tunedCollider == null || playerCollider == null || playerCollider.gameObject.layer == gameObject.layer) return;
        int playerLayer = 1 << playerCollider.gameObject.layer;
        int receive = _tunedCollider.forceReceiveLayers;
        if ((receive & playerLayer) != 0) _tunedCollider.forceReceiveLayers = receive & ~playerLayer;
    }

    private void FixedUpdate()
    {
        if (_launchedBy != null && !_launchedBy.dashActive) _launchedBy = null;
    }

    // Two movers supporting the same box may ask for the same move. If they
    // disagree, the second waits until the next physics step.
    internal bool CanMoveWithZip(Vector2 delta) => _zipStep != Time.fixedTimeAsDouble
        || (_zipDelta - delta).sqrMagnitude <= 0.000001f;

    internal void MoveWithZip(Vector2 delta, bool riding)
    {
        if (_zipStep == Time.fixedTimeAsDouble) return;
        _zipStep = Time.fixedTimeAsDouble;
        _zipDelta = delta;
        if (!riding)
        {
            _body.position += delta;
            return;
        }

        // Move at the platform's speed during the same physics step. Moving
        // the position ahead of the platform let its contact push us again.
        // Keep any independent sideways motion (e.g. the player's walk push),
        // and settle downward motion against the supporting surface.
        float dt = Time.fixedDeltaTime;
        var velocity = _body.linearVelocity;
        velocity.y = Mathf.Max(0f, velocity.y);
        velocity /= 1f + _body.linearDamping * dt;
        _body.linearVelocity = velocity;
        _body.MovePosition(_body.position + delta + velocity * dt);
    }

    private void OnDestroy() => World?.PhysicsBoxes.Remove(this);

    private void OnCollisionEnter2D(Collision2D collision) => PushFromContact(collision);
    private void OnCollisionStay2D(Collision2D collision) => PushFromContact(collision);

    private void PushFromContact(Collision2D collision)
    {
        var playerCollider = collision.collider;
        var player = playerCollider.GetComponentInParent<Movement>();
        if (player == null || PlayerDead?.GetValue(player) is true) return;
        IgnorePlayerImpulse(playerCollider);
        var towardBox = _body.position - (Vector2)playerCollider.bounds.center;
        if (gameObject.CompareTag("Ground"))
        {
            // A side contact can refill even if wall jumping is locked. The
            // normal ground probe already handles standing on the box.
            for (int i = 0; i < collision.contactCount; i++)
            {
                var normal = collision.GetContact(i).normal;
                if (Mathf.Abs(normal.x) <= Mathf.Abs(normal.y)) continue;
                player.wallJumpsLeft = player.maxWallJumps;
                player.airJumpsLeft = player.maxAirJumps;
                player.airDashesLeft = player.maxAirDashes;
                break;
            }
        }
        if (player.dashActive)
        {
            if (!_dashLaunch || _launchedBy == player) return;
            var dash = DashDirection?.GetValue(player) is Vector2 direction ? direction : player.Velocity;
            if (dash.sqrMagnitude < 0.01f) dash = player.Velocity;
            dash = dash.normalized;
            for (int i = 0; i < collision.contactCount; i++)
            {
                var normal = collision.GetContact(i).normal;
                if (Vector2.Dot(normal, towardBox) < 0f) normal = -normal;
                if (Vector2.Dot(dash, normal) <= 0.1f) continue;
                _launchedBy = player;
                _body.linearVelocity = (dash * DashLaunchSpeed + Vector2.up * (DashLift * Mathf.Abs(dash.x))) * _launchForce;
                return;
            }
            return;
        }

        if (!_walkPush) return;
        float side = Mathf.Sign(towardBox.x);
        if (player.MoveAxis.x * side <= 0.1f) return;
        for (int i = 0; i < collision.contactCount; i++)
        {
            var normal = collision.GetContact(i).normal;
            if (Mathf.Abs(normal.x) <= Mathf.Abs(normal.y)) continue;
            var velocity = _body.linearVelocity;
            if (velocity.x * side < _pushSpeed)
                _body.linearVelocity = new Vector2(side * _pushSpeed, velocity.y);
            return;
        }
    }

    private static void AddFace(Transform parent, TilemapRenderer terrain, Vector2 size, Color color, int order)
    {
        var face = new GameObject("Face");
        face.transform.SetParent(parent, false);
        face.transform.localScale = new Vector3(size.x, size.y, 1f);
        var sr = face.AddComponent<SpriteRenderer>();
        sr.sprite = ZonePanel.White();
        sr.color = color;
        if (terrain != null) sr.sortingLayerID = terrain.sortingLayerID;
        sr.sortingOrder = (terrain != null ? terrain.sortingOrder : 0) + order;
    }
}
