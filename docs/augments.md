# 强化词条的数据

`ui/data/augments.json`，`tools/export_pools.py` 导完池子顺带导出（代码在 `tools/export_augments.py`），全部来自本机游戏文件。
游戏更新后重跑 `python tools/export_pools.py`，两份 JSON 和图标一起更新。

图标解到 `ui/img/abilities`（英雄技能，128×128 的缩成 64）、`ui/img/augments`（物品强化、奇遇、镶孔工具；
有几个奇遇图标游戏里是 SVG，原样存成 `.svg`）。目录里这次没写到的旧图会删掉。

## 从哪读的

| 文件 | 读什么 |
| --- | --- |
| `dark_carnival/scripts/npc/npc_items_affixes.txt` | 英雄技能强化（`AffixPool` 不写、`Shard`、`Scepter`）、物品强化（`Item`）、邪异（`Eldritch`） |
| `dark_carnival/scripts/npc/npc_items_souvenir_affixes.txt` | 纪念品强化 |
| `dark_carnival/scripts/npc/npc_items_affixes_event_npcs.txt` | 奇遇强化（活动里的 NPC 给的） |
| `dark_carnival/scripts/npc/npc_heroes_custom.txt`、`npc_abilities_custom.txt` | 活动换掉的技能（`xxx_dc`）、它们用哪个图标 |
| `pak01_dir.vpk` `scripts/npc/heroes/<英雄>.txt` | 技能栏（`Ability1`、`Ability2`…），技能归到哪个英雄、按什么顺序 |
| `pak01_dir.vpk` `scripts/dark_carnival_game_mode.vdata_c` | 四档加价 `m_vecDefaultAffixGoldCosts`、邪异从哪个难度开始 `m_nAugmentEldritchStartingAscension`、哪些镶孔工具在限时特惠里 |
| `pak01_dir.vpk` `scripts/dark_carnival_game_mode_modifiers.vdata_c` | 邪异强化的数值（`eldritch_augment_*`） |
| 本地化 | 技能名、数值名（技能说明里的 `dota_tooltip_ability_<技能>_<数值>`）、四档的名字、奇遇和工具的说明 |

## 怎么读的

- **四档**：普通、罕见、稀有、传说（游戏里的底色是绿、蓝、紫、金），每项数值写成 `"8 12 16 20"`。某档是 0 就是这档没有这项，页面上画"—"。
  纪念品强化大多只有稀有、传说两档。
- **更高稀有度（游戏里一共定义 7 档 + 邪异）**：在 `scripts/dark_carnival_game_mode_item_rarity.vdata_c` 与 Panorama 样式 `dota_hud_dark_carnival_augment_details.vcss_c` 中，前 4 档之外还定义了：

  | 等级 | 英文 | 中文 | ID | 官方色值 |
  | --- | --- | --- | ---: | --- |
  | `Lv.5` (`[5, 6)`) | Ancient | 远古 | `8` | `#ff8f3d`（橙） |
  | `Lv.6` (`[6, 7)`) | Divine | 神圣 | `9` | `#6ff2ff`（青） |
  | `Lv.7+` (`[7, 1000)`) | Immortal | 不朽 | `10` | `#c48bff`（亮紫） |

  通过「强化升级工具」（`item_dark_carnival_socket_tool_upgrade`）等机制可继续往上升（本机实测 N5 战报中确实存在 `level=5` 远古强化）。
  但 `npc_items_affixes.txt` 与 `npc_items_souvenir_affixes.txt` 里的每一条强化都只有前 4 档静态数值（且 `MaxUpgradeLevel` 全为 `4`），`vdata_c` 与 Lua 脚本中也无 `Lv.5+` 缩放公式（数值由运行时 C++ 动态计算），因此页面只列有依据的前 4 档数值。
- **数值名**照技能说明里的，带"%"的是百分比。技能说明里没有的几项自己起名（游戏给强化读数的地方把它们写死成英文 `LEVELS:` / `COOLDOWN:`…）：
  额外技能等级、冷却时间减少、魔法消耗减少、充能恢复时间减少、施法距离、伤害、充能次数。
- **冷却、魔法消耗、充能恢复时间按百分比减**：游戏文件没写单位。按秒说不通：森海飞霞爆栗出击冷却 19 / 16 / 13 / 10 秒，
  冷却强化传说档是 20；游戏里读强化数值的地方也有 `affix_percent_reduction` 这个名字。
