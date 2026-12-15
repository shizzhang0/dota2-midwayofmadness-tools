# 英雄池子的数据

桌面端「英雄查询」用的是 `ui/data/hero-pools.json`，由 `tools/export_pools.py` 从本机游戏文件导出，跟着程序一起打包。
游戏更新后重新跑一遍、提交新的 JSON。JSON 里记着导出时的 Dota 版本（`steam.inf` 的 ClientVersion），界面底部会显示。

## 数据从哪来

| 内容 | 文件 |
| --- | --- |
| 每个英雄的装备池、古董池、纪念品主池和弹性池 | `game/dota/pak01_dir.vpk` 里的 `scripts/dark_carnival_game_mode_item_pool.vdata_c` |
| 公共特惠池、按英雄的特惠升级、折扣、起始复活次数 | 同上，`scripts/dark_carnival_game_mode.vdata_c`（定义名 `dark_carnival_act2`） |
| 本体物品和配方 | 同上，`scripts/npc/items.txt` |
| 英雄主属性 | 同上，`scripts/npc/heroes/<英雄>.txt` |
| 中文名 | 同上，`resource/localization/` 下的 `abilities_schinese.txt`、`dota_schinese.txt`、`dark_carnival_game_mode_schinese.txt` |
| 活动物品、古董和配方（覆盖本体的同名定义） | `game/dota_addons/dark_carnival/scripts/npc/npc_items_custom.txt` |
| 纪念品的数值 | `game/dota_addons/dark_carnival/scripts/npc/npc_items_relics.txt` |
| 活动物品、纪念品的中文名和描述 | `game/dota_addons/dark_carnival/resource/addon_schinese.txt` |

`.vdata_c` 是 Source 2 编译过的 KV3 二进制，格式写在 `tools/gamedata/kv3.py` 开头。
VPK 和 KV1 文本的读法在同目录的 `vpk.py`、`kv1.py`。

## 每个英雄有什么

| JSON 字段 | 游戏文件里的字段 | 界面 |
| --- | --- | --- |
| `items` | `m_Items`（11～20 件） | 本英雄装备池 |
| `antiques` | `m_Antiques`（11～16 件） | 古董池，带配方、属性加成、效果 |
| `intermediates` | 推算，见下 | 配方中间件 |
| `offerUpgrades` | `m_mapLimitedTimeOfferUpgrades` | 特惠池里标"本英雄升级成…" |
| `souvenirs` / `flexSouvenirs` | `m_Souvenirs`（16 个）/ `m_FlexSouvenirPool`（15～19 个） | 纪念品主池 / 弹性池 |
| `exclusiveSouvenirs` | 推算：只出现在这一个英雄池子里的 | 标"专属"（每个英雄 4 个，祈求者 5 个） |

全部英雄共用的：

- 公共特惠池 27 件（`m_LimitedTimeOfferItems`），8 折。其中 17 件（闪烁匕首、辉耀、洞察烟斗等）不在任何英雄自己的装备池里。
- 特惠升级：原力法杖 → 原力鞋（11 个英雄）、以太透镜 → 望远镜（13 个）、闪烁匕首 → 秘奥闪光（2 个）或盛势闪光（1 个）。
- 每个英雄的装备池都有阿哈利姆神杖、黑皇杖、阿哈利姆魔晶；古董池都有法术棱镜和极。
- 所有英雄合起来：装备 38 件、古董 25 件、纪念品 184 个。

### 配方中间件是推算的

游戏文件里没有"中阶装备"这个分类，只有配方。把英雄的装备池、古董池和特惠升级按配方一层层展开，
展开出来、自己也有配方的就算中间件（比如水晶室女的奥术鞋、慧光、达贡 1～4、死灵书 1～3）。
没有配方的基础配件不列。

用两局录制核对过：玛尔斯买过的 12 件、水晶室女买过的 8 件，全部是固定池、中间件或者它们的基础配件。

活动的商店规则也在 `dark_carnival_game_mode.vdata_c` 里（每次刷 3 件、能凑成配方的加权、古董权重 0.1 等），
说明商店会按配方推配件，但具体怎么抽还没研究。

## 和 midwaymadness.org 的差别

网站和本机游戏文件是同一个版本（7.42a），差别在算法，不在新旧：

- 古董：25 件里 21 件"哪些英雄能刷到"完全一致。原力鞋、浩劫巨锤、恶牛角、坎德这 4 件，网站都比游戏文件多算了一些英雄，
  没有少算的。原力鞋多出来的英雄大多是靠特惠升级拿到的。
- 装备：网站把配件、中阶装备都算进"本英雄常规装备池"（水晶室女 37 件，游戏文件里是 15 件）。
  另外网站把蝴蝶、撒旦、斯嘉蒂之眼、黯灭、瑞斯图尔的奉献等标成全英雄通用，游戏文件里推不出来。

本工具只用游戏文件：直接写着的照搬，推算的（中间件、专属）单独标出来。

## 已知问题

- 纪念品「奥林匹斯护手」（`item_dark_carnival_relic_lightning_hands`）的描述引用了一个不存在的数值名（游戏文本本身写错了），界面上显示为 `?`。
- 普通 Dota 物品（散华、黑皇杖这些）没有带描述，只有古董和纪念品带。
