using System;
using System.Collections.Generic;
using Recharge.ModApi;
using TMPro;
using UnityEngine;
using UnityEngine.UI;

namespace Recharge.Module.Skins
{
    /// <summary>
    /// The in-game Skinmod picker. Mirrors Recharge.Module.Net's HostPanelController:
    /// a MonoBehaviour owned by SkinsModule that registers one row in Juke's Mods
    /// menu and builds a panel from Recharge.ModApi.PanelWidgets. The skins
    /// themselves come from SkinController's own data folder (via SkinFiles);
    /// nothing is duplicated here except the presentation.
    /// </summary>
    internal sealed class SkinPanelController : MonoBehaviour
    {
        // Not "CustomSkins": the ModApi hides that row name because the built-in
        // module replaced the old hub mod, which used to register it.
        private const string RowName = "SkinmodPanel";
        private const string VanillaLabel = "Default (vanilla)";

        private const int PageSize = 7;
        private const float RowSpacing = 36f;
        private const float RowWidth = 410f;
        private const float RowHeight = 30f;
        private const float ListCenterY = -5f;
        private const float FirstRowY = ListCenterY + (PageSize - 1) * RowSpacing / 2f;
        private const float PagerY = -165f;
        private const float SelectionInset = 28f;

        private IRechargeHost _host;
        private SkinController _controller;
        private GameObject _panel;
        private TMP_FontAsset _font;
        private bool _built;
        private bool _wasOpen;
        private int _page;
        private string _lastKey;

        private readonly List<GameObject> _rows = new List<GameObject>();
        private readonly List<TMP_Text> _rowLabels = new List<TMP_Text>();
        private TMP_Text _pageLabel;
        private Button _prevButton;
        private Button _nextButton;
        private RectTransform _selectionCheck;

        public void Init(IRechargeHost host, SkinController controller)
        {
            _host = host;
            _controller = controller;
        }

        /// <summary>Called on every scene load, just like the DOTnet module's row.</summary>
        public void InstallMenuRow(pauseMenuScript menu)
        {
            if (menu == null) return;
            try
            {
                var panel = PauseMenuHelper.AddPanelRow(menu, RowName, "Skinmod");
                if (panel == null) return;
                _panel = panel;

                // The pause menu - and the rows parented to it - is rebuilt on
                // scene loads, so the panel AddPanelRow hands back is often a
                // fresh, empty clone. Rebuild our content whenever this panel is
                // missing it: a one-time _built flag left every later scene's
                // panel empty, so no skins showed after the first scene. Mirrors
                // Net's HostPanelController, which checks the live hierarchy each
                // scene rather than a latched bool.
                if (panel.transform.Find("SkinRow0") == null)
                {
                    _font = FindFont(panel);
                    _built = Build(panel);
                }
                Refresh();
            }
            catch (Exception e)
            {
                _host?.LogWarning("[CustomSkins] couldn't install the in-game skin picker: " + e.Message);
            }
        }

        private void Update()
        {
            if (_panel == null || !_panel.activeInHierarchy)
            {
                _wasOpen = false;
                return;
            }

            if (!_wasOpen)
            {
                _wasOpen = true;
                // Skins downloaded or dropped in while the game was open.
                try { _controller?.Rescan(); } catch (Exception e) { _host?.LogWarning("[CustomSkins] rescan failed: " + e.Message); }
                Refresh();
                return;
            }

            string key = (_controller == null ? "?" : _controller.CurrentIndex.ToString()) + "/" + _page;
            if (key != _lastKey) Refresh();
        }

