using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using Newtonsoft.Json.Linq;
using TMPro;
using UnityEngine;

namespace Recharge.Module.Maps;


// The new Amplifier's upgrade object. It copies the game's box art and trigger,
// but owns its purchases, prices and effects. The old clone/modify handlers
// still use MapUpgradeBox for maps authored before this object existed.
internal sealed class MapPlacedUpgradeBox : MonoBehaviour
{
    private const BindingFlags Any = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
    private const string Source = "Courses/course 3/localUpgrades/Double jump";
    private const double MaxPrice = 1e100;
    private static readonly Dictionary<string, localUpgrades.localUpgradeSet> LocalKinds = new Dictionary<string, localUpgrades.localUpgradeSet>
    {
        ["clones"] = localUpgrades.localUpgradeSet.cloneCount,
        ["baseReward"] = localUpgrades.localUpgradeSet.cashPerLoop,
        ["cloneMult"] = localUpgrades.localUpgradeSet.cloneMult,
        ["fastClone"] = localUpgrades.localUpgradeSet.fastCloneChance,
        ["bigClone"] = localUpgrades.localUpgradeSet.bigCloneChance,
        ["moreWatts"] = localUpgrades.localUpgradeSet.moreWatts,
        ["greenReward"] = localUpgrades.localUpgradeSet.GreenCloneRewardBase,
        ["redReward"] = localUpgrades.localUpgradeSet.baseRP,
        ["cloneDust"] = localUpgrades.localUpgradeSet.enableCloneDustGeneration,
    };
    private static readonly Dictionary<string, string> Labels = new Dictionary<string, string>
    {
        ["dash"] = "+1 Dash", ["doubleJump"] = "+1 Air jump", ["wallJump"] = "Wall jump",
        ["blockSwap"] = "Block swap dash", ["omniDash"] = "Omni dash (-1 air jump)",
        ["zipMovers"] = "Zip movers", ["refreshers"] = "Orbs", ["teleporters"] = "Teleporters",
        ["personalLight"] = "Personal light", ["clones"] = "+1 Clone", ["baseReward"] = "Base reward",
        ["cloneMult"] = "Clone reward multiplier", ["fastClone"] = "Fast clone chance", ["bigClone"] = "Big clone chance",
        ["moreWatts"] = "More watts", ["greenReward"] = "Green clone reward", ["redReward"] = "Red clone reward",
        ["cloneDust"] = "Clone dust generation",
        ["trade"] = "Ability trade",
    };
    private MapWorld _world;
    private string _id, _kind, _label, _pricing;
    private string _takeAbility, _giveAbility, _tradeSignal;
    private int _takeAmount, _giveAmount;
    private bool _takeAll;
    private globalStats.Currencies _currency;
    private double _price, _multiplier, _addition, _exponent, _nextPrice;
    private double[] _prices;
    private int _max, _bought;
    private float _nextBuy;
    private courseScript _course;
    private localUpgrades _local;
    private TMP_Text _name, _cost, _count, _effect;
    private SpriteRenderer _body, _button;
    private ParticleSystem _particles;
    private Sprite[] _sprites;
    private Animator _animation;
    private string _displayedCost;
    private bool _restoredLight;

    private bool IsLocal => LocalKinds.ContainsKey(_kind);
    private bool IsTrade => _kind == "trade";
    private bool Available => _bought < _max && (!IsLocal || _local != null);

    public static void Spawn(MapWorld w, JObject obj)
    {
        var source = w.FindSceneObject(Source, MapWorld.Live(new Vector2(7951f, 7222.5f)));
        if (source == null) throw new Exception("no upgrade box template");
        // Configure under the inactive staging holder, before any vanilla
        // script can run Start, set an achievement or touch the original course.
        var clone = UnityEngine.Object.Instantiate(source.gameObject, w.Staging, false);
        try
        {
            clone.name = "Upgrade box";
            var original = clone.GetComponent<upgradeBox>();
            if (original == null) throw new Exception("upgrade template has no box");
            var box = clone.AddComponent<MapPlacedUpgradeBox>();
            box.Setup(w, obj, original);
            UnityEngine.Object.DestroyImmediate(original);
            clone.SetActive(false);
            clone.transform.SetParent(w.Root, false);
            clone.transform.position = w.Point(obj);
            clone.transform.rotation = MapWorld.Rot(obj);
            var scale = (float)Number(obj, "scale", 1, 0.1, 10);
            var parent = w.Root.lossyScale;
            var size = source.lossyScale;
            clone.transform.localScale = new Vector3(size.x / parent.x * scale, size.y / parent.y * scale, size.z / parent.z);
            var course = obj["course"]?.Value<string>();
            if (!string.IsNullOrEmpty(course)) w.Links.Add((clone, course));
            MapGroups.Add(w, obj, clone);
            clone.SetActive(true);
            box.Refresh();
            if (box._animation != null && box._animation.isActiveAndEnabled) box._animation.ForceStateNormalizedTime(1f);
            w.UpgradeBoxes.Add(box);
        }
        catch { UnityEngine.Object.Destroy(clone); throw; }
    }

