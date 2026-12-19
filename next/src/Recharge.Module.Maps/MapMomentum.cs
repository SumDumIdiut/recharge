using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Recharge.Module.Maps;

// Custom momentum is added to the same accumulator the game uses for zip jumps.
// Ordinary zip jumps keep the game's own history, cooldown and velocity selection.
internal sealed class MapMomentum
{
    private double _boxJumpStep = double.NegativeInfinity;
    private Movement _boxJumpPlayer;
    private MapZipBoxes _jumpZip;
    private Movement _jumpPlayer;
    private double _jumpStep = double.NegativeInfinity;
    private bool _jumpWall;

    internal static float Number(JToken token, float fallback, float min, float max)
    {
        if (token?.Type is not (JTokenType.Integer or JTokenType.Float)) return fallback;
        float value = token.Value<float>();
        return float.IsNaN(value) || float.IsInfinity(value) ? fallback : Mathf.Clamp(value, min, max);
    }

    internal static float Percent(JToken token) => Number(token, 100f, 0f, 300f) / 100f;

    private static MapZipBoxes Zip(PlatformMover mover, MapWorld world)
    {
        var zip = mover != null ? mover.GetComponent<MapZipBoxes>() : null;
        return zip != null && zip.World == world && zip.isActiveAndEnabled ? zip : null;
    }

    private static PlatformMover Touched(Movement player) => player.currentlyTouchedMovingPlatform != null
        ? player.currentlyTouchedMovingPlatform : player.lastTouchedMovingPlatform;

    private static void Add(Movement player, Vector2 velocity)
    {
        player.momentum += Vector2.ClampMagnitude(velocity, 5000f);
        if (velocity.y > 0f) player.onGround = false;
    }

    // Physics impacts only add speed on the first incoming contact. A standing
    // rider, or a player running or dashing into a resting box, is not launched.
    internal static Vector2 ImpactPlayer(Collision2D collision, Vector2 sourceVelocity, float strength, bool box)
    {
        var player = collision.collider.GetComponentInParent<Movement>();
        if (strength <= 0f || !MapPhysicsBox.PlayerIsActive(player) || (box && player.dashActive)) return Vector2.zero;
        var velocity = player.Velocity + player.momentum + player.movingPlatformVelocity;
        for (int i = 0; i < collision.contactCount; i++)
        {
            var normal = -collision.GetContact(i).normal;
            if (normal.y > 0.5f && player.onGround) continue;
            float incoming = Vector2.Dot(sourceVelocity, normal);
            float closing = incoming - Vector2.Dot(velocity, normal);
            if (incoming > 1f && closing > 1f)
            {
                var impulse = Vector2.ClampMagnitude(normal * (Mathf.Min(incoming, closing) * strength), 5000f);
                Add(player, impulse);
                return impulse;
            }
        }
        return Vector2.zero;
    }

    internal static bool BoxJump(Movement player, bool useHistory)
    {
        var world = MapManager.CurrentWorld;
        if (world == null || !useHistory || !MapPhysicsBox.PlayerIsActive(player)) return false;
        var momentum = world.Momentum;
        momentum._jumpZip = Zip(Touched(player), world);
        momentum._jumpPlayer = player;
        momentum._jumpStep = Time.fixedTimeAsDouble;
        momentum._jumpWall = player.OnWall && !player.onGround;
        if (player.currentlyTouchedMovingPlatform != null) return false;
        var collider = MapPhysicsBox.GetPlayerCollider(player);
        if (collider == null) return false;
        var bounds = collider.bounds;
        foreach (var box in world.PhysicsBoxes)
        {
            if (box == null || !box.InheritJump || !box.isActiveAndEnabled || !box.Body.simulated || !box.Collider.enabled) continue;
            bool supported = false;
            foreach (var part in box.Colliders)
            {
                var support = part.bounds;
                float width = Mathf.Min(bounds.max.x, support.max.x) - Mathf.Max(bounds.min.x, support.min.x);
                float height = Mathf.Min(bounds.max.y, support.max.y) - Mathf.Max(bounds.min.y, support.min.y);
                bool top = width > 0.1f && Mathf.Abs(bounds.min.y - support.max.y) <= 1.5f;
                bool side = player.OnWall && height > 0.1f && Mathf.Min(Mathf.Abs(bounds.min.x - support.max.x), Mathf.Abs(bounds.max.x - support.min.x)) <= 1.5f;
                if (top || side) { supported = true; break; }
            }
            if (!supported) continue;
            if (momentum._boxJumpStep != Time.fixedTimeAsDouble || momentum._boxJumpPlayer != player)
            {
                Add(player, box.MomentumVelocity * box.InheritStrength);
                momentum._boxJumpStep = Time.fixedTimeAsDouble;
                momentum._boxJumpPlayer = player;
            }
            return true;
        }
        return false;
    }

    internal static Vector2 PlatformJump(Movement player, Vector2 velocity, bool useHistory)
    {
        var world = MapManager.CurrentWorld;
        if (world == null) return velocity;
        var touched = Touched(player);
        var source = Zip(touched, world);
        var state = world.Momentum;
        // PlayerExit runs a couple of fixed steps after leaving a zip, including
        // when a jump caused the exit. It must respect that jump's option too.
        bool recentJump = state._jumpPlayer == player && Time.fixedTimeAsDouble - state._jumpStep <= 0.12;
        if (!useHistory && touched == null && recentJump) source = state._jumpZip;
        bool jumpExit = recentJump && source != null && state._jumpZip == source;
        // Jumps ask for the velocity history. The platform's native PlayerExit
        // coroutine supplies its current velocity instead when the player leaves.
        return source == null ? velocity : source.Inherit(velocity, jumpExit ? state._jumpWall : player.OnWall && !player.onGround, !useHistory && !jumpExit);
    }
}