        private bool Build(GameObject panel)
        {
            // A rebuild runs against a fresh panel; drop the old scene's
            // (now-destroyed) row references so they are not appended to.
            _rows.Clear();
            _rowLabels.Clear();
            var root = panel.transform;
            // Center the heading between the upper frame and the divider.
            PauseMenuHelper.NormalizePanelLayout(panel, 193f, -210f);
            var panelRt = panel.GetComponent<RectTransform>();
            if (panelRt != null) panelRt.sizeDelta = new Vector2(480f, 500f);

            var title = root.Find("Settings")?.GetComponent<TMP_Text>();
            if (title != null)
            {
                title.rectTransform.sizeDelta = new Vector2(420f, 50f);
                title.enableAutoSizing = false;
                title.fontSize = 40f;
            }

            PanelWidgets.CreateDivider(root, new Vector2(0, 150), 440);

            var boxSprite = PanelWidgets.FindPanelSprite(root, out var boxType);
            PanelWidgets.CreateBox(root, new Vector2(0, ListCenterY), new Vector2(440, 270), boxSprite, boxType, 2.2f);

            for (int i = 0; i < PageSize; i++)
            {
                int slot = i;
                var go = AddButton(root, "SkinRow" + i, new Vector2(0, FirstRowY - i * RowSpacing),
                    new Vector2(RowWidth, RowHeight), "", 18f, Color.white, TextAlignmentOptions.Center,
                    () => OnSkinRowClicked(slot));
                _rows.Add(go);
                var label = LabelOf(go);
                if (label != null)
                {
                    // Keep the names centered and leave room for the check.
                    label.rectTransform.offsetMin = new Vector2(SelectionInset, 0);
                    label.rectTransform.offsetMax = new Vector2(-SelectionInset, 0);
                }
                _rowLabels.Add(label);
            }

            // Draw the check independently of the game's bitmap font.
            _selectionCheck = PanelWidgets.CreateContainer(root, "SkinSelectionCheck", Vector2.zero);
            AddCheckStroke(_selectionCheck, new Vector2(-7, 0), new Vector2(-2, -5));
            AddCheckStroke(_selectionCheck, new Vector2(-2, -5), new Vector2(8, 5));
            _selectionCheck.gameObject.SetActive(false);

            var back = panel.GetComponent<PanelEscapeCloser>()?.CloseButton;
            var orange = back != null ? back.colors.normalColor : Color.white;
            if (orange.r <= orange.g) orange = new Color(1f, 0.53f, 0.08f, 1f);
            _prevButton = AddButton(root, "SkinsPrev", new Vector2(-100, PagerY), new Vector2(100, 34),
                "< Prev", 17f, orange, TextAlignmentOptions.Right, () => ChangePage(-1)).GetComponent<Button>();
            _nextButton = AddButton(root, "SkinsNext", new Vector2(100, PagerY), new Vector2(100, 34),
                "Next >", 17f, orange, TextAlignmentOptions.Left, () => ChangePage(1)).GetComponent<Button>();
            // Use the dimmer shade for both pager buttons at rest, including at the ends of the list.
            foreach (var button in new[] { _prevButton, _nextButton })
            {
                var colors = button.colors;
                colors.normalColor = colors.disabledColor;
                button.colors = colors;
            }
            _pageLabel = AddLabel(root, "SkinsPage", new Vector2(0, PagerY), new Vector2(80, 28), "1/1",
                16f, new Color(1f, 1f, 1f, 0.75f), TextAlignmentOptions.Center);

            PanelWidgets.CreateDivider(root, new Vector2(0, -190), 440);
            return true;
        }

        private static void AddCheckStroke(Transform parent, Vector2 start, Vector2 end)
        {
            const float width = 3f;
            Vector2 delta = end - start;
            var stroke = PanelWidgets.CreateImage(parent, (start + end) * 0.5f, new Vector2(delta.magnitude + width, width));
            stroke.color = Color.green;
            stroke.raycastTarget = false;
            stroke.rectTransform.localRotation = Quaternion.Euler(0, 0, Mathf.Atan2(delta.y, delta.x) * Mathf.Rad2Deg);
        }