    private static T Art<T>(upgradeBox box, string field) where T : class => typeof(upgradeBox).GetField(field, Any)?.GetValue(box) as T;

    private static double Number(JObject obj, string key, double fallback, double min, double max)
    {
        var token = obj[key];
        if (token == null || (token.Type != JTokenType.Float && token.Type != JTokenType.Integer)) return fallback;
        var value = token.Value<double>();
        return double.IsNaN(value) || double.IsInfinity(value) ? fallback : Math.Max(min, Math.Min(max, value));
    }

    private void Setup(MapWorld world, JObject obj, upgradeBox art)
    {
        _world = world;
        _kind = obj["kind"]?.Value<string>() ?? "dash";
        if (!Labels.ContainsKey(_kind)) throw new Exception("unknown upgrade '" + _kind + "'");
        _id = "placed:" + (obj["id"]?.Value<string>() ?? (obj["x"] + "," + obj["y"]));
        _label = obj["label"]?.Value<string>();
        if (IsTrade)
        {
            _takeAbility = obj["takeAbility"]?.Value<string>() ?? "wallJump";
            _giveAbility = obj["giveAbility"]?.Value<string>() ?? "dash";
            _takeAll = obj["takeAll"]?.Value<bool>() ?? true;
            _takeAmount = (int)Number(obj, "takeAmount", 1, 1, 1000);
            _giveAmount = (int)Number(obj, "giveAmount", 1, 1, 1000);
            _tradeSignal = obj["tradeSignal"]?.Value<string>()?.Trim() ?? "";
        }
        if (string.IsNullOrWhiteSpace(_label)) _label = IsTrade ? "Trade for " + (MapTradeAbilities.Known(_giveAbility) ? MapTradeAbilities.Label(_giveAbility) : string.IsNullOrEmpty(_tradeSignal) ? "effect" : _tradeSignal) : Labels[_kind];
        _currency = Enum.TryParse<globalStats.Currencies>(obj["currency"]?.Value<string>(), out var currency) && Enum.IsDefined(typeof(globalStats.Currencies), currency) ? currency : globalStats.Currencies.Cash;
        _pricing = obj["pricing"]?.Value<string>() ?? "fixed";
        _price = Number(obj, "price", 10, 0, MaxPrice);
        _multiplier = Number(obj, "multiplier", 1.5, 0, MaxPrice);
        _addition = Number(obj, "addition", 0, 0, MaxPrice);
        _exponent = Number(obj, "exponent", 1, 0, 100);
        _prices = (obj["prices"] as JArray)?.Take(1000).Where(t => t.Type == JTokenType.Integer || t.Type == JTokenType.Float).Select(t => t.Value<double>()).ToArray() ?? Array.Empty<double>();
        if (_prices.Any(p => double.IsNaN(p) || double.IsInfinity(p) || p < 0 || p > MaxPrice)) _prices = Array.Empty<double>();
        var multi = _kind == "dash" || _kind == "doubleJump" || (IsLocal && _kind != "cloneDust");
        _max = multi ? (int)Number(obj, "max", 1, 1, 1000) : 1;
        _bought = Math.Min(_max, Math.Max(0, MapUpgrades.Bought(_id)));
        _name = Art<TMP_Text>(art, "upgradeNameDisplay");
        _cost = Art<TMP_Text>(art, "upgradeCostDisplay");
        _count = Art<TMP_Text>(art, "buyMaxNumDisplay");
        _effect = Art<TMP_Text>(art, "tierEffectDisplay");
        _body = Art<SpriteRenderer>(art, "boxSprite");
        _button = Art<SpriteRenderer>(art, "buttonSprite");
        _sprites = Art<Sprite[]>(art, "Sprites");
        _animation = Art<Animator>(art, "buttonAnim");
        _particles = Art<ParticleSystem>(art, "onUsePS");
    }

    // No tier multiplier here: a placed box always costs what its creator set.
    private double Price()
    {
        if (IsTrade || _pricing == "free") return 0;
        if (_pricing == "custom" && _prices.Length > 0) return _prices[Math.Min(_bought, _prices.Length - 1)];
        var price = _price;
        if (_pricing == "curve")
            for (int i = 0; i < _bought; i++) price = _multiplier == 0 ? 0 : Math.Min(MaxPrice, Math.Ceiling(Math.Pow(price + _addition, _exponent) * _multiplier));
        return price;
    }

