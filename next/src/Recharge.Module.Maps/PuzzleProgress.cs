using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using Recharge.ModApi;
using Steamworks;
using TMPro;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.UI;
using static Recharge.Module.Maps.PuzzleProof;

namespace Recharge.Module.Maps;

internal sealed class PuzzleProgress : MonoBehaviour
{
    private const float TimeLimit = 12.80f;
    private const string FirstHint = "2, 12.80, the long way";
    private const string ReverseHint = "3, reverve, exit throuh the back";
    private const string CompletionHint = "Good job you have found everything...";
    private static PuzzleProgress _active;
    internal static bool RewardUnlocked { get; private set; }

    private readonly HashSet<checkpointScript> _hits = new HashSet<checkpointScript>();
    private checkpointScript[] _checkpoints;
    private SaveSession _session;
    private courseScript _course;
    private TMP_Text _hint;
    private ulong _steamId;
    private Dictionary<int, string> _proofs;

    private bool HasCompleted(int id) => _proofs != null && _proofs.TryGetValue(id, out var proof)
        && _session.Entry.Metadata.CompletedPuzzles?.Any(value => string.Equals(value, proof, StringComparison.OrdinalIgnoreCase)) == true;
    private bool IsActive => _session == SaveSlots.PuzzleSession;
    private bool PageSolved => HasCompleted(TimedCourse) && HasCompleted(ModsPage);
    public static PuzzleProgress ActivePage => _active != null && _active.IsActive
        && _active.HasCompleted(TimedCourse) && !_active.HasCompleted(ModsPage) ? _active : null;
    internal bool ReverseUnlocked => IsActive && PageSolved;
    internal bool ReverseCollected => PageSolved && HasCompleted(ReverseCourse);

    public static void ValidateOnStartup(IRechargeHost host)
    {
        host.OnUpdate += CheckAccount;

        void CheckAccount()
        {
            // Steam may not be ready until after the first menu is built.
            try
            {
                if (!TryGetSteamId(out var steamId)) return;
                RewardUnlocked = SaveSlots.ValidatePuzzleProgress(steamId);
            }
            catch (Exception e) { Debug.LogWarning("[RechargeMaps] couldn't validate puzzle progress: " + e.Message); }
            host.OnUpdate -= CheckAccount;
        }
    }

    public static void Install(Scene scene)
    {
        var session = SaveSlots.PuzzleSession;
        if (session?.InGameplay != true) return;

        var roots = scene.GetRootGameObjects();
        var course = roots.FirstOrDefault(root => root.name == "Courses")?.transform.Find("course 2")?.GetComponent<courseScript>();
        var zone = roots.FirstOrDefault(root => root.name == "Zone 1");
        if (course == null || zone == null) return;

        // The extra checkpoint by the entrance and the one in the secret
        // area are outside the timed route. Count the three route markers.
        var checkpoints = new[] { "Checkpoint (1)", "Checkpoint (2)", "Checkpoint (3)" }
            .Select(name => course.transform.Find("DisableBits/" + name)?.GetComponent<checkpointScript>()).ToArray();
        if (checkpoints.Any(checkpoint => checkpoint == null))
        {
            Debug.LogWarning("[RechargeMaps] the Course 2 puzzle checkpoints couldn't be found");
            return;
        }

        var board = new GameObject("Puzzle Hint", typeof(RectTransform), typeof(Canvas));
        // Parenting to the level keeps the sign at the vanilla entrance when
        // the game's floating origin shifts, including when a save is resumed.
        board.transform.SetParent(zone.transform, false);
        board.transform.position = MapWorld.Live(new Vector2(0f, 90f));
        var puzzle = board.AddComponent<PuzzleProgress>();
        puzzle._session = session;
        puzzle._course = course;
        puzzle._checkpoints = checkpoints;
        puzzle.BindSteamAccount();
        puzzle.BuildHint(zone.GetComponentInChildren<TMP_Text>(true)?.font);
        _active = puzzle;
        if (puzzle.ReverseUnlocked) puzzle.InstallReverseCourse();
    }

    private void BuildHint(TMP_FontAsset font)
    {
        var size = new Vector2(280f, 88f);
        ((RectTransform)transform).sizeDelta = size;
        var canvas = GetComponent<Canvas>();
        canvas.renderMode = RenderMode.WorldSpace;
        canvas.sortingOrder = 100;
        var background = gameObject.AddComponent<Image>();
        background.color = new Color(0.10f, 0.10f, 0.10f, 0.94f);
        background.raycastTarget = false;
        _hint = PanelWidgets.CreateLabel(transform, font != null ? font : TMP_Settings.defaultFontAsset,
            Vector2.zero, size - new Vector2(20f, 12f), "", 16f);
        _hint.raycastTarget = false;
        _hint.textWrappingMode = TextWrappingModes.Normal;
        _hint.enableAutoSizing = true;
        _hint.fontSizeMin = 12f;
        _hint.fontSizeMax = 16f;
        RefreshHint();
    }

