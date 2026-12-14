using System;
using System.Collections.Generic;
using System.Linq;
using Recharge.ModApi;
using UnityEngine;
using UnityEngine.Tilemaps;

namespace Recharge.Module.Maps;

internal sealed class PuzzleReverseCourse : MonoBehaviour
{
    // The opening from the Amp export, excluding the re-tiled edges. Use
    // level coordinates so Tilemap.WorldToCell applies the native grid offset.
    private const int TileSize = 32;
    private static readonly Vector2 WallFirst = new Vector2(11952f, 8761f);
    private static readonly Vector2 WallLast = new Vector2(12144f, 8825f);
    private static readonly Vector2 PiecePosition = new Vector2(9920f, 9300f);
    private const float PieceSize = 160f;

    private readonly List<(Vector3Int Cell, TileBase Tile, Tile.ColliderType Type)> _wall =
        new List<(Vector3Int Cell, TileBase Tile, Tile.ColliderType Type)>();
    private readonly List<Collider2D> _disabledCheckpoints = new List<Collider2D>();
    private PuzzleProgress _puzzle;
    private courseScript _course;
    private Transform _respawn;
    private BoxCollider2D _goal;
    private Tilemap _ground;
    private TilemapCollider2D _groundCollider;
    private Collider2D[] _checkpointTriggers;
    private SpriteRenderer _piece;
    private BoxCollider2D _pickup;
    private Movement _player;
    private Rect? _goalRange;
    private Vector2? _previous;
    private bool _running;

    public static void Install(PuzzleProgress puzzle)
    {
        var roots = puzzle.gameObject.scene.GetRootGameObjects();
        var courses = roots.FirstOrDefault(root => root.name == "Courses")?.transform;
        var course = courses?.Find("course 3")?.GetComponent<courseScript>();
        var start = course?.transform.Find("DisableBits/Start")?.GetComponent<startGate>();
        var goal = course?.transform.Find("DisableBits/RealEnd")?.GetComponent<BoxCollider2D>();
        var respawn = start != null ? Reflect.TryGetField<GameObject>(start, "resetPoint") : null;
        var ground = roots.FirstOrDefault(root => root.name == "Grid")?.transform.Find("new awesome nikki ground")?.GetComponent<Tilemap>();
        var groundCollider = ground != null ? ground.GetComponent<TilemapCollider2D>() : null;
        if (course == null || goal == null || respawn == null || groundCollider == null)
            throw new InvalidOperationException("Course 3's gates, start checkpoint or ground couldn't be found");

        var go = new GameObject("Puzzle 3", typeof(SpriteRenderer), typeof(BoxCollider2D));
        go.SetActive(false);
        try
        {
            go.layer = goal.gameObject.layer;
            go.transform.SetParent(courses, false);
            go.transform.position = MapWorld.Live(PiecePosition);
            var run = go.AddComponent<PuzzleReverseCourse>();
            run._puzzle = puzzle;
            run._course = course;
            run._goal = goal;
            run._respawn = respawn.transform;
            run._ground = ground;
            run._groundCollider = groundCollider;
            // Unity delivers trigger messages to disabled behaviours. Turn off
            // the checkpoint's trigger itself and keep its other objects intact.
            run._checkpointTriggers = course.GetComponentsInChildren<checkpointScript>(true)
                .SelectMany(checkpoint => checkpoint.GetComponents<Collider2D>()).Where(collider => collider.isTrigger).ToArray();
            run.BuildPiece();
            go.SetActive(true);
        }
        catch
        {
            Destroy(go);
            throw;
        }
    }

    private void BuildPiece()
    {
        _pickup = GetComponent<BoxCollider2D>();
        _pickup.isTrigger = true;
        _pickup.enabled = false;
        _piece = GetComponent<SpriteRenderer>();
        _piece.enabled = false;
        if (_puzzle.ReverseCollected) return;

        _piece.sprite = PuzzleArt.CreatePiece();
        // Some scenery draws over the ground. Keep the collectible in front of the whole level.
        _piece.sortingLayerID = SortingLayer.layers.OrderByDescending(layer => layer.value).First().id;
        _piece.sortingOrder = short.MaxValue;
        var size = _piece.sprite.bounds.size;
        float scale = PieceSize / Mathf.Max(size.x, size.y);
        transform.localScale = new Vector3(scale, scale, 1f);
        _pickup.size = new Vector2(size.x, size.y) * 0.8f;
    }