    public void LinkCourse(courseScript course)
    {
        _course = course;
        _local = course.GetComponentInChildren<localUpgrades>(true);
        Refresh();
    }

    private static IEnumerable<MapPlacedUpgradeBox> Boxes(MapWorld world) => world.UpgradeBoxes.Where(b => b != null);
    public static bool HasCourseBoxes(courseScript course, MapWorld world) => Boxes(world).Any(b => b._course == course && b.IsLocal);

    public static void RestoreCourseEffects(MapWorld world)
    {
        foreach (var group in Boxes(world).Where(b => b.IsLocal && b._local != null && b._bought > 0).GroupBy(b => b._course))
        {
            var local = group.First()._local;
            foreach (var kind in group.GroupBy(b => LocalKinds[b._kind]))
            {
                double count = kind.Sum(b => b._bought) + MapUpgradeBox.LinkedPurchases(group.Key, kind.Key);
                local.localUpgradeDict.TryGetValue(kind.Key, out var existing);
                local.localUpgradeDict[kind.Key] = Math.Max(existing, count);
            }
            try { RefreshCourse(group.Key, local); }
            catch (Exception e) { Debug.LogWarning("[RechargeMaps] restoring placed course upgrades: " + e.Message); }
        }
    }

    private static void RefreshCourse(courseScript course, localUpgrades local)
    {
        var clones = course.GetComponentInChildren<clonesScript>(true);
        if (clones != null && local.localUpgradeDict.TryGetValue(localUpgrades.localUpgradeSet.cloneCount, out var count))
        {
            var desired = Math.Max(clones.cloneCount, (int)Math.Ceiling(count));
            if (desired > clones.cloneCount) clones.gameObject.SetActive(true);
            while (clones.cloneCount < desired)
            {
                var before = clones.cloneCount;
                clones.spawnNewCloneVisual();
                if (before == clones.cloneCount) break;
            }
        }
        course.fullUpdate();
        local.updateAllBoxes();
    }

    private void OnTriggerStay2D(Collider2D other)
    {
        if (!Available || Time.time < _nextBuy) return;
        var player = other.GetComponentInParent<Movement>();
        if (player == null || player != MapUpgrades.GamePlayer()) return;
        _nextBuy = Time.time + 0.2f;
        var price = _nextPrice;
        if (IsTrade)
        {
            if (!CanTrade(player)) return;
            // Validate every part before removing anything, then commit both
            // ability changes and the one-time trade count before firing effects.
            MapTradeAbilities.Take(player, _takeAbility, _takeAll, _takeAmount);
            if (!string.IsNullOrEmpty(_giveAbility)) MapTradeAbilities.Give(player, _giveAbility, _giveAmount);
            MapUpgrades.RememberTrade(_id);
        }
        else
        {
            if (!globalStats.currencyLookup.TryGetValue(_currency, out var balance) || !(balance >= price)) return;
            globalStats.currencyLookup[_currency] = balance - price;
        }
        _bought++;
        MapUpgrades.Remember(_id, _bought);
        // The purchase and its count are committed together. A visual refresh
        // failing afterwards must never charge the same purchase again.
        try
        {
            if (IsTrade)
            {
                try { MapTradeAbilities.Refresh(_world, _takeAbility); MapTradeAbilities.Refresh(_world, _giveAbility); }
                finally { _world.TradeSignals.Fire(_tradeSignal, player); }
            }
            else Apply(player);
        }
        catch (Exception e) { Debug.LogWarning("[RechargeMaps] refreshing upgrade '" + _id + "': " + e.Message); }
        if (_particles != null) _particles.Emit(5);
        var audio = Singleton<Audio>.Instance;
        if (audio != null) audio.PlayAudio(Audio.AUDIO_ID.BoxHit, 1f, 0.08f);
        Refresh();
        if (_animation != null && _animation.isActiveAndEnabled) _animation.Play(0);
    }

    private bool CanTrade(Movement player)
    {
        if (!MapTradeAbilities.Known(_takeAbility) || (!string.IsNullOrEmpty(_giveAbility) && !MapTradeAbilities.CanGive(player, _giveAbility)) || _takeAbility == _giveAbility) return false;
        if (string.IsNullOrEmpty(_giveAbility) && string.IsNullOrEmpty(_tradeSignal)) return false;
        if (!string.IsNullOrEmpty(_tradeSignal) && !_world.TradeSignals.Has(_tradeSignal)) return false;
        if (string.IsNullOrEmpty(_tradeSignal) && !MapTradeAbilities.Counted(_giveAbility) && MapTradeAbilities.Has(player, _giveAbility)) return false;
        return MapTradeAbilities.CanTake(player, _takeAbility, _takeAll, _takeAmount);
    }

