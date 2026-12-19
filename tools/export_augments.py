"""强化词条：活动里所有强化的四档数值，写成界面用的 ui/data/augments.json，
技能图标、强化图标解到 ui/img/abilities、ui/img/augments。

export_pools.py 导完池子顺带跑这个（要用它读好的英雄、物品、中文），不单独跑。数据全部来自本机游戏文件：

  game/dota_addons/dark_carnival
    scripts/npc/npc_items_affixes.txt              英雄技能强化、物品强化、邪异强化
    scripts/npc/npc_items_souvenir_affixes.txt     纪念品强化
    scripts/npc/npc_items_affixes_event_npcs.txt   奇遇强化（活动里的 NPC 给的）
    scripts/npc/npc_heroes_custom.txt              活动换掉的技能（xxx_dc）
    scripts/npc/npc_abilities_custom.txt           换掉的技能用哪个图标
  game/dota/pak01_dir.vpk
    scripts/npc/heroes/<英雄>.txt                   技能栏
    scripts/dark_carnival_game_mode.vdata_c         每档加价、邪异从哪个难度开始、哪些镶孔工具从限时特惠刷
    scripts/dark_carnival_game_mode_modifiers.vdata_c   邪异强化的数值
    panorama/images/spellicons/                     技能图标

数值都是四档：普通、罕见、稀有、传说（"8 12 16 20"），某档是 0 就是这档没有这项。
"""

import re

from gamedata import vtex

AFFIX = "item_dark_carnival_affix_"
RARITIES = ("common", "uncommon", "rare", "legendary")
HERO_POOLS = {None: None, "Shard": "shard", "Scepter": "scepter"}
EVENT_NPC = "npc_dota_dark_carnival_funhouse_event_npc_"

# 技能说明里没有的几项。游戏给强化读数的地方把这几项写死成英文（LEVELS: / COOLDOWN: …），中文自己起名。
# 冷却、魔法消耗、充能恢复是按百分比减：森海飞霞爆栗出击冷却 19/16/13/10 秒，冷却强化传说档是 20，
# 按秒减就成 0 了；游戏里读强化数值的地方也有 affix_percent_reduction 这个名字
BUILTIN = {
    "additional_levels": ("额外技能等级", False),
    "abilitycooldown": ("冷却时间减少", True),
    "abilitymanacost": ("魔法消耗减少", True),
    "abilitychargerestoretime": ("充能恢复时间减少", True),
    "abilitycastrange": ("施法距离", False),
    "abilitydamage": ("伤害", False),
    "abilitycharges": ("充能次数", False),
}
# 技能说明里没有名字、同一条里也没有数值一样的项能代替的，自己起名
LABEL_FIXES = {
    # 电光石火：锥形爆炸最远处的宽度
    ("snapfire_scatterblast", "blast_width_end"): ("末端宽度", False),
    # 幽灵船（神杖）：说明里写的"每艘船两舷各发射%num_cannon_volleys%波炮弹"
    ("kunkka_ghostship", "num_cannon_volleys"): ("炮弹波数", False),
    # 纪念品：说明里写的"潮汐使者获得%tidebringer_charges%点能量点数"
    ("item_dark_carnival_relic_claddish_cutlass", "tidebringer_charges"): ("潮汐使者能量点数", False),
    # 说明里没提，按数值名起的
    ("item_dark_carnival_relic_sawed_off_barrel", "headshot_damage_multiplier"): ("爆头伤害倍数", False),
    # 说明里写的"疾步生风：使友军获得%movespeed_bonus_burst%%%移动速度"
    ("item_dark_carnival_relic_froglings", "movespeed_bonus_burst"): ("疾步生风移动速度", True),
    # 说明里没提，按数值名起的
    ("item_dark_carnival_relic_heavy_dice", "bash_lifesteal_pct"): ("重击吸血", True),
    # Sugarsnaps 的纪念品强化：额外把 Snapfire 的力量转为饼干伤害 / 治疗
    ("item_dark_carnival_relic_sugarsnaps", "strength_pct"): ("力量转化", True),
}


def num(s):
    """3.0 → 3，0.50 → 0.5，和 export_pools.ability_values 一样"""
    return s.rstrip("0").rstrip(".") if re.fullmatch(r"-?\d*\.\d+", s) else s


