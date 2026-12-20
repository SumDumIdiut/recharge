using UnityEngine;

namespace Recharge.Module.Maps;

// The player's Movement controller overwrites body.linearVelocity from its own internal Velocity + momentum
// every physics frame (Movement.FixedUpdate: body.linearVelocity = Velocity + momentum + movingPlatformVelocity),
// so a direct body.linearVelocity write from a trigger is gone on the very next frame - which is why launch
// pads and wind did nothing in-game. The game's own spring (SpringScript -> Movement.hitSpring) instead writes
// the internal Velocity (vertical, gravity-integrated, persists) and addMomentum (horizontal, decays but is not
// input-clobbered). We mirror that here. The short native takeoff window is set through MoveStat.
internal static class MoveImpulse
{
    // A one-shot launch of (vx, vy) game units/second, like a spring/launch pad.
    public static void Launch(Movement mv, Vector2 v)
    {
        if (mv == null) return;
        try
        {
            mv.onGround = false;
            if (v.y > 0f)
            {
                // Native springs protect takeoff with a short recent-jump
                // window. Without it, the ground probe cancels a launch
                // while the player is still touching the floor.
                mv.OnWall = false;
                MoveStat.SetBool(mv, "MostRecentUpwardsMoveWasNormalJump", false);
                MoveStat.SetBool(mv, "recentlyJumped", true);
                mv.CancelInvoke("endRecentJump");
                mv.Invoke("endRecentJump", 0.03f);
            }
            mv.Velocity = new Vector2(mv.Velocity.x, v.y);
            if (Mathf.Abs(v.x) > 0.01f) mv.addMomentum(new Vector2(Mathf.Sign(v.x), 0f), Mathf.Abs(v.x) / 10f);
        }
        catch (System.Exception e) { Debug.LogWarning("[RechargeMaps] launch impulse failed: " + e.Message); }
    }

    // A continuous push this frame (wind): nudge momentum, which the controller respects and lets decay.
    public static void Push(Movement mv, Vector2 perFrame)
    {
        if (mv == null) return;
        float m = perFrame.magnitude;
        if (m <= 0.0001f) return;
        try { mv.addMomentum(perFrame / m, m / 10f); }
        catch (System.Exception e) { Debug.LogWarning("[RechargeMaps] wind push failed: " + e.Message); }
    }
}