        private void Refresh()
        {
            if (!_built || _controller == null) return;
            var names = _controller.SkinDisplayNames;
            int count = names == null ? 0 : names.Count;
            int totalPages = Mathf.Max(1, Mathf.CeilToInt(count / (float)PageSize));
            _page = Mathf.Clamp(_page, 0, totalPages - 1);

            if (_pageLabel != null)
            {
                _pageLabel.text = (totalPages > 1 ? (_page + 1) + "/" + totalPages : "1/1");
                PanelWidgets.FitLabel(_pageLabel);
            }
            if (_prevButton != null) _prevButton.interactable = _page > 0;
            if (_nextButton != null) _nextButton.interactable = _page < totalPages - 1;

            int current = _controller.CurrentIndex + 1; // display index; 0 = vanilla
            bool currentOnPage = current >= _page * PageSize && current < (_page + 1) * PageSize && current < count;
            if (_selectionCheck != null)
            {
                _selectionCheck.gameObject.SetActive(currentOnPage);
                if (currentOnPage)
                    _selectionCheck.anchoredPosition = new Vector2((SelectionInset - RowWidth) / 2f,
                        FirstRowY - (current - _page * PageSize) * RowSpacing);
            }

            for (int i = 0; i < _rows.Count; i++)
            {
                var row = _rows[i];
                int displayIndex = _page * PageSize + i;
                bool available = names != null && displayIndex < count;
                if (row == null) continue;
                row.SetActive(available);
                if (!available) continue;

                string name = displayIndex == 0 ? VanillaLabel : names[displayIndex];
                var label = _rowLabels[i];
                if (label == null) continue;
                label.richText = false; // skin names are user-chosen: "<" must show as-is
                label.text = name ?? "";
                label.color = Color.white;
                PanelWidgets.FitLabel(label);
            }

            _lastKey = _controller.CurrentIndex + "/" + _page;
        }

        private void OnSkinRowClicked(int slot)
        {
            if (_controller == null) return;
            int displayIndex = _page * PageSize + slot;
            var names = _controller.SkinDisplayNames;
            if (names == null || displayIndex < 0 || displayIndex >= names.Count) return;
            try
            {
                _controller.SelectDisplayIndex(displayIndex);
                // Vanilla goes through the controller's CloneSkinApplier.RestoreVanilla()
                // branch; every other row is applied now with CloneSkinApplier.Apply.
                _controller.ApplySelectedNow();
                Refresh();
            }
            catch (Exception e)
            {
                _host?.LogWarning("[CustomSkins] couldn't switch skins: " + e.Message);
            }
        }

        private void ChangePage(int delta)
        {
            _page += delta;
            Refresh();
        }

        private TMP_Text AddLabel(Transform parent, string name, Vector2 pos, Vector2 size, string text,
            float fontSize, Color color, TextAlignmentOptions align)
        {
            var tmp = PanelWidgets.CreateLabel(parent, _font, pos, size, text, fontSize, color, align);
            tmp.name = name;
            tmp.richText = false;
            tmp.fontSizeMin = PanelWidgets.MinFitFontSize;
            tmp.fontSizeMax = fontSize;
            PanelWidgets.FitLabel(tmp);
            return tmp;
        }

        private GameObject AddButton(Transform parent, string name, Vector2 pos, Vector2 size, string label,
            float fontSize, Color textColor, TextAlignmentOptions align, Action onClick)
        {
            var go = PanelWidgets.CreateButton(parent, _font, name, pos, size, label, fontSize, textColor, align);
            var tmp = LabelOf(go);
            if (tmp != null)
            {
                tmp.richText = false;
                tmp.fontSizeMin = PanelWidgets.MinFitFontSize;
                tmp.fontSizeMax = fontSize;
                PanelWidgets.FitLabel(tmp);
            }
            var button = go.GetComponent<Button>();
            if (button != null && onClick != null) button.onClick.AddListener(() => onClick());
            return go;
        }

        private static TMP_Text LabelOf(GameObject go) =>
            go != null && go.transform.Find("Text (TMP)") != null
                ? go.transform.Find("Text (TMP)").GetComponent<TMP_Text>()
                : null;

        private static TMP_FontAsset FindFont(GameObject panel)
        {
            try
            {
                var title = panel.transform.Find("Settings") ?? (panel.transform.childCount > 0 ? panel.transform.GetChild(0) : null);
                var tmp = title != null ? title.GetComponentInChildren<TMP_Text>(true) : null;
                return tmp != null && tmp.font != null ? tmp.font : TMP_Settings.defaultFontAsset;
            }
            catch (Exception)
            {
                return null; // TMP falls back to its own default asset
            }
        }
    }
}