def tiers(value, where):
    parts = [num(x) for x in str(value).split()]
    if len(parts) != 4:
        raise ValueError(f"{where} 不是四档：{value!r}")
    return parts


def clean_label(raw, loc):
    """技能说明里的数值名："%基础伤害：" → ("基础伤害", True)，物品那种 "+$armor" → ("护甲", False)"""
    pct = raw.startswith("%")
    text = re.sub(r"<[^>]+>", "", raw.lstrip("%")).strip().lstrip("+-").strip()
    text = re.sub(r"\$(\w+)", lambda m: loc.get(f"dota_ability_variable_{m.group(1)}", m.group(1)), text)
    text = re.sub(r"<[^>]+>", "", text).strip().rstrip("：:").strip()
    return (text, pct) if text else None


def value_label(target, key, loc):
    if key.lower() in BUILTIN:
        return BUILTIN[key.lower()]
    base = re.sub(r"_dc$", "", target)
    for t in (target, base):
        raw = loc.get(f"dota_tooltip_ability_{t}_{key.lower()}")
        if raw and clean_label(raw, loc):
            return clean_label(raw, loc)
    return LABEL_FIXES.get((base, key))


def value_lines(values, owner, loc, unlabeled, affix):
    """{改哪个: {数值名: "a b c d"}} → [{label, pct, tiers}]。

    改的不是强化挂的那个（三条纪念品强化顺带改英雄技能）时，名字前面加上改的技能。
    没名字、但同一个技能里有数值完全一样、有名字的（起点 / 终点半径这种成对的），游戏里也只显示一项，不重复列"""
    out = []
    for target, vals in values.items():
        if not isinstance(vals, dict):
            continue
        named = {k: value_label(target, k, loc) for k in vals}
        for k, v in vals.items():
            lab = named[k]
            if not lab:
                if any(named[o] and vals[o] == v for o in vals if o != k):
                    continue
                unlabeled.append(f"{affix}: {target}.{k}")
                lab = (k, False)
            label, pct = lab
            if target != owner:
                label = f"{ability_name(target, loc)}：{label}"
            line = {"label": label, "tiers": tiers(v, f"{affix}.{k}")}
            if pct:
                line["pct"] = True
            out.append(line)
    return out


def ability_name(ab, loc):
    return loc.get(f"dota_tooltip_ability_{ab}") or loc.get(f"dota_tooltip_ability_{re.sub(r'_dc$', '', ab)}") or ab


def hero_slots(game, heroes):
    """英雄 → 技能栏（Ability1、Ability2…按顺序）。活动换掉的技能（npc_heroes_custom.txt 里 <英雄>_dc 的同一栏）用换的"""
    custom = game.kv("scripts/npc/npc_heroes_custom.txt")
    out = {}
    for hero in heroes:
        slots = {}
        for kv in (game.kv(f"scripts/npc/heroes/{hero}.txt").get(hero, {}), custom.get(f"{hero}_dc") or {}):
            for k, v in kv.items():
                if re.fullmatch(r"Ability\d+", k) and isinstance(v, str) and v:
                    slots[int(k[len("Ability"):])] = v
        out[hero] = [slots[i] for i in sorted(slots)]
    return out


def fill_desc(tpl, values, loc):
    """强化说明：%数值% 和 {s:数值} 填成四档（"25/50/75/100"）或一个数，去掉 HTML、开头的"使用：镶嵌"，<br> 换成换行。
    奇遇强化一行一项（"<b>+25%</b>最大生命值"），数和字之间有的有空格有的没有，统一加一个"""
    def fill(m):
        key = (m.group(1) or m.group(2) or "")
        if not key:
            return "%"
        if key == "boost_icon":
            return ""
        v = next((v for k, v in values.items() if k.lower() == key.lower()), None)
        if v is None:
            return "?"
        parts = [num(x) for x in str(v).split()]
        return parts[0] if len(set(parts)) == 1 else "/".join(parts)

    text = re.sub(r"<h1>[^<]*</h1>", "", tpl, flags=re.I)
    text = re.sub(r"%(\w*)%|\{s:(\w+)\}", fill, text)
    # 斯小拉的属性图标后面跟着字（<img …icon_strength.psd />力量），图标去掉就行
    text = re.sub(r"</b>\s*", "</b> ", text, flags=re.I)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"[ \t]+\n|\n[ \t]+", "\n", text)
    return re.sub(r"\n{2,}", "\n", text).strip()


