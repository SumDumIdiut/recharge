using System.Collections.Generic;
using UnityEngine;

namespace Recharge.Module.Maps;

// Movement assigns a fresh body velocity on every FixedUpdate, even while
// pushing against a dynamic box. Limit the approaching part of that velocity
// before physics runs so narrow boxes cannot be crossed in a single step.
internal static class MapBoxPlayerContacts
{
    private const float MinTravel = 0.001f;
    private const float Penetration = 0.05f;
    private const float SeparationSkin = 0.02f;
    private static readonly List<RaycastHit2D> Hits = new List<RaycastHit2D>();

    public static void Step(MapWorld world)
    {
        if (world == null || world.BoxPlayerContactStep == Time.fixedTimeAsDouble) return;
        world.BoxPlayerContactStep = Time.fixedTimeAsDouble;
        var player = world.ZipPlayer;
        if (!MapPhysicsBox.PlayerIsActive(player)) return;
        var collider = MapPhysicsBox.GetPlayerCollider(player);
        var body = collider != null ? collider.attachedRigidbody : null;
        if (body == null || !body.simulated || !collider.isActiveAndEnabled) return;

        float dt = Time.fixedDeltaTime;
        if (dt <= 0f) return;
        var bounds = collider.bounds;
        var original = body.linearVelocity * dt;
        var travel = original;
        foreach (var box in world.PhysicsBoxes)
        {
            if (box == null || !box.isActiveAndEnabled || !box.Body.simulated || !box.Collider.enabled) continue;
            var boxTravel = box.MotionThisStep(dt);
            // Check the swept and stationary box poses first. Only nearby
            // contacts need the more expensive terrain casts.
            bool near = false;
            foreach (var part in box.Colliders)
                if (TryClamp(bounds, part.bounds, travel, Vector2.zero, out _) || TryClamp(bounds, part.bounds, travel, boxTravel, out _)) { near = true; break; }
            if (!near) continue;
            if (!box.HasZipRide)
            {
                // Gravity against a floor must not cancel horizontal travel.
                foreach (var part in box.Colliders)
                {
                    boxTravel.x = Mathf.Sign(boxTravel.x) * ClearTravel(part, new Vector2(boxTravel.x, 0f), collider);
                    boxTravel.y = Mathf.Sign(boxTravel.y) * ClearTravel(part, new Vector2(0f, boxTravel.y), collider);
                }
            }
            foreach (var part in box.Colliders)
                if (TryClamp(bounds, part.bounds, travel, boxTravel, out var limited)) travel = limited;
        }
        if ((travel - original).sqrMagnitude > MinTravel * MinTravel) body.linearVelocity = travel / dt;
    }

    // The correction is local to the colliding box. When a wall or another
    // solid object genuinely traps the player, keep the game's crush behaviour.
    public static void Separate(Collider2D player, MapPhysicsBox box, Collider2D surface)
    {
        var body = player.attachedRigidbody;
        if (body == null || !body.simulated) return;
        var correction = OverlapCorrection(player.bounds, surface.bounds);
        float depth = correction.magnitude;
        if (depth <= Penetration || !player.Distance(surface).isOverlapped) return;
        var normal = correction / depth;
        var move = correction + normal * SeparationSkin;
        if (ClearTravel(player, move, surface, box.Colliders.Count == 1) + MinTravel < move.magnitude) return;
        body.position += move;
        float closingSpeed = Vector2.Dot(body.linearVelocity - box.Body.linearVelocity, normal);
        if (closingSpeed < 0f) body.linearVelocity -= normal * closingSpeed;
    }

    private static float ClearTravel(Collider2D collider, Vector2 delta, Collider2D ignore, bool ignoreBody = true)
    {
        float distance = delta.magnitude;
        if (distance <= MinTravel) return distance;
        var direction = delta / distance;
        var filter = new ContactFilter2D();
        int layers = Physics2D.GetLayerCollisionMask(collider.gameObject.layer) | (int)collider.includeLayers;
        filter.SetLayerMask(layers & ~(int)collider.excludeLayers);
        Hits.Clear();
        collider.Cast(direction, filter, Hits, distance);
        float allowed = distance;
        foreach (var hit in Hits)
        {
            if (hit.collider == null || hit.collider == ignore ||
                (collider.attachedRigidbody != null && hit.rigidbody == collider.attachedRigidbody) ||
                (ignoreBody && ignore.attachedRigidbody != null && hit.rigidbody == ignore.attachedRigidbody)) continue;
            var other = hit.rigidbody != null ? hit.rigidbody.GetComponent<MapPhysicsBox>() : null;
            if (MapZipBoxes.Approaches(collider, hit, direction, other)) allowed = Mathf.Min(allowed, hit.distance);
        }
        return allowed;
    }

    private static Vector2 OverlapCorrection(Bounds player, Bounds box)
    {
        float left = box.min.x - player.max.x, right = box.max.x - player.min.x;
        float down = box.min.y - player.max.y, up = box.max.y - player.min.y;
        if (left >= 0f || right <= 0f || down >= 0f || up <= 0f) return Vector2.zero;
        float x = -left < right ? left : right, y = -down < up ? down : up;
        return Mathf.Abs(x) <= Mathf.Abs(y) ? new Vector2(x, 0f) : new Vector2(0f, y);
    }

    // Swept axis-aligned rectangles, relative to the moving box.
    // Retain tangential motion and permit contact at the surface.
    private static bool TryClamp(Bounds player, Bounds box, Vector2 travel, Vector2 boxTravel, out Vector2 limited)
    {
        limited = travel;
        var relative = travel - boxTravel;
        if (relative.sqrMagnitude <= MinTravel * MinTravel) return false;

        var overlap = OverlapCorrection(player, box);
        var normal = Vector2.zero;
        float enter = 0f, leave = 1f;
        if (overlap.sqrMagnitude > 0f) normal = overlap.normalized;
        else
        {
            for (int axis = 0; axis < 2; axis++)
            {
                float d = relative[axis];
                if (Mathf.Abs(d) <= MinTravel)
                {
                    if (player.max[axis] <= box.min[axis] || player.min[axis] >= box.max[axis]) return false;
                    continue;
                }
                float near = (box.min[axis] - player.max[axis]) / d;
                float far = (box.max[axis] - player.min[axis]) / d;
                if (near > far) (near, far) = (far, near);
                if (near > enter || (near == enter && normal == Vector2.zero))
                {
                    enter = near;
                    normal = axis == 0 ? new Vector2(-Mathf.Sign(d), 0f) : new Vector2(0f, -Mathf.Sign(d));
                }
                leave = Mathf.Min(leave, far);
                if (enter >= leave) return false;
            }
        }

        float closing = Vector2.Dot(relative, normal);
        if (closing >= -MinTravel || enter >= 1f) return false;
        limited = travel - normal * (closing * (1f - enter));
        return true;
    }
}
