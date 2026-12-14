# GSI 里能看到的活动数据

2026-12-14 整理。数据来源：dota2-game-helper2 录下的 33 份**标准对局**录制（2026-11-25 ～ 12-12，
`%APPDATA%\dev.dota2helper2.app\records\`），以及 helper2 日志里被它跳过的对局。

活动的内部代号看起来是 **`dark_carnival`**（Midway 就是游乐场摊位区）。还没有完全确认它就是
Midway of Madness。

## 活动玩法本身：还没有数据

helper2 的日志显示，2026-12-07 ～ 12-11 玩过十几局这样的对局：

- `map.name`：`camp`
- `map.customgamename`：`...\dota 2 beta\game\dota_addons\dark_carnival`
- `map.matchid`：正常的比赛 ID（如 9135297538）

helper2 从 12-07 起只录标准地图，这些局都没有录下来。本项目的录制不跳过非标准地图，再玩一局就有数据了。

## 普通对局里的活动技能

每一局玩家视角的录制里都有三个季节技能（最早一份 11-25 就有），固定占 `ability6`～`ability8`：

| 技能栏 | `name` |
| --- | --- |
| `ability6` | `seasonal_dark_carnival_balloon` |
| `ability7` | `seasonal_dark_carnival_firework` |
| `ability8` | `seasonal_dark_carnival_pie` |

字段和普通技能一样（`level` 1、`passive` false、`ultimate` false），另外带充能：

- 每用一次：`charges` 减 1，`cooldown` 从 40 开始按秒倒数，冷却期间 `can_cast` 为 false
- `charge_cooldown` 一直是 0
- `charges` 的数值各局不同：11 月底 40～45，12-12 那局三个都是 10（`max_charges` 也是 10）。
  可能是账号里剩余的活动道具数量，**未确认**

回放 / 观战视角的录制没有 `abilities` 段，看不到这些技能。

## 小地图上的气球单位

放出的气球会出现在 `minimap` 里：

```json
{"xpos": -5264, "ypos": 5021, "image": "minimap_plaincircle", "team": 2, "yaw": 279,
 "unitname": "npc_dota_dark_carnival_balloon", "visionrange": 0}
```

- 每次成对出现，坐标和朝向会变（气球在飘）
- 抽看的样本（每局前几个）都是 `team: 2`，没有逐个核对
- 例：9105200626 那局从 4:48 到 11:58 都有

## 怎么复查

```powershell
# 列出一份录制里的所有字段
python tools/gsi_paths.py <录制.jsonl.gz>
# 只看活动录制独有的字段和取值（基准用同样是玩家视角的标准对局录制）
python tools/gsi_paths.py <活动录制>... --baseline <标准局录制>...
```
