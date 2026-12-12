using System;
using Recharge.ModApi;
using Recharge.Module.Maps;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.UI;

/// <summary>Title-screen test for the puzzle button underneath the Discord frame.</summary>
internal sealed class DiscordPuzzleButton : MonoBehaviour, ICanvasRaycastFilter, IBeginDragHandler, IDragHandler, IEndDragHandler
{
    private readonly Vector3[] _corners = new Vector3[4];
    private pauseMenuScript _menu;
    private GameObject _main;
    private RectTransform _canvas, _frame, _discord, _testRect;
    private Button _test;
    private Sprite _piece;
    private int? _dragPointer;
    private Vector2 _lastPointer;

    public static void Install(pauseMenuScript menu)
    {
        if (menu == null) return;
        GameObject test = null, drag = null;
        Sprite piece = null;
        try
        {
            var main = PauseMenuHelper.MainBit(menu);
            var start = main != null ? main.transform.Find("StartGame") : null;
            var frame = menu.transform.Find("Self promo/DiscordBG") as RectTransform;
            if (start == null || frame == null || frame.Find("PuzzleFrameDrag") != null) return;

            var discord = frame.Find("DiscordButton") as RectTransform;
            var frameImage = frame.GetComponent<Image>();
            var canvas = frame.GetComponentInParent<Canvas>(true)?.rootCanvas;
            if (discord == null || frameImage == null || canvas == null || !(canvas.transform is RectTransform canvasRect)) return;

            piece = PuzzleArt.CreatePiece();
            var button = PuzzleMenuButton.Create(frame.parent, frameImage, piece, "PuzzleTest", "PuzzlePiece");
            test = button.gameObject;
            var testRect = (RectTransform)test.transform;
            testRect.anchorMin = frame.anchorMin;
            testRect.anchorMax = frame.anchorMax;
            testRect.pivot = frame.pivot;
            testRect.sizeDelta = frame.sizeDelta;
            testRect.anchoredPosition3D = frame.anchoredPosition3D;
            testRect.localScale = frame.localScale;
            testRect.localRotation = frame.localRotation;
            testRect.SetSiblingIndex(frame.GetSiblingIndex());

            drag = new GameObject("PuzzleFrameDrag", typeof(RectTransform), typeof(Image));
            drag.layer = frame.gameObject.layer;
            var grip = (RectTransform)drag.transform;
            grip.SetParent(frame, false);
            grip.anchorMin = Vector2.zero;
            grip.anchorMax = Vector2.one;
            grip.offsetMin = grip.offsetMax = Vector2.zero;
            var hit = drag.GetComponent<Image>();
            hit.color = Color.clear;
            hit.canvasRenderer.cullTransparentMesh = false;

            var runtime = drag.AddComponent<DiscordPuzzleButton>();
            runtime._menu = menu;
            runtime._main = main;
            runtime._canvas = canvasRect;
            runtime._frame = frame;
            runtime._discord = discord;
            runtime._testRect = testRect;
            runtime._test = button;
            runtime._test.navigation = new Navigation { mode = Navigation.Mode.None };
            runtime._test.onClick.AddListener(runtime.TestPressed);
            runtime._piece = piece;
        }
        catch (Exception e)
        {
            if (drag != null) Destroy(drag);
            if (test != null) Destroy(test);
            PuzzleArt.DestroySprite(piece);
            Debug.LogWarning("[Recharge] Could not add the title puzzle test: " + e.Message);
        }
    }

    // The invisible grip covers the frame, but lets the real icon receive its normal click.
    public bool IsRaycastLocationValid(Vector2 pointer, Camera camera) =>
        _main != null && _main.activeInHierarchy && _discord != null
        && !RectTransformUtility.RectangleContainsScreenPoint(_discord, pointer, camera);

    public void OnBeginDrag(PointerEventData e)
    {
        if (_dragPointer.HasValue || e.button != PointerEventData.InputButton.Left) return;
        if (!RectTransformUtility.ScreenPointToLocalPointInRectangle(_canvas, e.pressPosition, e.pressEventCamera, out _lastPointer)) return;
        _dragPointer = e.pointerId;
    }

    public void OnDrag(PointerEventData e)
    {
        if (_dragPointer != e.pointerId || !_main.activeInHierarchy) return;
        if (!RectTransformUtility.ScreenPointToLocalPointInRectangle(_canvas, e.position, e.pressEventCamera, out var pointer)) return;

        var delta = pointer - _lastPointer;
        _lastPointer = pointer;
        var bounds = CanvasBounds(_frame);
        var viewport = _canvas.rect;
        delta.x = Mathf.Clamp(delta.x, viewport.xMin - bounds.xMin, viewport.xMax - bounds.xMax);
        delta.y = Mathf.Clamp(delta.y, viewport.yMin - bounds.yMin, viewport.yMax - bounds.yMax);
        _frame.position += _canvas.TransformVector(delta);
        Refresh();
    }

    public void OnEndDrag(PointerEventData e)
    {
        if (_dragPointer == e.pointerId) _dragPointer = null;
    }

    private void LateUpdate() => Refresh();

    private void OnDisable()
    {
        _dragPointer = null;
        if (_test != null) _test.gameObject.SetActive(false);
    }

    private void OnDestroy()
    {
        if (_test != null) Destroy(_test.gameObject);
        PuzzleArt.DestroySprite(_piece);
    }

    private void Refresh()
    {
        if (_test == null) return;
        bool uncovered = IsUncovered();
        if (_test.gameObject.activeSelf != uncovered) _test.gameObject.SetActive(uncovered);
    }

    private bool IsUncovered() => _main != null && _main.activeInHierarchy
        && !CanvasBounds(_frame).Overlaps(CanvasBounds(_testRect));

    private Rect CanvasBounds(RectTransform rect)
    {
        rect.GetWorldCorners(_corners);
        var min = _canvas.InverseTransformPoint(_corners[0]);
        var max = _canvas.InverseTransformPoint(_corners[2]);
        return Rect.MinMaxRect(min.x, min.y, max.x, max.y);
    }

    private void TestPressed()
    {
        if (!IsUncovered() || !RechargeMapsModule.PlayPuzzleSave(_menu)) return;
        var audio = Audio.Instance;
        if (audio != null) audio.PlayAudio(Audio.AUDIO_ID.MetalLand, 0.6f);
    }
}
