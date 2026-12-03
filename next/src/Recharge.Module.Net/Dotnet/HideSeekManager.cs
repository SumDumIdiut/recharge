using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using TMPro;
using UnityEngine;
using UnityEngine.UI;

/// <summary>
/// A lightweight multiplayer mode: one seeker starts, everyone else hides. After a hiding countdown the seeker(s)
/// chase the hiders; getting within tagging range of a hider turns that hider into a seeker. Hiders win if any
/// survive until the seek timer runs out; seekers win when every hider is caught.
///
/// The mode is purely cosmetic on top of a Normal round — it never touches saves, abilities or physics. Tagging is
/// peer-to-peer over the relay: the local seeker measures world distance to each hider from the latest snapshot and
/// broadcasts an "hs_tag" naming the caught id; every client applies it so the role sets stay in step without a host.
/// </summary>
internal sealed class HideSeekManager
{
	private enum Phase { Hiding, Seeking, Over }

	public bool Active { get; private set; }

	private Phase _phase;
	private float _timer;              // seconds left in the current phase
	private float _seekSeconds;
	private int _localId;
	private Movement _localMovement;
	private readonly HashSet<int> _seekers = new HashSet<int>();  // initial seeker + every caught hider
	private float _tagCooldown;
	private bool _hidersWon;

	// Tagging range in world units. Players are ~1 unit tall; 2 units is roughly "touching".
	private const float TagRadius = 2.0f;
	private const float TagCooldown = 0.75f;

	private GameObject _hudGo;
	private TextMeshProUGUI _hudText;

	/// <param name="localMovement">May be null at first; call <see cref="RefreshLocalMovement"/> once the player exists.</param>
	public void Begin(int localId, Movement localMovement, int seekerId, float hideSeconds, float seekSeconds)
	{
		Active = true;
		_localId = localId;
		_localMovement = localMovement;
		_seekers.Clear();
		_seekers.Add(seekerId);
		_seekSeconds = seekSeconds;
		_phase = Phase.Hiding;
		_timer = Mathf.Max(0f, hideSeconds);
		_tagCooldown = 0f;
		_hidersWon = false;
		EnsureHud();
		UpdateHud();
	}

	public void RefreshLocalMovement(Movement m) { _localMovement = m; }

	public bool LocalIsSeeker => _seekers.Contains(_localId);

	public void Tick(float dt, System.Action<JObject> send)
	{
		if (!Active) return;
		if (_tagCooldown > 0f) _tagCooldown -= dt;

		if (_phase == Phase.Hiding)
		{
			_timer -= dt;
			if (_timer <= 0f) { _phase = Phase.Seeking; _timer = _seekSeconds; }
		}
		else if (_phase == Phase.Seeking)
		{
			_timer -= dt;
			TryLocalTag(send);
			if (RemainingHiders() <= 0) { _hidersWon = false; _phase = Phase.Over; }
			else if (_timer <= 0f) { _hidersWon = true; _phase = Phase.Over; }
		}

		UpdateHud();
	}

	/// <summary>The local seeker tags any hider it is standing next to, then broadcasts the catch to everyone.</summary>
	private void TryLocalTag(System.Action<JObject> send)
	{
		if (!LocalIsSeeker || _localMovement == null || _tagCooldown > 0f || send == null) return;
		var mgr = MpNetworkManager.Instance;
		if (mgr == null) return;
		MpOrigin.ToWorld(_localMovement.transform.position, out double lx, out double ly);
		foreach (var p in mgr.LastSnapshotPlayers)
		{
			if (_seekers.Contains(p.id)) continue;   // already a seeker / already caught
			double ddx = p.x - lx, ddy = p.y - ly;
			if (ddx * ddx + ddy * ddy <= TagRadius * TagRadius)
			{
				_seekers.Add(p.id);
				_tagCooldown = TagCooldown;
				send(new JObject { ["k"] = "hs_tag", ["target"] = p.id });
				break;   // one tag per cooldown window
			}
		}
	}