    private void RefreshHint()
    {
        if (_steamId == 0) _hint.text = "Start the game through Steam to save puzzle progress.";
        else if (ReverseCollected) _hint.text = CompletionHint;
        else if (PageSolved) _hint.text = ReverseHint;
        else if (!HasCompleted(TimedCourse)) _hint.text = FirstHint;
        else
        {
            int clicks = PageClicksFor(_steamId);
            _hint.text = clicks == 0 ? "where you look to expand the game hold the page button"
                : "where you look to expand the game click the page " + clicks + " times and hold the last one";
        }
    }

    internal static int PageClicksFor(ulong steamId)
    {
        int lowByte = (int)(steamId & 0xFF);
        return (3 * lowByte + 1) / 2;
    }

    public bool TryGetPageClicks(out int clicks)
    {
        clicks = PageClicksFor(_steamId);
        return _steamId != 0;
    }

    private static bool TryGetSteamId(out ulong steamId)
    {
        steamId = 0;
        if (!SteamManager.Initialized) return false;
        var account = SteamUser.GetSteamID();
        if (!account.IsValid() || account.m_SteamID == 0) return false;
        steamId = account.m_SteamID;
        return true;
    }

    private bool BindSteamAccount()
    {
        if (!TryGetSteamId(out _steamId)) return false;
        _proofs = ForAccount(_steamId);
        try { _session.Library.WritePuzzleProgress(_session.Entry, _proofs.Values); }
        catch (Exception e) { Debug.LogWarning("[RechargeMaps] couldn't validate puzzle progress: " + e.Message); }
        if (ReverseCollected) RewardUnlocked = true;
        return true;
    }

    private void Update()
    {
        if (!IsActive || _steamId != 0 || !BindSteamAccount()) return;
        RefreshHint();
        if (ReverseUnlocked) InstallReverseCourse();
    }

    public static void CheckpointEntered(checkpointScript checkpoint, Collider2D other)
    {
        var puzzle = _active;
        if (puzzle == null || !puzzle.IsActive || puzzle.HasCompleted(TimedCourse)
            || !puzzle._checkpoints.Contains(checkpoint) || other == null) return;

        var player = other.gameObject;
        if (Reflect.TryGetField<bool>(puzzle._course, "tracking") && puzzle.IsLocalRunner(player))
            puzzle._hits.Add(checkpoint);
    }

    public static void CourseStopped(courseScript course, GameObject player, bool finished, float time)
    {
        var puzzle = _active;
        if (puzzle == null || !puzzle.IsActive || puzzle._course != course) return;

        // Clear the run before testing its result. A repeated checkpoint or a
        // cancelled run can't supply credit to the next attempt.
        bool hitAll = puzzle._hits.Count == puzzle._checkpoints.Length;
        puzzle._hits.Clear();
        if (!finished || !hitAll || !(time < TimeLimit) || puzzle.HasCompleted(TimedCourse) || !puzzle.IsLocalRunner(player)) return;

        puzzle.Complete(TimedCourse);
    }

    public void CompletePage()
    {
        if (ActivePage == this && Complete(ModsPage)) InstallReverseCourse();
    }

    internal bool CollectReversePiece() => ReverseUnlocked && !ReverseCollected && Complete(ReverseCourse);

    private void InstallReverseCourse()
    {
        try { PuzzleReverseCourse.Install(this); }
        catch (Exception e) { Debug.LogWarning("[RechargeMaps] puzzle reverse course: " + e.Message); }
    }

    private bool Complete(int id)
    {
        if (_proofs == null || !_proofs.TryGetValue(id, out var proof)) return false;
        try { _session.Library.WritePuzzleProgress(_session.Entry, _proofs.Values, proof); }
        catch (Exception e)
        {
            Debug.LogWarning("[RechargeMaps] couldn't save puzzle progress: " + e.Message);
            return false;
        }
        if (id == TimedCourse) StartCoroutine(SaveCompletion());
        if (id == ReverseCourse) RewardUnlocked = true;
        RefreshHint();
        return true;
    }

    private bool IsLocalRunner(GameObject player) =>
        player != null && player.CompareTag("Player") && MapUpgrades.GamePlayer()?.gameObject == player
        && Reflect.TryGetField<GameObject>(_course, "player") == player;

    private IEnumerator SaveCompletion()
    {
        // Let the native course finish handler update the player's progress first.
        yield return null;
        if (!IsActive) yield break;
        var saver = Reflect.TryGetField<Saveloader>(_course, "saveloader");
        if (saver != null) saver.manualSave();
    }
}
