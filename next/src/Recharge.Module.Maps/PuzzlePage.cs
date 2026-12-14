using System;
using System.Collections;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.UI;

namespace Recharge.Module.Maps;

internal sealed class PuzzlePage : MonoBehaviour, IPointerDownHandler, IPointerUpHandler, IPointerExitHandler
{
    private const double HoldSeconds = 10d;
    private Func<bool> _isModsPageOpen;
    private PuzzleProgress _puzzle;
    private int _clicks;
    private int? _pointerId;
    private double _pressedAt;
    private Coroutine _hold;

    public static void Install(Button page, Func<bool> isModsPageOpen)
    {
        try { page.gameObject.AddComponent<PuzzlePage>()._isModsPageOpen = isModsPageOpen; }
        catch (Exception e) { Debug.LogWarning("[RechargeMaps] puzzle page: " + e.Message); }
    }

    public void OnPointerDown(PointerEventData data)
    {
        if (data.button != PointerEventData.InputButton.Left || _pointerId.HasValue || !_isModsPageOpen()) return;
        var puzzle = PuzzleProgress.ActivePage;
        if (puzzle == null || puzzle.gameObject.scene != gameObject.scene || !puzzle.TryGetPageClicks(out int target)) return;
        if (_puzzle != puzzle)
        {
            _puzzle = puzzle;
            _clicks = 0;
        }

        _pointerId = data.pointerId;
        // Count completed taps first. A zero-byte seed needs only the hold.
        if (_clicks + 1 < target) return;
        _pressedAt = Time.unscaledTimeAsDouble;
        _hold = StartCoroutine(Hold());
    }

    public void OnPointerUp(PointerEventData data)
    {
        if (data.button != PointerEventData.InputButton.Left || _pointerId != data.pointerId) return;
        if (CanPress() && data.pointerCurrentRaycast.gameObject == gameObject)
        {
            if (_hold == null) _clicks++;
            else if (Time.unscaledTimeAsDouble - _pressedAt >= HoldSeconds) _puzzle.CompletePage();
        }
        CancelPress();
    }

    public void OnPointerExit(PointerEventData data)
    {
        if (_pointerId == data.pointerId) CancelPress();
    }

    private IEnumerator Hold()
    {
        // Pause stops game time. Measure an uninterrupted hold in real time.
        while (CanPress() && Time.unscaledTimeAsDouble - _pressedAt < HoldSeconds)
            yield return null;

        _hold = null;
        _pointerId = null;
        if (CanPress()) _puzzle.CompletePage();
    }

    private bool CanPress() => _puzzle != null && _puzzle == PuzzleProgress.ActivePage && _isModsPageOpen();

    private void CancelPress()
    {
        _pointerId = null;
        if (_hold == null) return;
        StopCoroutine(_hold);
        _hold = null;
    }

    private void OnDisable() => CancelPress();

    private void OnApplicationFocus(bool focused)
    {
        if (!focused) CancelPress();
    }
}
