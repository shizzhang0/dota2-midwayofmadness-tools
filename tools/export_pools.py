"""从本机 Dota 2 游戏文件导出迷乱奇境（Dark Carnival 第二幕）每个英雄的固定池子，写成界面用的 JSON。

用法：
  python tools/export_pools.py                       自动找 Dota 安装目录，写到 ui/data/hero-pools.json
                                                     和 ui/data/augments.json（强化词条，见 export_augments.py）
  python tools/export_pools.py --dota "D:/SteamLibrary/steamapps/common/dota 2 beta"
  python tools/export_pools.py --out 别的路径.json

游戏更新后重新跑一遍、提交新的 JSON 就行。数据全部来自本机游戏文件：

  game/dota/pak01_dir.vpk
    scripts/dark_carnival_game_mode_item_pool.vdata_c   每个英雄的装备池、古董池、纪念品主池和弹性池
    scripts/dark_carnival_game_mode.vdata_c             公共 8 折特惠池、按英雄的特惠升级、起始复活次数
    scripts/npc/items.txt                               本体物品和配方
    scripts/npc/heroes/<英雄>.txt                        主属性
    resource/localization/*_schinese.txt                中文名
  game/dota_addons/dark_carnival
    scripts/npc/npc_items_custom.txt                    活动物品、古董和配方（覆盖本体）
    scripts/npc/npc_items_relics.txt                    纪念品
    resource/addon_schinese.txt                         活动物品的中文名和描述

"配方中间件"不是游戏文件直接写的：把英雄的装备池、古董池和特惠升级按配方一层层展开，
展开出来、自己也能合成的那些就是。基础配件（没有配方的）不列。
"能凑出来的"也是推算的：池子里没有、但不要卷轴、配件都买得到，凑齐游戏自动合成（见 combinable）。
"""

import argparse
import json
import re
import sys
from pathlib import Path

from export_augments import export_augments
from gamedata import kv1, kv3, vtex
from gamedata.vpk import Vpk

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / "ui" / "data" / "hero-pools.json"
IMG_DIR = ROOT / "ui" / "img"
DOTA_APPID = "570"
ATTRS = {
    "DOTA_ATTRIBUTE_STRENGTH": "str",
    "DOTA_ATTRIBUTE_AGILITY": "agi",
    "DOTA_ATTRIBUTE_INTELLECT": "int",
    "DOTA_ATTRIBUTE_ALL": "all",
}
# 描述里会引用的、不在 AbilityValues 里的顶层字段
TOP_LEVEL_VALUES = ("AbilityCooldown", "AbilityManaCost", "AbilityHealthCost", "AbilityCastRange", "AbilityDuration",
                    "AbilityChannelTime", "AbilityCastPoint", "AbilityCharges", "AbilityChargeRestoreTime")


def find_dota():
    """Steam 安装目录（注册表）→ libraryfolders.vdf → 装了 570 的那个库"""
    candidates = []
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam") as k:
            steam = Path(winreg.QueryValueEx(k, "SteamPath")[0])
        lib_file = steam / "steamapps" / "libraryfolders.vdf"
        if lib_file.exists():
            libs = kv1.first_block(kv1.load_bytes(lib_file.read_bytes()))
            for lib in libs.values():
                if isinstance(lib, dict) and DOTA_APPID in (lib.get("apps") or {}):
                    candidates.append(Path(lib["path"]))
        candidates.append(steam)
    except OSError:
        pass
    candidates.append(Path("C:/Program Files (x86)/Steam"))
    for lib in candidates:
        d = lib / "steamapps" / "common" / "dota 2 beta"
        if (d / "game" / "dota" / "pak01_dir.vpk").exists():
            return d
    sys.exit("没找到 Dota 2 安装目录，用 --dota 指定（到 dota 2 beta 这一层）")


class Game:
    def __init__(self, dota_dir):
        game = Path(dota_dir) / "game"
        self.vpk = Vpk(game / "dota" / "pak01_dir.vpk")
        self.addon = game / "dota_addons" / "dark_carnival"
        if not self.addon.exists():
            sys.exit(f"没有活动目录 {self.addon}：先在 Dota 里进一次迷乱奇境让它下载")
        self.steam_inf = dict(re.findall(r"^(\w+)=(.*?)\s*$", (game / "dota" / "steam.inf").read_text(), re.M))

    def vdata(self, path):
        return kv3.load(self.vpk.read(path))

    def kv(self, path):
        """VPK 里的路径或者活动目录下的相对路径"""
        raw = self.vpk.read(path) if path in self.vpk else (self.addon / path).read_bytes()
        return kv1.first_block(kv1.load_bytes(raw))