    private void Apply(Movement player)
    {
        if (LocalKinds.TryGetValue(_kind, out var localKind))
        {
            _local.localUpgradeDict.TryGetValue(localKind, out var count);
            _local.localUpgradeDict[localKind] = count + 1;
            RefreshCourse(_course, _local);
            return;
        }
        switch (_kind)
        {
            case "dash": player.dashUnlocked = true; player.maxAirDashes++; player.airDashesLeft++; break;
            case "doubleJump": player.doubleJumpUnlocked = true; player.maxAirJumps++; player.airJumpsLeft++; break;
            case "wallJump": player.wallJumpUnlocked = true; break;
            case "blockSwap": player.blockSwapUnlocked = true; break;
            case "omniDash":
                if (!player.omniDashUnlocked) { player.omniDashUnlocked = true; player.maxAirJumps = Math.Max(0, player.maxAirJumps - 1); player.airJumpsLeft = Math.Min(player.airJumpsLeft, player.maxAirJumps); }
                break;
            case "zipMovers": MapTradeAbilities.SetFlag(player, "zipMovers", true); break;
            case "refreshers": MapTradeAbilities.SetFlag(player, "refreshers", true); MapUpgrades.RefreshLevelRefreshers(_world); break;
            case "teleporters":
                MapTradeAbilities.SetFlag(player, "teleporters", true);
                foreach (var t in UnityEngine.Object.FindObjectsByType<TeleporterScript>(FindObjectsInactive.Include, FindObjectsSortMode.None)) if (t != null) t.updateVisuals();
                break;
            case "personalLight": MapTradeAbilities.SetFlag(player, "personalLight", true); break;
        }
    }

    private static void GiveLight(Movement player)
    {
        player.lightActive = true;
        if (player.personalLight != null) player.personalLight.enabled = true;
    }

    public static void RestorePlayerEffects(MapWorld world)
    {
        var player = MapUpgrades.GamePlayer();
        if (player == null) return;
        MapTradeAbilities.RestoreUnlocks(world, player);
        foreach (var box in Boxes(world).Where(b => b._kind == "personalLight" && b._bought > 0))
        {
            if (MapUpgrades.TradeUnlock("personalLight") != false) GiveLight(player);
            box._restoredLight = true;
        }
        foreach (var box in Boxes(world).Where(b => b.IsTrade && b._bought > 0 && !string.IsNullOrEmpty(b._tradeSignal)).OrderBy(b => MapUpgrades.TradeOrder(b._id)))
            world.TradeSignals.Fire(box._tradeSignal, player, true);
    }

    private void LateUpdate()
    {
        // The game loads the rest of the player's saved abilities itself. Light
        // is also restored from this box's purchase since the pocket can set it
        // after the world is built.
        if (!_restoredLight && _kind == "personalLight" && _bought > 0)
        {
            var player = MapUpgrades.GamePlayer();
            if (player != null) { if (MapUpgrades.TradeUnlock("personalLight") != false) GiveLight(player); _restoredLight = true; }
        }
        if (_name != null && _name.text != _label) _name.text = _label;
        if (_cost != null && _cost.text != _displayedCost) _cost.text = _displayedCost;
        RefreshSprite();
    }

    private void RefreshSprite()
    {
        if (_body == null || _sprites == null || _sprites.Length < 2) return;
        bool affordable = Available && (IsTrade ? CanTrade(_world.ZipPlayer ?? MapUpgrades.GamePlayer()) : globalStats.currencyLookup != null && globalStats.currencyLookup.TryGetValue(_currency, out var cash) && cash >= _nextPrice);
        var sprite = _sprites[affordable ? 1 : 0];
        if (_body.sprite != sprite) _body.sprite = sprite;
    }

    private void Refresh()
    {
        _nextPrice = Price();
        _displayedCost = _bought >= _max ? "MAX" : IsLocal && _local == null ? "Needs a course" : IsTrade ? (MapTradeAbilities.Counted(_takeAbility) ? (_takeAll ? "All " : _takeAmount + " ") : "") + MapTradeAbilities.Label(_takeAbility) : _nextPrice.ToString("G5", CultureInfo.InvariantCulture) + " " + _currency;
        if (_name != null) _name.text = _label;
        if (_cost != null) _cost.text = _displayedCost;
        if (_count != null) { _count.gameObject.SetActive(_max > 1); _count.text = _bought + "/" + _max; }
        if (_effect != null) _effect.text = "";
        var color = Available ? Color.white : Color.gray;
        if (_body != null) _body.color = color;
        if (_button != null) _button.color = color;
        RefreshSprite();
    }
}
