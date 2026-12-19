using System;
using System.Reflection;
using Newtonsoft.Json.Linq;
using Recharge.ModApi;
using UnityEngine;
using UnityEngine.Tilemaps;

namespace Recharge.Module.Maps;

[DefaultExecutionOrder(1000)]
internal sealed class MapPhysicsBox : MonoBehaviour
{
    private const float CellSize = 32f;
    private const int MaxTiles = 16;
    private const float WalkPushSpeed = 210f;
    private const float DashLaunchSpeed = 1650f;
    private const float DashLift = 285f;
    private const float WallSlideMaxRise = 200f;
    private const float MinPercent = 25f;
    private const float MaxPercent = 200f;
    // The game integrates its player's gravity in level units, so Unity's
    // unscaled gravity would barely move a box the size of one terrain cell.
    private const float FallAcceleration = 1250f;
    private static readonly FieldInfo PlayerDead = Reflect.FieldOf<Movement>("isDead");
    private static readonly FieldInfo DashDirection = Reflect.FieldOf<Movement>("dashDirection");
    private static readonly FieldInfo PlayerCollider = Reflect.FieldOf<Movement>("normalCollider");
    private static readonly MethodInfo PlaySfx = Reflect.MethodOf<Movement>("playSFX");

    private Rigidbody2D _body;
    private Movement _launchedBy;
    private Movement _forcePlayer;
    internal Rigidbody2D Body => _body;
    internal BoxCollider2D Collider { get; private set; }
    internal readonly System.Collections.Generic.List<BoxCollider2D> Colliders = new System.Collections.Generic.List<BoxCollider2D>();
    internal Bounds Bounds
    {
        get
        {
            var bounds = Collider.bounds;
            foreach (var part in Colliders) if (part != Collider) bounds.Encapsulate(part.bounds);
            return bounds;
        }
    }
    internal MapWorld World { get; private set; }
    private bool _walkPush;
    private bool _wallSlidePush;
    private float _pushSpeed;
    private bool _dashLaunch;
    private float _launchForce;
    private bool _respawnOnRestart;
    private Vector2 _spawnPoint;
    private double _respawnStep = double.NegativeInfinity;
    private double _zipStep = double.NegativeInfinity;
    private Vector2 _zipDelta;
    private bool _zipRiding;
    private Vector2 _zipMotion;
    private bool _boxTransfer;
    private bool _launchPlayer;
    private Movement _impactContact;
    private float _impactStrength;
    internal bool InheritJump { get; private set; }
    internal float InheritStrength { get; private set; }
    private float _bounce;
    private PhysicsMaterial2D _material;
    private Vector2 _beforeContact;
    private double _momentumStep = double.NegativeInfinity;
    private MapZipBoxes _carrier;
    private Vector2 _carrierVelocity;

