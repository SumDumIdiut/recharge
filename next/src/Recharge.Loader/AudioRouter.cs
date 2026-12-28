using Recharge.ModApi;
using UnityEngine;
using UnityEngine.SceneManagement;

// Safety net for sounds nothing routed: any AudioSource with no mixer group ignores the in-game SFX and Music sliders.
// After each scene load, and then about once a second, every such source is put on the music group (if it looks like
// music) or the SFX group.
internal class AudioRouter : MonoBehaviour
{
    private const float ScanInterval = 1f;
    private float _next;

    public static AudioRouter Create()
    {
        var go = new GameObject("RechargeAudioRouter");
        DontDestroyOnLoad(go);
        return go.AddComponent<AudioRouter>();
    }

    private void OnEnable() => SceneManager.sceneLoaded += OnSceneLoaded;
    private void OnDisable() => SceneManager.sceneLoaded -= OnSceneLoaded;

    private void OnSceneLoaded(Scene scene, LoadSceneMode mode) => Scan();

    private void Update()
    {
        if (Time.unscaledTime < _next) return;
        _next = Time.unscaledTime + ScanInterval;
        Scan();
    }

    private static void Scan()
    {
        var sources = FindObjectsByType<AudioSource>(FindObjectsSortMode.None);
        for (var i = 0; i < sources.Length; i++)
        {
            var s = sources[i];
            if (s == null || s.outputAudioMixerGroup != null) continue;
            if (GameAudio.LooksLikeMusic(s)) GameAudio.RouteMusic(s);
            else GameAudio.RouteSfx(s);
        }
    }
}