- **成对的数值不重复列**：没有数值名、但同一条里有数值完全一样、有名字的（起点 / 终点半径、两个名字指同一件事这种），只列有名字的那项。
  剩下没名字的在 `LABEL_FIXES` 里自己起名（电光石火的末端宽度、幽灵船的炮弹波数、四件纪念品的几项）。
- **改两个技能的强化**（凯回音重斩和天隼冲击这种，几件纪念品顺带改英雄技能）：放在第一个技能（那件纪念品）下面，改另一个的那几项前面写上技能名。
- **神杖 / 魔晶**：`AffixPool` 是 `Scepter` / `Shard` 的，改的是神杖、魔晶带来的技能或效果。
- **不掉落**：`AffixDropDisabled` 是 1 的（凯回音重斩攻击次数、相邻增幅）。相邻增幅在商店配件的物品强化权重表里有。
- **加价**：商店里配件带强化，价格多这么多（游戏教程原话"会提高物品的售价"）。默认四档 250 / 500 / 800 / 1200，
  相邻增幅、强化增幅自己写了 `AbilityGoldCost`。
- **邪异**：普通档是基础值，往上每档再加一次（规则说明原文 "per rarity above common"）。
  数值名、正负号照游戏说明（"敏捷：-3"）。`m_nAugmentEldritchStartingAscension` 是 2，难度名"宫廷小丑"。
- **奇遇**：只有一档，照游戏说明一行一项。哪个 NPC 给的：强化名开头就是 NPC（`tonko_…` 憨包），
  不然找 NPC 选项里结尾一样的（`tiny_grow` 是肥仔的 `tubby_grow`，`glass_cannon` 是斯小达的 `bashy_glass_cannon`）。
- **镶孔工具**：活动物品里 `item_dark_carnival_socket_tool_*` 四件；升级、净化两件在限时特惠的强化工具池里。

## JSON

```jsonc
{
  "source": { ... },                     // 和 hero-pools.json 一样
  "rarities": [{ "name": "普通", "cost": 250 }, ...],   // 四档的名字、加价
  "heroes": {                            // 英雄 → 技能栏顺序，只列有强化的技能
    "npc_dota_hero_hoodwink": [
      { "id": "hoodwink_acorn_shot", "name": "爆栗出击", "icon": "abilities/hoodwink_acorn_shot.png",
        "augments": [
          { "id": "item_dark_carnival_affix_…",
            "lines": [{ "label": "冷却时间减少", "pct": true, "tiers": ["8", "12", "16", "20"] }, ...],
            "pool": "scepter",           // 可选：scepter / shard
            "noDrop": true,              // 可选
            "note": "…" }                // 可选：森海飞霞的"强化增幅"只增幅同一件物品上爆栗出击的强化
        ] }
    ]
  },
  "souvenirs": { "item_dark_carnival_relic_…": { "name": "…", "augments": [{ "id", "lines" }] } },
  "items":    [{ "id", "name", "icon", "lines", "desc", "cost"?, "noDrop"? }],   // 物品强化
  "eldritch": { "from": "宫廷小丑", "list": [{ "id", "lines" }] },
  "events":   [{ "id", "name", "npc", "icon", "lines": ["+25% 最大生命值", "-15 移动速度"] }],
  "tools":    [{ "id", "name", "desc", "icon", "offer"? }]
}
```

## 页面

桌面端"强化词条"页（`ui/js/augments.js`，`desk.js` 管选英雄、搜索、记住看的哪一类）：

- 上面一排除了选英雄、搜索，还有六类：英雄技能、纪念品、物品、邪异、奇遇、镶孔工具。不写条数（分类、英雄、NPC 后面都不写）。
- 英雄技能、纪念品跟着选的英雄走；别的几类不分英雄，选英雄的按钮变淡。
- 一个技能（一件纪念品）一张卡，卡片按窗口宽度排成几栏；卡片标题行右边是四档的名字，下面一条强化一块，一项数值一行。
- 全部英雄时按英雄分段（点英雄换成只看它）；纪念品分组和纪念品页一样（主池 / 弹性池，或专属 / 通用，专属的图标右下角是哪个英雄）。
- 物品、奇遇、镶孔工具卡片少，按格子排（宽窗口一排放得下）；奇遇一个 NPC 一张卡，卡片窄一些。同一个 NPC 同名的几条合成一条：斯小拉的深潜、浅溅各 6 种（加哪项属性、减哪项），
  按加的那项分三行，"+30 力量  -20 敏捷 或 -20 智力"。
- 搜索：英雄名、技能名、纪念品名搜中了整张卡都列，不然只列数值名搜中的那几条；"神杖""魔晶""不掉落"也能搜。