    public static void Spawn(MapWorld world, JObject obj)
    {
        var ground = world.RealTilemap("ground");
        if (ground == null) throw new InvalidOperationException("the map has no ground collision layer");

        var box = new GameObject("PhysicsBox");
        box.transform.SetParent(world.Root, false);
        var spawnPoint = world.LevelPoint(obj);
        box.transform.position = MapWorld.Live(spawnPoint);
        box.layer = ground.gameObject.layer;
        // The movement controller treats this tag as a surface that refills
        // all three abilities, including when its ground and wall probes hit.
        if (obj["refreshAbilities"]?.Type == JTokenType.Boolean && obj["refreshAbilities"].Value<bool>()) box.tag = "Ground";

        var size = new Vector2(Dimension(obj["w"]), Dimension(obj["h"]));
        int width = Mathf.RoundToInt(size.x / CellSize), height = Mathf.RoundToInt(size.y / CellSize);
        var cells = MapPhysicsBoxTiles.Read(obj["tiles"], width, height);
        var rects = MapPhysicsBoxTiles.Rectangles(cells, width, height);

        var body = box.AddComponent<Rigidbody2D>();
        body.constraints = RigidbodyConstraints2D.FreezeRotation;
        body.collisionDetectionMode = CollisionDetectionMode2D.Continuous;
        body.interpolation = RigidbodyInterpolation2D.Interpolate;
        body.linearDamping = 1f;
        body.gravityScale = FallAcceleration / Mathf.Max(0.01f, -Physics2D.gravity.y);
        var physics = box.AddComponent<MapPhysicsBox>();
        physics._body = body;
        foreach (var rect in rects)
        {
            var collider = box.AddComponent<BoxCollider2D>();
            collider.size = new Vector2(rect.width, rect.height) * CellSize;
            collider.offset = new Vector2(rect.x + rect.width * 0.5f, rect.y + rect.height * 0.5f) * CellSize - size * 0.5f;
            // Terrain can exclude its own layer. Every dynamic surface needs to hit it and other boxes.
            collider.includeLayers = (1 << box.layer) | world.ZipLayers;
            physics.Colliders.Add(collider);
        }
        physics.Collider = physics.Colliders[0];
        physics.World = world;
        world.PhysicsBoxes.Add(physics);
        physics._walkPush = IsEnabled(obj["walkPush"]);
        physics._wallSlidePush = obj["wallSlidePush"]?.Type == JTokenType.Boolean && obj["wallSlidePush"].Value<bool>();
        physics._pushSpeed = WalkPushSpeed * Multiplier(obj["pushSpeed"]);
        physics._dashLaunch = IsEnabled(obj["dashLaunch"]);
        physics._launchForce = Multiplier(obj["launchForce"]);
        physics._respawnOnRestart = obj["respawnOnRestart"]?.Type == JTokenType.Boolean && obj["respawnOnRestart"].Value<bool>();
        physics._spawnPoint = spawnPoint;
        body.mass = MapMomentum.Number(obj["mass"], 1f, 0.1f, 100f);
        physics._boxTransfer = IsEnabled(obj["boxTransfer"]);
        physics._launchPlayer = obj["launchPlayer"]?.Type == JTokenType.Boolean && obj["launchPlayer"].Value<bool>();
        physics._impactStrength = MapMomentum.Percent(obj["impactStrength"]);
        physics.InheritJump = obj["inheritJump"]?.Type == JTokenType.Boolean && obj["inheritJump"].Value<bool>();
        physics.InheritStrength = MapMomentum.Percent(obj["inheritStrength"]);
        physics._bounce = MapMomentum.Number(obj["bounciness"], 0f, 0f, 100f) / 100f;
        if (physics._bounce > 0f)
        {
            physics._material = new PhysicsMaterial2D("Recharge box")
            {
                friction = physics.Collider.friction, frictionCombine = physics.Collider.frictionCombine,
                bounciness = physics._bounce, bounceCombine = PhysicsMaterialCombine2D.Maximum,
            };
            foreach (var collider in physics.Colliders) collider.sharedMaterial = physics._material;
        }
        if (world.ZipPlayer == null) world.ZipPlayer = MapUpgrades.GamePlayer();
        physics.ConfigurePlayerImpulses(world.ZipPlayer);

        var terrain = ground.GetComponent<TilemapRenderer>();
        foreach (var cell in cells)
        {
            var face = new GameObject("BoxTile");
            face.transform.SetParent(box.transform, false);
            face.transform.localPosition = (Vector2)cell * CellSize + Vector2.one * (CellSize / 2f) - size * 0.5f;
            var sprite = MapPhysicsBoxTiles.Art(MapPhysicsBoxTiles.Mask(cells, cell));
            if (sprite != null)
            {
                var sr = face.AddComponent<SpriteRenderer>();
                sr.sprite = sprite;
                if (terrain != null) sr.sortingLayerID = terrain.sortingLayerID;
                sr.sortingOrder = (terrain != null ? terrain.sortingOrder : 0) + 1;
            }
            else
            {
                AddFace(face.transform, terrain, Vector2.one * CellSize, new Color32(83, 62, 53, 255), 1);
                AddFace(face.transform, terrain, Vector2.one * (CellSize * 0.8f), new Color32(182, 129, 82, 255), 2);
            }
        }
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

    internal static Collider2D GetPlayerCollider(Movement player)
    {
        if (player == null) return null;
        var collider = PlayerCollider?.GetValue(player) as Collider2D;
        return collider != null ? collider : player.GetComponent<Collider2D>();
    }

    internal static bool PlayerIsActive(Movement player) => player != null && PlayerDead?.GetValue(player) is not true;

    // The game normally chooses its non-refilling moss surface for an
    // untagged collider. Tell the native contact code when it is a solid box,
    // without changing the box's ability refresh setting or the other terrain.
    internal static bool NonRefillingContact(Movement player, Collider2D collider, bool standing, bool wasBox)
    {
        if (MapManager.CurrentMapId == null || collider == null) return false;
        var box = collider.GetComponent<MapPhysicsBox>();
        // A continuous slide does not restart its sound when the surface
        // changes, so switch the existing loop at the box boundary as well.
        if (!standing && player != null && player.OnWall && !player.dashActive && player.audioSource != null)
        {
            var clip = player.audioSource.clip;
            if (box != null && clip != null && clip == player.GrassSlideSFX && player.MetalSlideSFX != null)
                PlaySfx?.Invoke(player, new object[] { "wallSlide" });
            else if (wasBox && box == null && !collider.CompareTag("Ground") && clip != null && clip == player.MetalSlideSFX && player.GrassSlideSFX != null)
                PlaySfx?.Invoke(player, new object[] { "grassWallSlide" });
        }
        return box != null && !box.gameObject.CompareTag("Ground");
    }

    // Apply this before the first physics contact, including for default boxes.
    // A respawn or player change can give the map a different player collider.
    private void ConfigurePlayerImpulses(Movement player)
    {
        if (player == null || _forcePlayer == player) return;
        var collider = GetPlayerCollider(player);
        if (collider == null) return;
        IgnorePlayerImpulse(collider);
        _forcePlayer = player;
    }

    // Keep the box solid to the player and terrain. Player contact forces can
    // otherwise press a resting box into the floor; walking and dashing move
    // it explicitly in PushFromContact.
    private void IgnorePlayerImpulse(Collider2D playerCollider)
    {
        if (Collider == null || playerCollider == null || playerCollider.gameObject.layer == gameObject.layer) return;
        int playerLayer = 1 << playerCollider.gameObject.layer;
        foreach (var collider in Colliders)
        {
            int receive = collider.forceReceiveLayers;
            if ((receive & playerLayer) != 0) collider.forceReceiveLayers = receive & ~playerLayer;
        }
    }

    private void FixedUpdate()
    {
        ConfigurePlayerImpulses(World?.ZipPlayer);
        if (_launchedBy != null && !_launchedBy.dashActive) _launchedBy = null;
        PrepareMomentum();
        MapBoxPlayerContacts.Step(World);
    }

    private void PrepareMomentum()
    {
        if (_momentumStep == Time.fixedTimeAsDouble) return;
        _momentumStep = Time.fixedTimeAsDouble;
        if (_carrier != null && !HasZipRide)
        {
            if (!_carrier.isActiveAndEnabled) ClearCarrier(_carrier);
            else if (_carrier.Supports(this)) _carrierVelocity = Vector2.zero;
            else
            {
                _body.linearVelocity += _carrierVelocity * _carrier.BoxInheritance;
                ClearCarrier(_carrier);
            }
        }
        _beforeContact = MomentumVelocity;
        if (_impactContact != null)
        {
            var player = GetPlayerCollider(_impactContact);
            bool touching = false;
            if (PlayerIsActive(_impactContact) && player != null)
                foreach (var part in Colliders)
                {
                    var distance = part.Distance(player);
                    if (distance.isValid && distance.distance <= 0.2f) { touching = true; break; }
                }
            if (!touching) _impactContact = null;
        }
    }

    internal static void RespawnForRestart(MapWorld world)
    {
        foreach (var box in world.PhysicsBoxes)
            if (box != null && box._respawnOnRestart) box.Respawn();
    }

    private void Respawn()
    {
        // Keep the placement in level space; the floating origin may have
        // shifted since the box spawned or was carried away by a zip.
        var position = MapWorld.Live(_spawnPoint);
        transform.position = position;
        _body.position = position;
        _body.linearVelocity = Vector2.zero;
        _body.angularVelocity = 0f;
        _zipStep = double.NegativeInfinity;
        _zipDelta = _zipMotion = Vector2.zero;
        _zipRiding = false;
        _carrier = null;
        _carrierVelocity = _beforeContact = Vector2.zero;
        _momentumStep = double.NegativeInfinity;
        _launchedBy = null;
        _impactContact = null;
        _respawnStep = Time.fixedTimeAsDouble;
        if (_body.simulated && gameObject.activeInHierarchy) _body.WakeUp();
    }

    // Two movers supporting the same box may ask for the same move. If they
    // disagree, the second waits until the next physics step.
    internal bool CanMoveWithZip(Vector2 delta) => _zipStep != Time.fixedTimeAsDouble
        || (_zipDelta - delta).sqrMagnitude <= 0.000001f;

    internal bool HasZipRide => _zipRiding && _zipStep == Time.fixedTimeAsDouble;

    internal Vector2 MotionThisStep(float dt)
    {
        // The player contact sweep may inspect this box before its own FixedUpdate.
        PrepareMomentum();
        if (HasZipRide) return _zipMotion;
        var velocity = _body.linearVelocity + Physics2D.gravity * (_body.gravityScale * dt);
        return velocity * dt / (1f + _body.linearDamping * dt);
    }

    internal Vector2 MomentumVelocity => HasZipRide ? _zipMotion / Time.fixedDeltaTime : _body.linearVelocity;

    internal void ClearCarrier(MapZipBoxes carrier)
    {
        if (_carrier != carrier) return;
        _carrier = null;
        _carrierVelocity = Vector2.zero;
    }

    internal void MoveWithZip(Vector2 delta, bool riding, MapZipBoxes carrier)
    {
        if (_zipStep == Time.fixedTimeAsDouble) return;
        _zipStep = Time.fixedTimeAsDouble;
        _zipDelta = delta;
        _zipRiding = riding;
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
        if (carrier.BoxInheritance > 0f)
        {
            _carrier = carrier;
            _carrierVelocity = delta / dt;
        }
        else if (_carrier != null) ClearCarrier(_carrier);
        var velocity = _body.linearVelocity;
        velocity.y = Mathf.Max(0f, velocity.y);
        velocity /= 1f + _body.linearDamping * dt;
        _body.linearVelocity = velocity;
        _zipMotion = delta + velocity * dt;
        _body.MovePosition(_body.position + _zipMotion);
    }

    private void OnDestroy()
    {
        World?.PhysicsBoxes.Remove(this);
        if (_material != null) Destroy(_material);
    }

    private void OnDisable()
    {
        _carrier = null;
        _carrierVelocity = Vector2.zero;
        _impactContact = null;
    }

    private void OnCollisionEnter2D(Collision2D collision)
    {
        ReceiveBoxMomentum(collision);
        if (_launchPlayer && _impactContact == null && _respawnStep != Time.fixedTimeAsDouble)
        {
            var impulse = MapMomentum.ImpactPlayer(collision, _beforeContact, _body.mass / (_body.mass + 1f) * (1f + _bounce) * _impactStrength, true);
            if (impulse.sqrMagnitude > 0f)
            {
                _impactContact = collision.collider.GetComponentInParent<Movement>();
                if (!HasZipRide) _body.linearVelocity -= impulse / _body.mass;
            }
        }
        PushFromContact(collision);
    }

    private void OnCollisionStay2D(Collision2D collision)
    {
        ReceiveBoxMomentum(collision);
        PushFromContact(collision);
    }

    private void ReceiveBoxMomentum(Collision2D collision)
    {
        var other = collision.rigidbody != null ? collision.rigidbody.GetComponent<MapPhysicsBox>() : null;
        if (other == null || (_boxTransfer && other._boxTransfer)) return;
        // Keep the solid contact response, but discard speed gained from another box.
        var velocity = _body.linearVelocity;
        for (int i = 0; i < collision.contactCount; i++)
        {
            var normal = collision.GetContact(i).normal;
            float previous = Vector2.Dot(_beforeContact, normal);
            float gained = Vector2.Dot(velocity, normal) - Mathf.Max(previous, -previous * _bounce);
            if (gained > 0f) velocity -= normal * gained;
        }
        _body.linearVelocity = velocity;
    }

    private void PushFromContact(Collision2D collision)
    {
        // The reset may have happened in another trigger callback this step.
        // Ignore contacts from the box's previous position until physics runs again.
        if (_respawnStep == Time.fixedTimeAsDouble) return;
        var playerCollider = collision.collider;
        var player = playerCollider.GetComponentInParent<Movement>();
        if (!PlayerIsActive(player)) return;
        IgnorePlayerImpulse(playerCollider);
        var surface = collision.otherCollider != null ? collision.otherCollider : Collider;
        MapBoxPlayerContacts.Separate(playerCollider, this, surface);
        var towardBox = (Vector2)surface.bounds.center - (Vector2)playerCollider.bounds.center;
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

        // Movement enters its wall slide on the next probe after a new side
        // contact. Also cover that first contact at the game's slide speed.
        bool wallSliding = !player.onGround && (player.OnWall || (player.wallJumpUnlocked && player.Velocity.y <= WallSlideMaxRise));
        if (!_walkPush || (!_wallSlidePush && wallSliding)) return;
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