    private void FixedUpdate()
    {
        if (_running || _puzzle == null || !_puzzle.ReverseUnlocked) return;
        if (_player == null || !_player.isActiveAndEnabled)
        {
            _player = MapUpgrades.GamePlayer();
            _previous = null;
            if (_player == null || _player.gameObject.scene != gameObject.scene)
            {
                _player = null;
                return;
            }
        }

        var previous = _previous;
        var current = MapWorld.LevelOf(_player.transform.position);
        _previous = current;
        if (!previous.HasValue || _goal == null || !_goal.isActiveAndEnabled) return;

        // The gate is fixed in level space, even when FloatingOrigin moves it.
        if (!_goalRange.HasValue)
        {
            var bounds = _goal.bounds;
            var min = MapWorld.LevelOf(bounds.min);
            var max = MapWorld.LevelOf(bounds.max);
            if (max.x <= min.x) return;
            _goalRange = Rect.MinMaxRect(min.x, min.y, max.x, max.y);
        }
        if (!EntersFromBelow(previous.Value, current, _goalRange.Value)
            || Reflect.TryGetField<bool>(_player, "isDead") || Reflect.TryGetField<bool>(_course, "tracking")) return;
        try { BeginRun(); }
        catch (Exception e)
        {
            EndRun();
            Debug.LogWarning("[RechargeMaps] puzzle reverse run: " + e.Message);
        }
    }

    internal static bool EntersFromBelow(Vector2 before, Vector2 after, Rect goal)
    {
        float line = goal.center.y;
        if (before.y > line || after.y <= line) return false;
        // A teleporter or a respawn can move straight across the line in a
        // frame. Require a local crossing through the goal's actual opening.
        if ((after - before).sqrMagnitude > goal.width * goal.width) return false;
        float x = Mathf.Lerp(before.x, after.x, (line - before.y) / (after.y - before.y));
        return x >= goal.xMin && x <= goal.xMax;
    }

    private void BeginRun()
    {
        for (float y = WallFirst.y; y <= WallLast.y; y += TileSize)
        for (float x = WallFirst.x; x <= WallLast.x; x += TileSize)
        {
            var cell = _ground.WorldToCell(MapWorld.Live(new Vector2(x, y)));
            var tile = _ground.GetTile(cell);
            var type = _ground.GetColliderType(cell);
            if (tile == null || type == Tile.ColliderType.None) continue;
            _wall.Add((cell, tile, type));
            _ground.SetColliderType(cell, Tile.ColliderType.None);
        }
        if (_wall.Count > 0) RefreshWallCollider();

        foreach (var checkpoint in _checkpointTriggers)
        {
            if (checkpoint == null || !checkpoint.enabled) continue;
            _disabledCheckpoints.Add(checkpoint);
            checkpoint.enabled = false;
        }
        SetRespawn();
        _running = true;
        SetPieceVisible(!_puzzle.ReverseCollected);
    }

    private void Update()
    {
        if (_puzzle == null || !_puzzle.ReverseUnlocked)
        {
            enabled = false; // OnDisable restores the run even if the scene is still loaded.
            return;
        }
        if (!_running) return;
        if (_player != null)
        {
            if (Reflect.TryGetField<bool>(_player, "isDead")) SetRespawn();
            else if (!Reflect.TryGetField<bool>(_course, "tracking")) return;
        }
        // Native death sets isDead before its delayed respawn. The normal
        // gate starts native tracking and takes back control of the checkpoint.
        EndRun();
    }

    private void SetRespawn()
    {
        _player.respawnPoint = MapWorld.LevelOf(_respawn.position);
        _player.courseResetPoint = Vector2.zero;
    }

    private void OnTriggerEnter2D(Collider2D other)
    {
        if (!_running || _puzzle == null || !_puzzle.ReverseUnlocked || _puzzle.ReverseCollected
            || _player == null || other.gameObject != _player.gameObject
            || Reflect.TryGetField<bool>(_player, "isDead") || Reflect.TryGetField<bool>(_course, "tracking")) return;
        if (_puzzle.CollectReversePiece()) SetPieceVisible(false);
    }

    private void SetPieceVisible(bool visible)
    {
        if (_piece != null) _piece.enabled = visible;
        if (_pickup != null) _pickup.enabled = visible;
    }

    private void EndRun()
    {
        _running = false;
        _previous = null;
        SetPieceVisible(false);
        foreach (var checkpoint in _disabledCheckpoints)
            if (checkpoint != null) checkpoint.enabled = true;
        _disabledCheckpoints.Clear();
        if (_wall.Count > 0 && _ground != null)
        {
            foreach (var cell in _wall)
                if (_ground.GetTile(cell.Cell) == cell.Tile && _ground.GetColliderType(cell.Cell) == Tile.ColliderType.None)
                    _ground.SetColliderType(cell.Cell, cell.Type);
            RefreshWallCollider();
        }
        _wall.Clear();
    }

    private void RefreshWallCollider()
    {
        if (_groundCollider != null && _groundCollider.hasTilemapChanges) _groundCollider.ProcessTilemapChanges();
    }

    private void OnDisable() => EndRun();

    private void OnDestroy()
    {
        if (_piece != null) PuzzleArt.DestroySprite(_piece.sprite);
    }
}
