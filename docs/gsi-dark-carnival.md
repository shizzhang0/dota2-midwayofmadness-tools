# GSI 里能看到的活动数据

活动的内部代号是 **`dark_carnival`**，本地 addon 自己的名字是 "Dark Carnival"（`resource\addon_english.txt` 的 `addon_game_name`）。
Midway 就是游乐场摊位区，但 addon 的文件里没有出现 Midway 字样，还没有完全确认它就是 Midway of Madness。

数据来源：

- 本项目开发初期录的两局活动对局（2026-12-14，都是半路失败）：
  - 9143131514：玛尔斯
  - 9143219889：水晶室女
- dota2-game-helper2 录的 33 份**标准对局**（2026-11-25 ～ 12-12，`%APPDATA%\dev.dota2helper2.app\records\`）

摸清之后程序就不再录制了（录制代码在 git 历史里的 `src-tauri/src/record.rs`），GSI 配置也收窄成
`provider`、`map`、`hero`、`items` 四段：覆盖层只用选的英雄和身上的物品。下面写到的 `player`、`abilities`、
`events`、`minimap` 等段现在都不收；要再查，得临时把 `gsicfg.rs` 的 data 段开回来、把录制加回来。

复查方法见文末。

## 活动玩法

四名玩家组队打 PvE，玩家在天辉（`player.team_name` = `radiant`），怪在夜魇（小地图里 `team: 3`）。

### 识别和状态

- `map.name` = `camp`，`map.customgamename` = `...\dota 2 beta\game\dota_addons\dark_carnival`，`map.matchid` 是正常的比赛 ID
- 状态顺序：`WAIT_FOR_PLAYERS_TO_LOAD` → `HERO_SELECTION`（-1:29）→ `STRATEGY_TIME`（-0:44）→ `GAME_IN_PROGRESS`（0:00）→ `POST_GAME`
- 自己选的英雄：`HERO_SELECTION` 里选定的那一刻 `hero` 段从只有 `id: 0` 变成带 `id`、`name`、`facet`（两局分别在 -1:03、-0:59），
  之后不变。血量、等级这些要到 `GAME_IN_PROGRESS` 英雄出生后才有。队友选了什么 GSI 不给
- **失败 = `POST_GAME` 且 `win_team` = `dire`**。两局分别在 27:57 和 17:59 结束，最后一包英雄都是死的
  - `radiant_score` 一直是 0，`dire_score` 两局分别是 42、23（像是全队阵亡次数，未确认）
  - 通关时是什么样子还没录到

### GSI 不给关卡进度

`map` 段没有任何新字段；`events` 里只有普通的 `chat_message` 和 `generic_event`，`generic_event` 的类型也只有
`CHAT_MESSAGE_HERO_KILL` / `ITEM_PURCHASE` / `STREAK_KILL` / `FIRSTBLOOD` / `NEW_PLAYER_REMINDER`。

关卡推进只能从 **小地图上出现了什么单位** 推断（`minimap.o#.unitname`，`tools/match_timeline.py` 按首次出现排好）。
**关卡顺序每局不同**：

| 9143131514（玛尔斯，27:57 失败） | 9143219889（水晶室女，17:59 失败） |
| --- | --- |
| 0:43 `cosmic_jelly`、`cosmic_horror`（同时最多 108 个） | 1:06 `clown_melee_creep`（+ `_medium`） |
| 2:00 `cosmic_roshan` | 2:21 `cosmic_roshan` |
| 3:22 `clown_melee_creep`、`ranged_clown` | 3:16 `ranged_clown` |
| 3:40–5:01 `escort_vip` + `escort_waypoints`（护送） | 3:33–4:44 `escort_vip` + `escort_waypoints`（护送） |
| 5:52 `nyx_assassin`；6:00 `zealot_mound` / `zealot_scarab` | 4:11 `elite_chest` |
| 8:31–10:55 `tidehunter_automaton` + `unit_tidehunter_anchor` | 5:36 `frog_melee_creep`、`frog_shaman`；5:49 `bonus_chicken` |
| 8:48 `frog_melee_creep` | 8:19–10:42 `tidehunter_automaton` + `unit_tidehunter_anchor` |
| 11:30–12:34 `ringmaster_unicycle` + `dc_unicycle_race_courier`（独轮车比赛） | 13:50–15:34 `cosmic_horror`、`cosmic_jelly`、`splitting_horror_medium/large` |
| 13:21–15:10 `submerge_frog`、`bubble_frog`；14:01 `bonus_chicken` | 16:26 `pie_catapult` |
| 15:56–17:35 `undead_ogre_seal`；16:13 `retrieval_object` | |
| 18:14 `frog_mystic`；18:35 `frog_melee_creep_medium` | |
| 20:37–23:02 `lich_automaton` + `lich_ice_spire` | |
| 26:41 `creature_primal_beast`；26:56 `ranged_clown_flamethrower`；26:58 `rescue_prison`、`channel_outpost` | |