	/// <summary>Applies an "hs_tag" from any peer: the named player becomes a seeker on this client too.</summary>
	public void OnMessage(JObject payload)
	{
		if (!Active) return;
		var kind = (string)payload["k"];
		if (kind != "hs_tag") return;
		int target = payload["target"]?.Value<int>() ?? -1;
		if (target < 0) return;
		_seekers.Add(target);
		if (_phase == Phase.Seeking && RemainingHiders() <= 0) { _hidersWon = false; _phase = Phase.Over; }
		UpdateHud();
	}

	/// <summary>Hiders still free: the snapshot lists other players; the local player is added when it isn't a seeker.</summary>
	private int RemainingHiders()
	{
		var mgr = MpNetworkManager.Instance;
		int count = 0;
		if (mgr != null)
			foreach (var p in mgr.LastSnapshotPlayers)
				if (!_seekers.Contains(p.id)) count++;
		if (!_seekers.Contains(_localId)) count++;
		return count;
	}

	public void End()
	{
		Active = false;
		if (_hudGo != null) Object.Destroy(_hudGo);
		_hudGo = null;
		_hudText = null;
	}

	private void EnsureHud()
	{
		if (_hudGo != null) return;
		var canvasGo = new GameObject("HideSeekHud", typeof(Canvas), typeof(CanvasScaler), typeof(GraphicRaycaster));
		Object.DontDestroyOnLoad(canvasGo);
		var canvas = canvasGo.GetComponent<Canvas>();
		canvas.renderMode = RenderMode.ScreenSpaceOverlay;
		canvas.sortingOrder = 410;   // just above the chat HUD (400)
		var scaler = canvasGo.GetComponent<CanvasScaler>();
		scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize;
		scaler.referenceResolution = new Vector2(1920, 1080);
		scaler.screenMatchMode = CanvasScaler.ScreenMatchMode.MatchWidthOrHeight;
		scaler.matchWidthOrHeight = 0.5f;

		var panelGo = new GameObject("Banner", typeof(RectTransform), typeof(Image));
		panelGo.transform.SetParent(canvasGo.transform, false);
		var rt = (RectTransform)panelGo.transform;
		rt.anchorMin = new Vector2(0.5f, 1f);
		rt.anchorMax = new Vector2(0.5f, 1f);
		rt.pivot = new Vector2(0.5f, 1f);
		rt.anchoredPosition = new Vector2(0, -24);
		rt.sizeDelta = new Vector2(620, 64);
		panelGo.GetComponent<Image>().color = new Color(0f, 0f, 0f, 0.5f);

		var textGo = new GameObject("Text", typeof(RectTransform));
		textGo.transform.SetParent(panelGo.transform, false);
		var trt = (RectTransform)textGo.transform;
		trt.anchorMin = Vector2.zero;
		trt.anchorMax = Vector2.one;
		trt.offsetMin = new Vector2(14, 6);
		trt.offsetMax = new Vector2(-14, -6);
		_hudText = textGo.AddComponent<TextMeshProUGUI>();
		_hudText.fontSize = 26;
		_hudText.color = Color.white;
		_hudText.alignment = TextAlignmentOptions.Center;
		_hudText.enableWordWrapping = false;

		_hudGo = canvasGo;
	}

	private void UpdateHud()
	{
		if (_hudText == null) return;
		int secs = Mathf.CeilToInt(Mathf.Max(0f, _timer));
		bool seeker = LocalIsSeeker;
		string role = seeker ? "<color=#ff6b6b>SEEKER</color>" : "<color=#6bd1ff>HIDER</color>";

		string line;
		switch (_phase)
		{
			case Phase.Hiding:
				line = seeker
					? role + " — get ready, seeking in " + secs + "s"
					: role + " — hide! " + secs + "s left";
				break;
			case Phase.Seeking:
				int left = RemainingHiders();
				line = role + " — " + secs + "s · hiders left: " + left;
				break;
			default:
				line = _hidersWon ? "<color=#6bd1ff>Hiders win!</color>" : "<color=#ff6b6b>Seekers win!</color>";
				break;
		}
		_hudText.text = line;
	}
}