def event_npc(suffix, loc):
    """奇遇强化是哪个 NPC 给的：强化名开头就是 NPC（tonko_cooldown_reduction → 憨包），
    不然找 NPC 选项里结尾一样的（tiny_grow ← tubby_grow，glass_cannon ← bashy_glass_cannon）"""
    toks = suffix.split("_")
    for i in range(1, len(toks)):  # 最短的：splashy_plunge 是"深潜强化"那个选项，splashy 才是 NPC
        if EVENT_NPC + "_".join(toks[:i]) in loc:
            return loc[EVENT_NPC + "_".join(toks[:i])]
    tails = (suffix, "_".join(toks[1:]))
    for k in loc:
        if k.startswith(EVENT_NPC):
            for t in tails:
                if k.endswith("_" + t) and EVENT_NPC + k[len(EVENT_NPC):-len(t) - 1] in loc:
                    return loc[EVENT_NPC + k[len(EVENT_NPC):-len(t) - 1]]
    return None


def texture_src(tex):
    """AbilityTextureName → VPK 里的图：file://{images}/xxx.png 或 .svg；item_dark_carnival_game_mode/xxx 是物品图"""
    if tex.startswith("file://{images}/"):
        path = "panorama/images/" + tex[len("file://{images}/"):]
        if path.endswith(".svg"):
            return path[:-4] + ".vsvg_c"
        return re.sub(r"\.png$", "", path) + "_png.vtex_c"
    tex = tex[len("item_"):] if tex.startswith("item_") else tex
    return f"panorama/images/items/{tex}_png.vtex_c"


def eldritch_lines(mod, loc, where):
    """邪异强化：普通档是基础值，往上每档再加一次（游戏规则里写的"per rarity above common"）。
    说明 "敏捷：-{d:MODIFIER_PROPERTY_STATS_AGILITY_BONUS}" → 名字"敏捷"，符号照说明写，数值取绝对值"""
    tpl = loc.get(f"darkcarnival_eldritch_{where}_description") or ""
    text = re.sub(r"<[^>]+>", "", tpl)
    m = re.match(r"\s*([^：:]+)[：:]\s*([+-]?)\{[ds]:(\w+)\}(%?)", text)
    if not m:
        raise ValueError(f"邪异 {where} 的说明认不出来：{tpl!r}")
    label, sign, key, pct = m.groups()
    base = {**mod.get("m_mapModifierFunctions", {}),
            **{k.split("_", 1)[1]: v for k, v in mod.get("m_mapGameModeAttributes", {}).items()}}
    per = {**mod.get("m_mapModifierFunctionsPerRarity", {}),
           **{k.split("_", 1)[1]: v for k, v in mod.get("m_mapGameModeAttributesPerRarity", {}).items()}}
    if key not in base:
        raise ValueError(f"邪异 {where} 没有 {key} 的数值")
    vals = [abs(base[key] + per.get(key, 0) * i) for i in range(4)]
    line = {"label": label.strip(), "tiers": [sign + num(f"{v:.2f}") for v in vals]}
    if pct:
        line["pct"] = True
    return [line]


def write_icons(game, jobs, img_dir):
    """(VPK 里的图, ui/img 下的位置) → 写文件。技能图标 128×128 缩成 64；.vsvg_c 里面就是 SVG 原文，直接存。
    abilities、augments 两个目录里这次没写到的旧图删掉"""
    written, missing = set(), []
    for src, rel in jobs:
        dst = img_dir / rel
        if src not in game.vpk:
            missing.append(src)
            continue
        raw = game.vpk.read(src)
        if src.endswith(".vsvg_c"):
            i, j = raw.find(b"<svg"), raw.rfind(b"</svg>")
            if i < 0 or j < 0:
                missing.append(src)
                continue
            data = bytes(raw[i:j + 6])
        else:
            data = vtex.to_png(raw, shrink_from=128)
        dst.parent.mkdir(parents=True, exist_ok=True)
        if not dst.exists() or dst.read_bytes() != data:
            dst.write_bytes(data)
        written.add(dst)
    for sub in ("abilities", "augments"):
        for old in (img_dir / sub).glob("*.*"):
            if old not in written:
                old.unlink()
    return len(written), missing


