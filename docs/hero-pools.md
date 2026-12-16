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

达贡 2～5、死灵书 2～3 这种升级配方，游戏把另一张卷轴写在配件里（`item_dagon_4;item_recipe_dagon`），
导出时这张卷轴不算配件，价格加到卷轴钱上。

`.vdata_c` 是 Source 2 编译过的 KV3 二进制，格式写在 `tools/gamedata/kv3.py` 开头。
VPK 和 KV1 文本的读法在同目录的 `vpk.py`、`kv1.py`。

## 图标

同一个脚本顺带把图标解成 PNG（特惠角标是 SVG）放进 `ui/img/`，JSON 里有图标的物品、英雄标 `"icon": true`：

| 图标 | 来源 | 存成 |
| --- | --- | --- |
| 物品、古董 | VPK `panorama/images/items/<AbilityTextureName 去掉 item_>_png.vtex_c`，88×64 | `ui/img/items/<物品名>.png` |
| 纪念品 | 同上，活动物品在 `items/dark_carnival_game_mode/` 下，128×128，缩成 64×64；有几个借用技能图标（`file://{images}/spellicons/…`） | `ui/img/items/<纪念品名>.png` |
| 英雄头像 | VPK `panorama/images/heroes/<英雄>_png.vtex_c`，128×72 | `ui/img/heroes/<英雄>.png` |
| 配方卷轴 | VPK `panorama/images/items/recipe_png.vtex_c`，88×64 | `ui/img/recipe.png` |
| 限时特惠角标 | VPK `panorama/images/events/dark_carnival/pve/icons/upgrade_icons/extra_limited_offer.vsvg_c`（里面是 SVG 原文），取星形外框，中间的 + 换成 %，填红色 | `ui/img/offer.svg` |

`.vtex_c` 大多是 DXT5，而且编译时做了 YCoCg 转换（R/G 存色度、B 存缩放、A 存亮度），解完要转回 RGB，
不然颜色发绿发白。解法在 `tools/gamedata/vtex.py`。目录里这次没导出到的旧图会被删掉。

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

- 限时特惠可能刷出的物品 27 件（`m_LimitedTimeOfferItems`）。其中 17 件（闪烁匕首、辉耀、洞察烟斗等）不在任何英雄自己的装备池里。
  商店每次只有 1 个限时特惠格子（`m_nNumLimitedTimeOffers`），先按 `m_mapLimitedTimeSlotTypeToWeight` 抽类型
  （物品 63、魔晶 15、纪念品 13、两种镶嵌工具各 5），是物品时才从这 27 件里抽；价格最多是当前金钱的 150%，
  第 4 轮起至少 1200 金。文件里写的折扣是 20%（`m_flLimitedTimeOfferPriceDiscount`），
  但刷到什么、实际多少钱每次不一样，界面上不写价格。另有 `m_flLimitedTimeOfferSouvenirChance` 40、
  `m_flLimitedTimeOfferShardChance` 20 两个字段和上面的权重对不上，光看文件判断不了哪个生效。
- 专属替换（`m_mapLimitedTimeOfferUpgrades`）：限时特惠里的原力法杖 → 原力鞋（11 个英雄）、以太透镜 → 望远镜（13 个）、
  闪烁匕首 → 秘奥闪光（2 个）或盛势闪光（1 个）。
- 每个英雄的装备池都有阿哈利姆神杖、黑皇杖、阿哈利姆魔晶；古董池都有法术棱镜和极。
- 所有英雄合起来：装备 38 件、古董 25 件、纪念品 184 个。

### 配方中间件是推算的

游戏文件里没有"中阶装备"这个分类，只有配方。把英雄的装备池、古董池和特惠升级按配方一层层展开，
展开出来、自己也有配方的就算中间件（比如水晶室女的奥术鞋、慧光、达贡 1～4、死灵书 1～3）。
没有配方的基础配件不列。

用两局录制核对过：玛尔斯买过的 12 件、水晶室女买过的 8 件，全部是固定池、中间件或者它们的基础配件。

活动的商店规则也在 `dark_carnival_game_mode.vdata_c` 里（每次刷 3 件、能凑成配方的加权、古董权重 0.1 等），
说明商店会按配方推配件，但具体怎么抽还没研究。

## 覆盖层怎么筛

