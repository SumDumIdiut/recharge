using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using Recharge.Loader.Core;
using Recharge.Loader.Core.Maps;
using Recharge.ModApi;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Recharge.Module.Maps;

/// <summary>
/// The Maps (Navigator) module built into RechargeLoader 2. Its id replaces the old hub mod "recharge.maps",
/// so a mod folder of that name is skipped by the handover rule. The loader constructs it and calls
/// <see cref="OnLoad"/> with the host once the pause menu exists.
/// </summary>
public sealed class RechargeMapsModule : IBuiltinModule, IRechargeMod, IMapPlaytest
{
    public static System.Collections.IEnumerator WrapZipMotion(System.Collections.IEnumerator motion, PlatformMover mover) =>
        MapZipBoxes.Wrap(motion, mover);
    public static bool NativeBoxSurface(Movement player, Collider2D collider, bool standing, bool wasBox) =>
        MapPhysicsBox.NonRefillingContact(player, collider, standing, wasBox);
    public static bool NativeBoxJumpMomentum(Movement player, bool useHistory) => MapMomentum.BoxJump(player, useHistory);
    public static Vector2 NativePlatformMomentum(Movement player, Vector2 velocity, bool useHistory) => MapMomentum.PlatformJump(player, velocity, useHistory);

    public string Id => MapRules.ModuleId;
    public string Name => "Navigator";
    public string DisplayName => Name;
    public string ReplacesModId => MapRules.ModuleId;
    public string LegacyModId => MapRules.ModuleId;
    public Version Version => new Version(2, 0, 0);

    public bool Handles(string modId) => string.Equals(modId, MapRules.ModuleId, StringComparison.OrdinalIgnoreCase);

    public static string ResolveSavePath(string path) => SaveSlots.NativePath(path);
    public static string ResolveSavePreference(string key) => SaveSlots.PreferenceKey(key);
    public static void NativeSaveComplete() => SaveSlots.NativeSaveComplete();
    public static bool PuzzleRewardUnlocked => PuzzleProgress.RewardUnlocked;

    public static void NativeCourseStopped(courseScript course, GameObject player, bool finished, float time)
    {
        try { PuzzleProgress.CourseStopped(course, player, finished, time); }
        catch (Exception e) { Debug.LogWarning("[RechargeMaps] puzzle course: " + e.Message); }
    }

    public static void NativeCheckpointEntered(checkpointScript checkpoint, Collider2D other)
    {
        try { PuzzleProgress.CheckpointEntered(checkpoint, other); }
        catch (Exception e) { Debug.LogWarning("[RechargeMaps] puzzle checkpoint: " + e.Message); }
    }

    /// <summary>Starts or resumes the private puzzle slot through the same transition as a Base Game save.</summary>
    public static bool PlayPuzzleSave(pauseMenuScript menu)
    {
        if (menu == null || SceneManager.GetActiveScene().name != "MainMenu"
            || DoorTransition.Busy || Reflect.GetField<bool>(menu, "changingSceneNow")) return false;

        SaveSession session = null;
        try
        {
            // The title screen has no live player save to flush. Wait for any previous session to finish closing.
            if (SaveSlots.Active != null) throw new IOException("The previous save is still closing. Try again in a moment.");
            session = SaveSlots.PreparePuzzleSave();
            MapManager.LeaveTo(menu, false, session);
            return true;
        }
        catch (Exception e)
        {
            if (session != null && SaveSlots.Active == session) SaveSlots.EndSession();
            Debug.LogWarning("[RechargeMaps] Couldn't open the secret save: " + e.Message);
            MapMessage.Show("Couldn't open the secret save.\n" + e.Message, 5f);
            return false;
        }
    }

    public void OnLoad(IRechargeHost host)
    {
        MapEvents.Host = host;
        MenuPager.ModsPageBuilt += PuzzlePage.Install;
        MapSaves.Recover();
        SaveSlots.Initialize();
        PuzzleProgress.ValidateOnStartup(host);
        MapManager.GetOrCreate();
        MapMenuBuilder.Install(host.PauseMenu);
        RechargeSettingsPanel.Install(host.PauseMenu);

        // host.PauseMenu is a one-time snapshot; every later scene load creates a new pauseMenuScript,
        // so re-install against whatever instance is live each time a scene loads.
        PauseMenuHelper.OnMenuReady(host, MapMenuBuilder.Install);
        PauseMenuHelper.OnMenuReady(host, RechargeSettingsPanel.Install);

        host.Events.On(MapRules.LoadRequestedEvent, payload =>
        {
            var mapId = payload as string;
            if (string.IsNullOrEmpty(mapId)) return;
            var menu = PauseMenuHelper.FindMenu();
            if (menu == null || DoorTransition.Busy) return;
            var id = SaveSlots.MapId(mapId);
            // App requests previously resumed the map's single save. Resume
            // the most recently used matching slot after that save migrates.
            var entry = SaveSlots.Library?.Scan().Where(e => e.Metadata?.Matches(SaveLibrary.Custom, id) == true)
                .OrderByDescending(e => e.Metadata.Saved ?? e.Metadata.Created).FirstOrDefault();
            MapManager.Instance.PlayMap(mapId, menu, false, entry == null ? null : SaveSlots.Prepare(entry, mapId));
        });

        PlayRequestedTestMap();
    }

    public Task TestMapAsync(string mapId) => MapPlaytest.Start(mapId);

    // Keep the older autoplay file entry point working. Wait for the same test to finish before
    // consuming its request, so a slow menu or a failed transition cannot silently lose it.
    private async void PlayRequestedTestMap()
    {
        var request = MapPaths.AutoplayFile;
        if (!File.Exists(request)) return;
        try
        {
            var mapId = File.ReadAllText(request).Trim();
            if (mapId.Length == 0) return;
            await TestMapAsync(mapId);
            if (File.Exists(request) && File.ReadAllText(request).Trim() == mapId) File.Delete(request);
        }
        catch (Exception e) { Debug.LogWarning("[RechargeMaps] map maker's test request: " + e.Message); }
    }

    public void OnUnload() { }
}