（单位名省略了 `npc_dota_` / `npc_dota_dark_carnival_` 前缀。）

两局时间相近的：`cosmic_roshan`（2:00 / 2:21）、`ranged_clown`（3:22 / 3:16）、护送（3:40 / 3:33）、
`tidehunter_automaton`（8:31 / 8:19）。不同的是开局第一波（宇宙恐怖 / 小丑）和中后段的关卡。只有两局，规律还说不准。

友方的鬼屋 NPC（`team` 0 或 2），开局或打完某关后出现：`funhouse_event_npc_door_prize`、`_funhouse_shopkeeper`、
`_crumpy_souvenir`、`_tonko`、`_augment_tuner`、`_augment_smith`、`_bashy`，以及 `dark_carnival_shrine`（最多 8 个）。

### 阵亡和复活

`hero.alive` 能直接看出阵亡。阵亡那一刻 `hero.respawn_seconds` 只有三种值：

| `respawn_seconds` | 技能栏 | 计入 `player.deaths` | 实际 |
| --- | --- | --- | --- |
| `5` | ability0 换成 `dark_carnival_respawn` | 是 | 5 秒后复活 |
| `2147483646` | 不变 | 是 | **不会自己复活**：这一关打完才复活（7:20 → 7:32、10:38 → 10:42、15:24 → 15:28、22:43 → 23:03 都正好是那一关的怪从小地图消失的时候）；没打完就是这一局的最后一次阵亡 |
| `2` | 不变（或小游戏的技能） | **否** | 小游戏里死的，2 秒后复活 |

所以 `player.deaths` 比阵亡次数少（第一局 9 次死 8 次算数，第二局 8 次死 6 次算数），差的正好是小游戏里的。
什么时候给 5 秒复活、什么时候直接出局，还没看出规律（同一关里第一次死就出局、死两次还能复活的都有），可能是全队共用的复活次数，未确认。

小游戏期间四名玩家会被分到各自的阵营：小地图上英雄的 `team` 变成 6～9（第一局 24:40 前后：森海飞霞 6、玛尔斯 7、莉娜 8、裂魂人 9）。

两局的阵亡，按阵亡那一刻小地图上的夜魇单位对关卡：

| 局 | 时间 | 复活 | 当时的怪 |
| --- | --- | --- | --- |
| 9143131514 | 7:20 | 出局 | 宇宙恐怖 79 个 + `nyx_assassin` 3 个 |
| | 9:34、10:27 | 5 秒 | `tidehunter_automaton` + 青蛙 |
| | 17:17 | 5 秒 | 宇宙恐怖 64 个 + `undead_ogre_seal` 4 个 |
| | 19:23 | 5 秒 | `frog_mystic` + 青蛙 50 个 |
| | 22:17 | 5 秒 | `lich_automaton` + 冰塔 + 宇宙恐怖 |
| | 22:43 | 出局 | 同上（这一关第二次死） |
| | 24:56 | 2 秒 | 小游戏，没有怪（被缴械、眩晕后死） |
| | **27:29** | **出局** | 小丑 93 个 + 喷火小丑 4 个 + `creature_primal_beast` 2 个 + `rescue_prison`。28 秒后失败 |
| 9143219889 | 4:03 | 5 秒 | 小丑 34 个 + 远程小丑（护送那关） |
| | 9:04、9:38 | 5 秒 | `tidehunter_automaton` + 青蛙 |
| | 10:38 | 出局 | 同上（这一关第三次死） |
| | 12:25、12:48 | 2 秒 | 滚球小游戏，没有怪 |
| | 15:24 | 出局 | 宇宙恐怖 84 个 + 分裂恐怖 8 个 |
| | **16:58** | **出局** | 小丑 111 个 + `pie_catapult` 3 个。1 分钟后失败 |