覆盖层只在迷乱奇境里（`map.customgamename` 以 `dark_carnival` 结尾）显示；`hero.name` 是活动英雄时面板列出它的池子。
逻辑在 `ui/js/pooldata.js` 的 `buildTree`：

- **身上有什么**：GSI `items` 段的 `slot0`～`slot8`（物品栏和背包）、`stash0`～`stash5`（储藏处）。
  中立槽（`neutral0` 固定是纪念品激活器）、TP 槽不算。纪念品 GSI 里看不到。
- **合成路径**：从目标往下拆配方，身上有这件就标成已有、不再往下拆；没有就继续拆它的配方。
  几条配方取已有部分最值钱的那条（每条也都单独拆一遍，画"或"用）。
  同一件东西在一棵树里只能用一次（要两件同样的配件、身上只有一件时只标一件），不同目标之间互不影响。
- **内容**：不分页，两栏：一栏从上往下两组格子（古董、装备），另一栏是选中那件的配方，两组共用一个选中项。组标题不写件数。
  配方那栏在格子外侧、朝屏幕中间：面板在小图标右边就放右边，在左边就放左边；格子往下滚时配方停在顶上。
  面板宽 771px（格子 450 + 配方 290），高度只看格子：1920×1080、1366×768 下最多的水晶室女也是 604px，不用滚。
  古董组 = 本英雄的 `m_Antiques` + 是古董的那些"额外的"，装备组 = `m_Items` + 其余"额外的"。额外的有两种：
  - 中间件（推算，见上），比如臂甲、仙灵饰品、基恩镜片、加速护符是古董；
  - 只能从限时特惠格子换出来的：`offerUpgrades` 换成的东西不在本英雄池子里时（原力鞋：斧王等 11 个英雄；望远镜：13 个；
    盛势闪光：朗戈；秘奥闪光：电炎绝手、剧毒术士），点开时图片右上角挂一个折扣角标（红底星形写 %），鼠标移上去写是哪件换的（"抽到原力法杖时换成这件"）。
  是不是古董看物品定义里的 `IsAntique`（导出成 `antique: true`）。
- **配方**：和游戏商店一样只画一层：直接配件，同样的几件并成一格写 ×2，要卷轴的再加一格卷轴（图标是 VPK 里的 `recipe_png`）。
  还能再拆的配件平时不标，鼠标移上去发亮，点一下钻进去，上面的路径点回去；换选中的那件就回到第一层，身上物品变了停在原来那层。
  已经有的也照样画配方（看它怎么配）：这件标绿打勾，下面的配件不再按有没有标绿、变灰；配方里已经有的配件也能点进去。
  有几种配法时，几种都要的配件照常画，不一样的部分画成一个框，中间写"或"；已有配件最多的那种排第一、标绿（一件都没有就不标）。
  游戏文件里有几种配法的只有 4 件：动力鞋、臂甲、极、三叉戟。
  限时特惠的公共池不放：它是全英雄共用的，不是本英雄的东西，在桌面端看；只放本英雄会换成的专属版本（见上）。
  纪念品不放：选纪念品时游戏自己会显示效果。
  名字里的"（活动版）"不写（宽容之靴、静谧之鞋）：一个英雄的格子和配方里只会有其中一个版本，不会重名；桌面端两个版本都列，那边照游戏文件写。
- **格子**：每组里池子里的和中间件混在一起，按价格从高到低，贵的成品在前、便宜的中间件在后（同价的按游戏文件里的顺序）；买了东西位置也不跳。
  已合成的绿框打勾，已有一部分配件的角上有绿点。
  记住上次选的那件；没选过（或换了英雄）时在池子里的成品（不含中间件、特惠换出来的）里选已有部分最值钱的那件。
- **详情**：配方下面"能合成"列出格子里哪些东西用得到正在看的那件：池子里的、特惠换出来的、中间件都算，
  往下所有层、所有配法里出现过就算。直接用它合成的排前面，其余的排后面，各自按格子顺序（价格从高到低）。
  基础物品点不进去，所以最长也就 7 件（天穹守望者、森海飞霞的坚韧球），图标加名字两行放得下。

商店每次刷哪几件 GSI 看不到，所以覆盖层只标"你已经有什么、还要什么"，不说"该买刷出来的哪件"。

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