def export_augments(game, loc, defs, heroes, mode, img_dir):
    """→ (augments.json 的内容, 打印用的说明行)"""
    affixes = {k: v for k, v in game.kv("scripts/npc/npc_items_affixes.txt").items() if isinstance(v, dict)}
    relic_affixes = {k: v for k, v in game.kv("scripts/npc/npc_items_souvenir_affixes.txt").items() if isinstance(v, dict)}
    event_affixes = {k: v for k, v in game.kv("scripts/npc/npc_items_affixes_event_npcs.txt").items() if isinstance(v, dict)}
    abil_custom = {k: v for k, v in game.kv("scripts/npc/npc_abilities_custom.txt").items() if isinstance(v, dict)}
    mods = game.vdata("scripts/dark_carnival_game_mode_modifiers.vdata_c")
    unlabeled, icons, report = [], [], []

    # ---- 英雄技能强化：按技能归到英雄，技能按技能栏的顺序
    slots = hero_slots(game, heroes)
    owner = {}
    for hero, abs_ in slots.items():
        for ab in abs_:
            owner.setdefault(ab, hero)
    by_ability, items, eldritch = {}, [], []
    for aid, a in affixes.items():
        pool = a.get("AffixPool")
        values = a.get("AbilityValues") or {}
        entry = {"id": aid}
        if pool in HERO_POOLS:
            if a.get("AffixSupportAbility"):
                # 森海飞霞爆栗出击有一条"增幅器"：同一件物品上这个技能的强化威力提升
                ab = a["AffixSupportAbility"]
                entry["lines"] = [{"label": "强化增幅", "pct": True, "tiers": tiers(v, aid)} for v in values.values()]
                entry["note"] = f"只增幅同一件物品上{ability_name(ab, loc)}的强化"
            else:
                ab = next(iter(values))
                entry["lines"] = value_lines(values, ab, loc, unlabeled, aid)
            if HERO_POOLS[pool]:
                entry["pool"] = HERO_POOLS[pool]
            if a.get("AffixDropDisabled") == "1":
                entry["noDrop"] = True
            by_ability.setdefault(ab, []).append(entry)
        elif pool == "Item":
            name = loc.get(f"dota_tooltip_ability_{aid}") or aid
            lines = []
            for k, v in values.items():
                lab = value_label(aid, k, loc) or (name, f"%{k}%%%" in (loc.get(f"dota_tooltip_ability_{aid}_description") or ""))
                line = {"label": lab[0], "tiers": tiers(v, f"{aid}.{k}")}
                if lab[1]:
                    line["pct"] = True
                lines.append(line)
            entry.update(name=name, lines=lines)
            desc = loc.get(f"dota_tooltip_ability_{aid}_description")
            if desc:
                entry["desc"] = fill_desc(desc, values, loc)
            if a.get("AbilityGoldCost"):
                entry["cost"] = [int(x) for x in a["AbilityGoldCost"].split()]
            if a.get("AffixDropDisabled") == "1":
                entry["noDrop"] = True
            if a.get("AbilityTextureName"):
                rel = f"augments/{aid[len(AFFIX):]}.png"
                entry["icon"] = rel
                icons.append((texture_src(a["AbilityTextureName"]), rel))
            items.append(entry)
        elif pool == "Eldritch":
            where = a["EldritchModifier"]
            entry["lines"] = eldritch_lines(mods[where], loc, where)
            eldritch.append(entry)
        else:
            report.append(f"没认出来的强化池 {pool}：{aid}")

    hero_out, no_hero = {}, []
    for ab in by_ability:
        if ab not in owner:
            no_hero.append(ab)
    for hero in heroes:
        abilities = []
        for ab in slots[hero]:
            if ab not in by_ability or owner[ab] != hero:
                continue
            tex = (abil_custom.get(ab) or {}).get("AbilityTextureName") or re.sub(r"_dc$", "", ab)
            rel = f"abilities/{ab}.png"
            icons.append((f"panorama/images/spellicons/{tex}_png.vtex_c", rel))
            abilities.append({"id": ab, "name": ability_name(ab, loc), "icon": rel, "augments": by_ability[ab]})
        hero_out[hero] = abilities

    # ---- 纪念品强化：挂在哪件纪念品上（AbilityValues 里 item_dark_carnival_relic_ 开头的那个）
    relics = {}
    for aid, a in relic_affixes.items():
        values = a.get("AbilityValues") or {}
        relic = next((t for t in values if t.startswith("item_dark_carnival_relic_")), None)
        if not relic:
            report.append(f"纪念品强化没找到纪念品：{aid}")
            continue
        r = relics.setdefault(relic, {"name": loc.get(f"dota_tooltip_ability_{relic}") or relic, "augments": []})
        r["augments"].append({"id": aid, "lines": value_lines(values, relic, loc, unlabeled, aid)})

    # ---- 奇遇强化：只有一档，直接用游戏里的说明
    events = []
    for aid, a in event_affixes.items():
        suffix = aid[len(AFFIX + "event_npc_"):]
        values = a.get("AbilityValues") or {}
        desc = loc.get(f"dota_tooltip_ability_{aid}_description") or ""
        entry = {"id": aid, "name": loc.get(f"dota_tooltip_ability_{aid}") or aid,
                 "lines": fill_desc(desc, values, loc).split("\n") if desc else []}
        npc = event_npc(suffix, loc)
        if npc:
            entry["npc"] = npc
        tex = a.get("AbilityTextureName") or a.get("TextureName")
        if tex:
            src = texture_src(tex)
            stem = re.sub(r"(_png\.vtex_c|\.vsvg_c)$", "", src.rsplit("/", 1)[1])
            rel = f"augments/{stem}" + (".svg" if src.endswith(".vsvg_c") else ".png")
            entry["icon"] = rel
            icons.append((src, rel))
        events.append(entry)

    # ---- 镶孔工具：升级、复制、提取、净化；哪几种会出现在限时特惠里
    offered = set()
    for key in ("m_LimitedTimeOfferAugmentUpgraders", "m_LimitedTimeOfferAugmentCleansers"):
        offered |= set((mode.get(key) or {}).get("m_vecItemNames", []))
    tools = []
    for tid in (t for t in defs if t.startswith("item_dark_carnival_socket_tool_")):
        d = defs[tid]
        entry = {"id": tid, "name": loc.get(f"dota_tooltip_ability_{tid}") or tid}
        desc = loc.get(f"dota_tooltip_ability_{tid}_description")
        if desc:
            entry["desc"] = fill_desc(desc, {}, loc)
        if tid in offered:
            entry["offer"] = True
        rel = f"augments/{tid[len('item_dark_carnival_'):]}.png"
        entry["icon"] = rel
        icons.append((texture_src(d.get("AbilityTextureName") or tid), rel))
        tools.append(entry)

    n_icons, no_icon = write_icons(game, list(dict.fromkeys(icons)), img_dir)
    # 图写不出来的，JSON 里也别指着它
    missing_rel = {rel for src, rel in icons if src in no_icon}
    for entry in [*items, *events, *tools, *(ab for abs_ in hero_out.values() for ab in abs_)]:
        if entry.get("icon") in missing_rel:
            del entry["icon"]

    level = mode.get("m_nAugmentEldritchStartingAscension")
    out = {
        "rarities": [{"name": loc.get(f"darkcarnival_itemrarity_{r}", r), "cost": c}
                     for r, c in zip(RARITIES, mode.get("m_vecDefaultAffixGoldCosts") or [None] * 4)],
        "heroes": hero_out,
        "souvenirs": relics,
        "items": items,
        "eldritch": {"from": loc.get(f"dota_darkcarnivalgamemode_ascensionname_{level}", str(level)), "list": eldritch},
        "events": events,
        "tools": tools,
    }
    n_hero = sum(len(ab["augments"]) for abs_ in hero_out.values() for ab in abs_)
    report.insert(0, f"强化：英雄技能 {n_hero}（{sum(len(a) for a in hero_out.values())} 个技能），纪念品 "
                     f"{sum(len(r['augments']) for r in relics.values())}（{len(relics)} 件），物品 {len(items)}，"
                     f"邪异 {len(eldritch)}，奇遇 {len(events)}，镶孔工具 {len(tools)}；图标 {n_icons} 张")
    if no_hero:
        report.append(f"技能没找到是哪个英雄的 {len(no_hero)} 个（没导出）：{no_hero}")
    if no_icon:
        report.append(f"找不到的图 {len(no_icon)} 张：{no_icon}")
    if unlabeled:
        report.append(f"数值没有中文名、用了原名的 {len(unlabeled)} 项：{unlabeled}")
    return out, report