两局的最后一次阵亡都是"出局"，之后 28 秒 / 1 分钟这一局就失败了。GSI 只给自己的英雄，
队友死没死看不到（队友的图标死了也还在小地图上），所以"全队阵亡 = 失败"只是推测。

### 技能栏

- 英雄技能是活动版，名字后面加 `_dc`：`mars_spear_dc`、`mars_gods_rebuke_dc`、`mars_bulwark_dc`、`mars_arena_of_blood_dc`、
  `crystal_maiden_frostbite_dc`、`crystal_maiden_brilliance_aura_dc`、`crystal_maiden_freezing_field_dc`
  （`crystal_maiden_crystal_nova`、`crystal_maiden_crystal_clone` 没有 `_dc`）
- 小游戏会**临时替换前几个技能栏**：
  - `unicycle_race_speed_boost`（ability0）+ `unicycle_race_slow_down`（ability1）：独轮车比赛期间
  - `dark_carnival_rolling_globe_mad_dash`（ability0）：滚球
  - `dark_carnival_respawn`（ability0）：阵亡且 5 秒复活时出现，见上一节
- 中立物品栏固定是 `item_dark_carnival_souvenir_activator`（中文"纪念品"，说明是"激活你所有可激活的纪念品"），
  整局字段都不变，看不出用没用过
- **纪念品本身 GSI 看不到**：纪念品是 `item_dark_carnival_relic_*` 一类（197 个，比如夺目之羽 = `relic_sun_beam`），
  装在"纪念品包"（`relic_satchel`）里，两局录制里一次 `relic` 都没出现过
- 水晶室女 13:12 多出来的 `crystal_maiden_crystal_clone` 是阿哈利姆魔晶给的（同一时刻 `hero.aghanims_shard` 变成 true），不是纪念品
- **技能栏位会移动**：水晶室女拿到 `crystal_maiden_crystal_clone` 后，后面的技能整体往后挪一格。按名字找，不要按栏位

活动的中文名都在本地的 `dota 2 beta\game\dota_addons\dark_carnival\resource\addon_schinese.txt`
（键是 `DOTA_Tooltip_Ability_<内部名>`），要把内部名翻成中文可以查这个文件。

## 普通对局里的活动技能

helper2 录的每一局玩家视角录制里都有三个季节技能（最早一份 11-25 就有），活动玩法里也有：

- `seasonal_dark_carnival_balloon`
- `seasonal_dark_carnival_firework`
- `seasonal_dark_carnival_pie`

栏位跟着英雄的技能数走（12-12 那局标准对局在 `ability6`～`8`，活动里的玛尔斯在 `ability4`～`6`）。
字段和普通技能一样（`level` 1、`passive` false、`ultimate` false），另外带充能：

- 每用一次：`charges` 减 1，`cooldown` 从 40 开始按秒倒数，冷却期间 `can_cast` 为 false
- `charge_cooldown` 一直是 0
- `charges` 的数值各局不同：11 月底 40～45，12-12 那局三个都是 10（`max_charges` 也是 10）。
  可能是账号里剩余的活动道具数量，**未确认**

回放 / 观战视角的录制没有 `abilities` 段，看不到这些技能。

### 小地图上的气球

放出的气球以 `npc_dota_dark_carnival_balloon` 出现在 `minimap` 里：

```json
{"xpos": -5264, "ypos": 5021, "image": "minimap_plaincircle", "team": 2, "yaw": 279,
 "unitname": "npc_dota_dark_carnival_balloon", "visionrange": 0}
```

每次成对出现，坐标和朝向会变（在飘）。抽看的样本（每局前几个）都是 `team: 2`，没有逐个核对。

## 怎么复查

```powershell
# 一局的过程：状态、阵亡、技能栏、小地图单位出场时间、事件类型
python tools/match_timeline.py <录制.jsonl.gz>
# 列出一份录制里的所有字段
python tools/gsi_paths.py <录制.jsonl.gz>
# 只看活动录制独有的字段和取值；基准要用同样是玩家视角的标准对局录制
python tools/gsi_paths.py <活动录制>... --baseline <标准局录制>... --limit 0
```