def load_strings(game):
    """中文文本，key 统一小写（同一个物品的名字和描述 key 大小写不一致：Ability / ability）"""
    loc = {}
    for path in ("resource/localization/abilities_schinese.txt",
                 "resource/localization/dota_schinese.txt",
                 "resource/localization/dark_carnival_game_mode_schinese.txt",
                 "resource/addon_schinese.txt"):
        tokens = game.kv(path).get("Tokens", {})
        # 有的 key 带语法标记后缀：npc_dota_hero_crystal_maiden:n
        loc.update((k.lower().split(":")[0], v) for k, v in tokens.items() if isinstance(v, str))
    return loc


def merge_kv(base, over):
    """over 一层层盖到 base 上（都是块的往下合，不然直接换掉），返回新的"""
    out = dict(base)
    for k, v in over.items():
        out[k] = merge_kv(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def load_items(game):
    """物品定义：本体 → 活动改的本体数值（npc_abilities_override.txt，只合进本体有的物品）
    → 活动物品（覆盖本体）→ 纪念品。

    活动改本体的：阿托斯之棍、缚灵索冷却 10 秒、加伤害，怪蛇之息的毒，死灵书、扫帚柄、吸血鬼獠牙
    变成古董（死灵书也不再是废弃物品）等"""
    defs = {k: v for k, v in game.kv("scripts/npc/items.txt").items() if isinstance(v, dict)}
    for k, v in game.kv("scripts/npc/npc_abilities_override.txt").items():
        if isinstance(v, dict) and k in defs:
            defs[k] = merge_kv(defs[k], v)
    for path in ("scripts/npc/npc_items_custom.txt", "scripts/npc/npc_items_relics.txt"):
        defs.update((k, v) for k, v in game.kv(path).items() if isinstance(v, dict))
    return defs


def load_recipes(defs):
    """产物 → {routes: [[配件...], ...], scroll: 卷轴价格}。配件名后面的 * 表示任意等级，去掉。

    升级类配方（达贡 2~5、死灵书 2~3）把另一张卷轴写在配件里（item_dagon_4;item_recipe_dagon），
    这种卷轴不算配件，钱加到 scroll 上"""
    recipes = {}
    cost = lambda i: int(defs.get(i, {}).get("ItemCost") or 0)
    for d in defs.values():
        result, reqs = d.get("ItemResult"), d.get("ItemRequirements")
        if not result or not isinstance(reqs, dict):
            continue
        routes, extra = [], 0
        for req in reqs.values():
            parts = [c.rstrip("*") for c in req.split(";") if c]
            extra = max(extra, sum(cost(c) for c in parts if c.startswith("item_recipe")))
            routes.append([c for c in parts if not c.startswith("item_recipe")])
        r = recipes.setdefault(result, {"routes": [], "scroll": int(d.get("ItemCost") or 0) + extra})
        r["routes"] += [x for x in routes if x not in r["routes"]]
    return recipes


def closure(roots, recipes):
    seen, stack = set(), list(roots)
    while stack:
        it = stack.pop()
        if it in seen:
            continue
        seen.add(it)
        for route in recipes.get(it, {}).get("routes", []):
            stack += route
    return seen


def combinable(pool, recipes, defs):
    """池子里没有，但不要卷轴、配件都买得到的东西：配件凑齐游戏自动合成（慧夜对剑 = 夜叉 + 慧光）。

    买得到 = 池子里的东西往下拆出来的（商店卖池子里东西的配件），加上这样凑出来的（还能再往上凑，
    比如先凑出回音战刃再凑鱼叉）。要卷轴的不算：得另买卷轴，活动商店卖不卖不知道。
    作废的（物品或配方 IsObsolete，比如勇气勋章、旧版绝刃）、不能买的不算。
    活动商店规则里有一项专门给"不在本英雄可合成范围里、但能凑齐"的配方加权（×8），
    网站上矮人直升机的通关构筑里也有慧夜对剑、散夜对剑"""
    have = closure(pool, recipes)
    dead = {d.get("ItemResult") for d in defs.values() if d.get("ItemRecipe") == "1" and d.get("IsObsolete") == "1"}
    out, changed = [], True
    while changed:
        changed = False
        for res, r in recipes.items():
            d = defs.get(res, {})
            if res in have or r["scroll"] or res in dead or d.get("IsObsolete") == "1" or d.get("ItemPurchasable") == "0":
                continue
            if any(set(route) <= have for route in r["routes"]):
                out.append(res)
                have.add(res)
                changed = True
    return sorted(out, key=lambda i: (-item_cost(i, defs, recipes), i))


def slot_count(item, recipes):
    """强化槽几个：配方拆到底有几件基础物品（第一种配法；几种配法拆到底件数都一样），基础物品自己 1 个。
    游戏文件里没直接写，活动规则按配件给物品挂强化（m_vecComponentItemAffixWeights）；
    和 midwaymadness.org 实测的槽位数对过 114 件，全对得上（亲王短刀 8，护腕 2，闪烁匕首 1）"""
    r = recipes.get(item)
    if not r:
        return 1
    return sum(slot_count(c, recipes) for c in r["routes"][0])


def item_cost(item, defs, recipes, memo={}):
    """价格。能合成的按配件加卷轴的合计（第一种配法，几种配法的合计都一样），往下每层也这么算；
    合不成的按物品定义里的 ItemCost。

    有 6 件的 ItemCost 和合计对不上（深渊便鞋写 5800、合计 5700，亲王短刀写 4700、合计 4975 等），
    按合计：配装、配方里配件和卷轴的价钱都是按这个拆出来的，顶上的价格要和它们加起来一样。
    midwaymadness.org 现在写的是 ItemCost（见 docs/site-diff.md）"""
    if item not in memo:
        memo[item] = 0  # 防环
        own = int(defs.get(item, {}).get("ItemCost") or 0)
        r = recipes.get(item)
        total = sum(item_cost(c, defs, recipes) for c in r["routes"][0]) + r["scroll"] if r else 0
        memo[item] = total or own
    return memo[item]


def ability_values(d):
    """AbilityValues（新格式）和 AbilitySpecial（旧格式）→ {小写名: "60/70/80"}"""
    vals = {}
    for k, v in (d.get("AbilityValues") or {}).items():
        if isinstance(v, dict):
            v = v.get("value")
        if isinstance(v, str):
            vals[k.lower()] = v
    for entry in (d.get("AbilitySpecial") or {}).values():
        if isinstance(entry, dict):
            for k, v in entry.items():
                if k not in ("var_type", "LinkedSpecialBonus") and isinstance(v, str):
                    vals.setdefault(k.lower(), v)
    for k in TOP_LEVEL_VALUES:
        if isinstance(d.get(k), str):
            vals.setdefault(k.lower(), d[k])
    # 多等级的写成 10/20/30，每级一样的只写一个。小数末尾的 0 去掉，和游戏里显示的一样：
    # 3.0 → 3，0.50 → 0.5，活动改的 4.000000 → 4
    def num(s):
        return s.rstrip("0").rstrip(".") if re.fullmatch(r"-?\d*\.\d+", s) else s

    out = {}
    for k, v in vals.items():
        parts = [num(s) for s in v.split()]
        if parts:
            out[k] = parts[0] if len(set(parts)) == 1 else "/".join(parts)
    return out


# 活动改了数值、游戏没跟着改的说明：物品 → (原文里的一段, 换成)，换完再填数
DESC_FIXES = {
    # 活动把按最大生命值算的毒（poison_damage_per_second）改成 0，换成每秒固定伤害 poison_base_damage
    "item_hydras_breath": ("每秒造成目标%poison_damage_per_second%%%最大生命值的魔法伤害", "每秒造成%poison_base_damage%点魔法伤害"),
    # 奥林匹斯护手：说明里写的变量名和数值里的对不上（数值叫 int_damage_pct），不改会填成"?"
    "item_dark_carnival_relic_lightning_hands": ("%int_damage_multiplier%", "%int_damage_pct%"),
}


def stat_lines(item, defs, loc):
    """属性加成那几行："+$armor" → "+20 护甲"，"%+$evasion" → "+15% 闪避"。
    只要 + / - 开头的（属性加成），"每秒伤害：" 这种说明里已经有了。
    活动改成 0 的不列（斯嘉蒂之眼的生命值、魔法值，刷新球的攻击力这些），游戏里也不显示"""
    lines = []
    for key, value in ability_values(defs.get(item, {})).items():
        label = loc.get(f"dota_tooltip_ability_{item}_{key}")
        if not label or all(re.fullmatch(r"-?0*\.?0*", x) for x in value.split("/")):
            continue
        pct = label.startswith("%")
        label = re.sub(r"<[^>]+>", "", label.lstrip("%")).strip()
        if label[:1] not in ("+", "-"):
            continue
        sign = "" if value.startswith("-") else label[0]
        label = re.sub(r"\$(\w+)", lambda m: loc.get(f"dota_ability_variable_{m.group(1)}", m.group(1)), label[1:])
        # 变量名换出来的文字里也带 HTML（攻击距离后面的 <font>（仅远程）</font>）
        label = re.sub(r"<[^>]+>", "", label)
        lines.append(f"{sign}{value}{'%' if pct else ''} {label.strip()}")
    return lines


def describe(item, defs, loc):
    """物品的中文描述：填好 %数值%，去掉 HTML 标签，<br> 换成换行"""
    tpl = loc.get(f"dota_tooltip_ability_{item}_description")
    if not tpl:
        return None
    if item in DESC_FIXES:
        old, new = DESC_FIXES[item]
        if old in tpl:
            tpl = tpl.replace(old, new)
    vals = ability_values(defs.get(item, {}))
    # Training Scope stores the per-captain gain and captain cap separately; its localized
    # description also references this derived per-stage cap, which is not stored directly.
    if item == "item_dark_carnival_relic_squirrel_scope":
        try:
            vals["max_spell_amp_per_round"] = str(
                int(vals["spell_amp_per_captain"]) * int(vals["max_captains_per_round"])
            )
        except (KeyError, ValueError):
            pass

    def fill(m):
        name = (m.group(1) or m.group(2) or "").lower()
        if not name:
            return "%"
        return vals.get(name, "?")

    text = re.sub(r"%(\w*)%|\{s:(\w+)\}", fill, tpl)
    text = re.sub(r"<br\s*/?>|</h1>", "\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def icon_path(item, defs):
    """物品图标的位置：AbilityTextureName（没有就用物品名）去掉开头的 item_。
    活动物品写的是 item_dark_carnival_game_mode/xxx，图标在 items/dark_carnival_game_mode/xxx；
    有几个纪念品直接借用技能图标，写成 file://{images}/spellicons/bex_shriek.png"""
    tex = defs.get(item, {}).get("AbilityTextureName") or item
    if tex.startswith("file://{images}/"):
        return "panorama/images/" + re.sub(r"\.png$", "", tex[len("file://{images}/"):]) + "_png.vtex_c"
    tex = tex[len("item_"):] if tex.startswith("item_") else tex
    return f"panorama/images/items/{tex}_png.vtex_c"


def export_icons(game, items_out, heroes, defs, img_dir):
    """物品、纪念品、英雄头像解成 PNG 放进 ui/img，JSON 里有图标的标 icon: true。
    纪念品图是 128×128，界面上最大显示 48，缩成 64；物品 88×64、英雄 128×72 保持原样。
    目录里这次没写到的旧图删掉，目录和 JSON 保持一致"""
    jobs = [(it, icon_path(it, defs), img_dir / "items" / f"{it}.png", e) for it, e in items_out.items()]
    jobs += [(h, f"panorama/images/heroes/{h}_png.vtex_c", img_dir / "heroes" / f"{h}.png", e) for h, e in heroes.items()]
    # 合成树里卷轴单独画一格，用商店里配方卷轴的图
    jobs.append(("recipe", "panorama/images/items/recipe_png.vtex_c", img_dir / "recipe.png", {}))
    written, missing = set(), []
    for key, src, dst, entry in jobs:
        if src in game.vpk:
            res = game.vpk.read(src)
        elif (game.addon / src).exists():  # 活动自己带的图
            res = (game.addon / src).read_bytes()
        else:
            missing.append(key)
            continue
        try:
            data = vtex.to_png(res, shrink_from=128)
        except ValueError as e:
            missing.append(f"{key}（{e}）")
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        if not dst.exists() or dst.read_bytes() != data:
            dst.write_bytes(data)
        written.add(dst)
        entry["icon"] = True
    for sub in ("items", "heroes"):
        for old in (img_dir / sub).glob("*.png"):
            if old not in written:
                old.unlink()
    return len(written), missing


def event_aliases(defs, loc):
    """本体 → 活动版：活动物品 item_dc_X 和本体 item_X 同名（宽容之靴、静谧之鞋、臂甲…）时，这个模式里用的是活动版。

    池子基本都直接写活动版；只有宽容之靴、静谧之鞋两对两边都会出现：特惠池写本体宽容之靴，
    本体静谧之鞋和活动版配件一样、会被算成"能凑出来"。都换成活动版，一件东西只列一次，名字不写“活动版”。"""
    name = lambda i: loc.get(f"dota_tooltip_ability_{i}")
    out = {}
    for it in defs:
        base = "item_" + it[len("item_dc_"):] if it.startswith("item_dc_") else None
        if base in defs and name(it) and name(it) == name(base):
            out[base] = it
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--dota", help="dota 2 beta 目录，默认从 Steam 的库列表里找")
    ap.add_argument("--out", default=str(DEFAULT_OUT), help="池子 JSON；强化词条写在同一个目录的 augments.json")
    ap.add_argument("--img", default=str(IMG_DIR), help="图标目录，默认 ui/img")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")

    game = Game(args.dota or find_dota())
    loc = load_strings(game)
    defs = load_items(game)
    alias = event_aliases(defs, loc)
    to_event = lambda ids: [alias.get(i, i) for i in ids]
    # 配方：本体的不要（活动版有自己的），配件里的本体换成活动版
    recipes = {
        res: {**r, "routes": [to_event(route) for route in r["routes"]]}
        for res, r in load_recipes(defs).items()
        if res not in alias
    }

    pools = game.vdata("scripts/dark_carnival_game_mode_item_pool.vdata_c")
    modes = {k: v for k, v in game.vdata("scripts/dark_carnival_game_mode.vdata_c").items()
             if isinstance(v, dict) and "m_LimitedTimeOfferItems" in v}
    if len(modes) != 1:
        sys.exit(f"游戏模式定义不止一个，脚本得改：{list(modes)}")
    mode_name, mode = next(iter(modes.items()))
    offer = to_event(mode["m_LimitedTimeOfferItems"]["m_vecItemNames"])
    upgrades = {
        alias.get(base, base): {hero: alias.get(up, up) for hero, up in u["m_mapHeroToUpgrade"].items()}
        for base, u in mode["m_mapLimitedTimeOfferUpgrades"].items()
    }

    lists = lambda h, k: to_event((h.get(k) or {}).get("m_vecItemNames", []))
    raw_heroes = [h for h in pools.values() if isinstance(h, dict) and "m_sHeroName" in h]

    souvenir_heroes = {}
    for h in raw_heroes:
        for s in set(lists(h, "m_Souvenirs") + lists(h, "m_FlexSouvenirPool")):
            souvenir_heroes.setdefault(s, set()).add(h["m_sHeroName"])

    heroes, referenced = {}, set(offer)
    for h in raw_heroes:
        hero = h["m_sHeroName"]
        hero_kv = game.kv(f"scripts/npc/heroes/{hero}.txt").get(hero, {})
        mine = {base: by_hero[hero] for base, by_hero in upgrades.items() if hero in by_hero}
        items, antiques = lists(h, "m_Items"), lists(h, "m_Antiques")
        roots = items + antiques + list(mine.values())
        reach = closure(roots, recipes)
        mids = [i for i in reach if i not in roots and i in recipes and not i.startswith("item_recipe")]
        mids.sort(key=lambda i: (-item_cost(i, defs, recipes), i))
        combo = combinable(items + antiques, recipes, defs)
        souvenirs, flex = lists(h, "m_Souvenirs"), lists(h, "m_FlexSouvenirPool")
        heroes[hero] = {
            "name": loc.get(hero, hero),
            "attr": ATTRS.get(hero_kv.get("AttributePrimary"), ""),
            "items": items,
            "antiques": antiques,
            "intermediates": mids,
            "combinable": combo,
            "offerUpgrades": mine,
            "souvenirs": souvenirs,
            "flexSouvenirs": flex,
            "exclusiveSouvenirs": [s for s in souvenirs + flex if souvenir_heroes[s] == {hero}],
        }
        referenced |= reach | set(combo) | set(souvenirs) | set(flex)
        for up in mine.values():
            referenced |= closure([up], recipes)
    referenced |= closure(offer, recipes)

    every = lambda key: [i for i in lists(raw_heroes[0], key) if all(i in lists(h, key) for h in raw_heroes)]

    items_out, missing = {}, []
    for it in sorted(referenced):
        if it.startswith("item_recipe"):
            continue
        d = defs.get(it, {})
        name = loc.get(f"dota_tooltip_ability_{it}")
        if not name:
            missing.append(it)
        entry = {"name": name or it}
        cost = item_cost(it, defs, recipes)
        if cost and not it.startswith("item_dark_carnival_relic_"):
            entry["cost"] = cost
        if it in recipes:
            entry["recipe"] = recipes[it]["routes"]
            if recipes[it]["scroll"]:
                entry["scroll"] = recipes[it]["scroll"]
        if d.get("IsAntique") == "1":
            entry["antique"] = True
        # 属性、主动 / 被动说明：覆盖层详情框、桌面端都用。纪念品只要说明
        if not it.startswith("item_dark_carnival_relic_"):
            stats = stat_lines(it, defs, loc)
            if stats:
                entry["stats"] = stats
            # 阿哈利姆魔晶买了就吃掉，不占格子，没有强化槽
            if it != "item_aghanims_shard":
                entry["slots"] = slot_count(it, recipes)
        desc = describe(it, defs, loc)
        if desc:
            entry["desc"] = desc
        items_out[it] = entry

    # 重名的是等级链（达贡 1~5、死灵书 1~3），加等级。活动版和本体同名的上面已经换成活动版，不会同时出现
    by_name = {}
    for it, e in items_out.items():
        by_name.setdefault(e["name"], []).append(it)
    for name, ids in by_name.items():
        if len(ids) < 2:
            continue
        for it in ids:
            lvl = defs.get(it, {}).get("ItemBaseLevel") or (re.search(r"_(\d)$", it) or [None, "1"])[1]
            items_out[it]["name"] = f"{name} {lvl}"

    n_icons, no_icon = export_icons(game, items_out, heroes, defs, Path(args.img))

    out = {
        "source": {
            "dotaVersion": game.steam_inf.get("ClientVersion"),
            "versionDate": game.steam_inf.get("VersionDate"),
            "mode": mode_name,
        },
        "shared": {
            "offer": offer,
            "offerDiscount": mode.get("m_flLimitedTimeOfferPriceDiscount"),
            "allHeroItems": every("m_Items"),
            "allHeroAntiques": every("m_Antiques"),
            "startingRespawns": mode.get("m_nPlayerStartingRespawns"),
        },
        "heroes": heroes,
        "items": items_out,
    }
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")

    augments, aug_report = export_augments(game, loc, defs, heroes, mode, Path(args.img))
    aug_path = out_path.with_name("augments.json")
    aug_path.write_text(json.dumps({"source": out["source"], **augments}, ensure_ascii=False, indent=1) + "\n",
                        encoding="utf-8", newline="\n")

    print(f"Dota {out['source']['dotaVersion']}（{out['source']['versionDate']}），模式 {mode_name}")
    print(f"{len(heroes)} 个英雄，{len(items_out)} 件物品 → {out_path}（{out_path.stat().st_size // 1024} KB）")
    for hero, h in heroes.items():
        print(f"  {h['name']:<8} 装备 {len(h['items']):>2}  古董 {len(h['antiques']):>2}  中间件 {len(h['intermediates']):>2}  能凑 {len(h['combinable']):>2}"
              f"  纪念品 {len(h['souvenirs'])}+{len(h['flexSouvenirs'])}（专属 {len(h['exclusiveSouvenirs'])}）"
              + (f"  特惠升级 {len(h['offerUpgrades'])}" if h["offerUpgrades"] else ""))
    no_desc = [i for i, e in items_out.items()
               if (e.get("antique") or i.startswith("item_dark_carnival_relic_")) and not e.get("desc") and not e.get("stats")]
    print(f"图标 {n_icons} 张 → {args.img}" + (f"，找不到的 {len(no_icon)} 个：{no_icon}" if no_icon else ""))
    if missing:
        print(f"没有中文名的 {len(missing)} 件：{missing}")
    if no_desc:
        print(f"古董 / 纪念品没有描述的 {len(no_desc)} 件：{no_desc}")
    unfilled = [i for i, e in items_out.items() if "?" in e.get("desc", "")]
    if unfilled:
        print(f"描述里有数值没填上的 {len(unfilled)} 件：{unfilled[:10]}")
    print(f"{aug_report[0]} → {aug_path}（{aug_path.stat().st_size // 1024} KB）")
    for line in aug_report[1:]:
        print(line)


if __name__ == "__main__":
    main()
