using System;
using System.Collections.Generic;
using UnityEngine;

namespace Recharge.Module.Maps;


// A trade changes the real player's ownership of an ability, not just the
// charges left in the current jump/dash. The game's movement save handles
// those fields; auto-unlocked map mechanics have their own saved override.
internal static class MapTradeAbilities
{
    private static readonly Dictionary<string, string> Labels = new Dictionary<string, string>
    {
        ["dash"] = "Dash", ["doubleJump"] = "Air jump", ["wallJump"] = "Wall jump",
        ["blockSwap"] = "Block swap dash", ["omniDash"] = "Omni dash", ["zipMovers"] = "Zip movers",
        ["refreshers"] = "Orbs", ["teleporters"] = "Teleporters", ["personalLight"] = "Personal light",
    };
    private static readonly Dictionary<string, globalStats.globalUpgradeSet> Globals = new Dictionary<string, globalStats.globalUpgradeSet>
    {
        ["zipMovers"] = globalStats.globalUpgradeSet.zipMoversUnlocked,
        ["refreshers"] = globalStats.globalUpgradeSet.unlockJiggleDrops,
        ["teleporters"] = globalStats.globalUpgradeSet.unlockTeleporters,
    };

    public static bool Known(string kind) => !string.IsNullOrEmpty(kind) && Labels.ContainsKey(kind);
    public static bool Counted(string kind) => kind == "dash" || kind == "doubleJump";
    public static string Label(string kind) => Known(kind) ? Labels[kind] : "Ability";
    public static bool CanGive(Movement mv, string kind) => mv != null && Known(kind) && (!Globals.ContainsKey(kind) || globalStats.globalUpgradeDict != null);

    public static bool Has(Movement mv, string kind)
    {
        if (mv == null || !Known(kind)) return false;
        if (Globals.TryGetValue(kind, out var field)) return globalStats.globalUpgradeDict != null && globalStats.globalUpgradeDict.TryGetValue(field, out var value) && value > 0;
        switch (kind)
        {
            case "dash": return mv.dashUnlocked;
            case "doubleJump": return mv.doubleJumpUnlocked;
            case "wallJump": return mv.wallJumpUnlocked;
            case "blockSwap": return mv.blockSwapUnlocked;
            case "omniDash": return mv.omniDashUnlocked;
            case "personalLight": return mv.lightActive;
            default: return false;
        }
    }

    public static bool CanTake(Movement mv, string kind, bool all, int amount)
    {
        if (!Has(mv, kind)) return false;
        if (all) return true;
        if (kind == "dash") return mv.maxAirDashes >= amount;
        if (kind == "doubleJump") return mv.maxAirJumps >= amount;
        return true;
    }

    public static void Take(Movement mv, string kind, bool all, int amount)
    {
        switch (kind)
        {
            case "dash":
                mv.maxAirDashes = all ? 0 : Math.Max(0, mv.maxAirDashes - amount);
                mv.airDashesLeft = Math.Min(mv.airDashesLeft, mv.maxAirDashes);
                mv.dashUnlocked = mv.maxAirDashes > 0;
                break;
            case "doubleJump":
                mv.maxAirJumps = all ? 0 : Math.Max(0, mv.maxAirJumps - amount);
                mv.airJumpsLeft = Math.Min(mv.airJumpsLeft, mv.maxAirJumps);
                mv.doubleJumpUnlocked = mv.maxAirJumps > 0;
                break;
            default: SetFlag(mv, kind, false, true); break;
        }
    }

    public static void Give(Movement mv, string kind, int amount)
    {
        switch (kind)
        {
            case "dash": mv.dashUnlocked = true; mv.maxAirDashes += amount; mv.airDashesLeft = Math.Min(mv.maxAirDashes, mv.airDashesLeft + amount); break;
            case "doubleJump": mv.doubleJumpUnlocked = true; mv.maxAirJumps += amount; mv.airJumpsLeft = Math.Min(mv.maxAirJumps, mv.airJumpsLeft + amount); break;
            // Omni dash itself is the trade reward. The selected surrender is
            // its whole cost, so it does not deduct another mid-air jump.
            default: SetFlag(mv, kind, true, true); break;
        }
    }

    public static void SetFlag(Movement mv, string kind, bool enabled, bool traded = false)
    {
        if (Globals.TryGetValue(kind, out var field)) globalStats.globalUpgradeDict[field] = enabled ? 1 : 0;
        else switch (kind)
        {
            case "wallJump": mv.wallJumpUnlocked = enabled; MoveStat.SetBool(mv, "canWallJump", enabled); break;
            case "blockSwap": mv.blockSwapUnlocked = enabled; break;
            case "omniDash": mv.omniDashUnlocked = enabled; break;
            case "personalLight": mv.lightActive = enabled; if (mv.personalLight != null) mv.personalLight.enabled = enabled; break;
        }
        if ((Globals.ContainsKey(kind) || kind == "personalLight") && (traded || MapUpgrades.TradeUnlock(kind).HasValue))
            MapUpgrades.RememberTradeUnlock(kind, enabled);
    }

    public static void Refresh(MapWorld world, string kind)
    {
        if (kind == "refreshers") MapUpgrades.RefreshLevelRefreshers(world);
        if (kind == "teleporters")
            foreach (var t in UnityEngine.Object.FindObjectsByType<TeleporterScript>(FindObjectsInactive.Include, FindObjectsSortMode.None)) if (t != null) t.updateVisuals();
    }

    private static IEnumerable<string> SavedKinds()
    {
        foreach (var kind in Globals.Keys) if (MapUpgrades.TradeUnlock(kind).HasValue) yield return kind;
        if (MapUpgrades.TradeUnlock("personalLight").HasValue) yield return "personalLight";
    }

    public static void CaptureUnlocks()
    {
        Movement player = null;
        foreach (var kind in SavedKinds())
        {
            player ??= MapUpgrades.GamePlayer();
            if (player != null) MapUpgrades.RememberTradeUnlock(kind, Has(player, kind));
        }
    }

    public static void RestoreUnlocks(MapWorld world, Movement player)
    {
        if (player == null) return;
        foreach (var kind in SavedKinds())
        {
            SetFlag(player, kind, MapUpgrades.TradeUnlock(kind).Value);
            try { Refresh(world, kind); }
            catch (Exception e) { Debug.LogWarning("[RechargeMaps] restoring trade ability " + kind + ": " + e.Message); }
        }
    }
}
