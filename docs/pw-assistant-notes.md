# 完美电竞助手（迷乱奇境）借鉴点分析

本文记录对本机安装的**完美电竞助手**（`PerfectWorldEsports` `v0.1.64`，构建日期 `2026-12-24`，数据目录 `%LOCALAPPDATA%\PerfectWorldEsports.NativePreview`）的只读分析结论，并结合本项目（`dota2-midwayofmadness-tools`）现状整理出可借鉴的设计与实现思路。

> 说明：完美电竞助手基于 PogPog 框架定制，外层为原生宿主 + WebView2，内层为 Electron 45.8.2 服务（约 385 MB）。以下只提取适合本项目 **Tauri 2 + Rust + 原生 HTML/JS** 轻量架构的思路。

---

## 优先级总览

| 优先级 | 借鉴点 | 对应本项目模块 | 收益 | 改造成本 |
| --- | --- | --- | --- | --- |
| P0 | 英雄 / 装备俗称与简称别名搜索 | `ui/` 搜索逻辑 + 数据导出 | 高：显著改善查英雄、查装备体验 | 低 |
| P0 | 独立穿透悬浮 `ItemTip` 窗口 + 滚轮转发 | `src-tauri/` + `ui/overlay.html` | 高：解决窄覆盖层看长说明被裁剪的问题 | 中 |
| P1 | Steam `appcache/httpcache` `.meta.bz2`（zstd+protobuf+VBKV）战报缓存 | `src-tauri/src/clears.rs`（**已本机实测可行**） | 高：可直接提取通关状态、难度、装备、纪念品、强化词条 | 中 |
| P1 | GSI 环境检测（`-gamestateintegration` 启动参数）+ 一键启动 | `src-tauri/src/gsicfg.rs`、`foreground.rs` | 中高：降低首次配置与启动摩擦 | 低 |
| P2 | 金币跳变启发式回合估算 + Boss 后自动切页 | `src-tauri/src/gsi.rs` + 覆盖层 | 中：无需读取小地图即可大致判断阶段 | 低 |
| P2 | 基于高难通关样本的动态出装推荐 + 手动纪念品书签 | `ui/` 覆盖层与百科 | 中：弥补“有数据但不知道怎么配”的上手门槛 | 中高 |
| P3 | `DotaChoiceTrace` 式按需 GSI 采样调试开关 | 开发期排错工具 | 低～中：方便大版本更新后排查新字段 | 低 |
| 暂不建议 | 内置录屏回放（`pogpog.recorder`） | — | 与本项目轻量定位不符，体量与复杂度过高 | 高 |

---

## 一、P0：低成本高收益的体验升级

### 1. 英雄与装备俗称 / 英文简称别名表

完美电竞助手在前端单独维护了一张别名映射表（`dota-search-*.js`），把国服玩家常用的俗称、缩写、英文原名和旧名全部放进检索串，不需要引入复杂的拼音库或模糊搜索依赖。

典型样例：

```text
legion_commander: 军团 LC Legion
hoodwink:         松鼠 小松鼠 HW
muerta:           奶绿 女枪 枪妈 MU
kez:              鸟人 鸟武士 KZ
largo:            青蛙 蛙哥
snapfire:         老奶奶 奶奶 龙奶奶 Snap
mirana:           白虎 月之女祭司 POTM Mir
lina:             火女 秀逗魔导士 Slayer
crystal_maiden:   冰女 CM 冰妹
sniper:           火枪 矮人火枪手 矮子 Snip
shredder:         花母鸡 伐木 Timbersaw Timber
void_spirit:      紫猫 VS
invoker:          卡尔 召唤师 INV Invo Voker Carl Kael
arc_warden:       电狗 天穹 AW Arc
dazzle:           暗牧 暗影牧师 牧师 DZ SP
spirit_breaker:   白牛 SB Bara 巴拉森
dawnbreaker:      大锤 锤妹 破晓 DB Dawn

greater_crit:     大炮 大暴击 大暴 代达罗斯 Daedalus Buriza
lesser_crit:      小炮 小暴击 小暴 水晶剑 Crystalys
black_king_bar:   BKB 黑皇 魔免棒
monkey_king_bar:  MKB 金箍棒
ultimate_scepter: A杖 蓝杖 A棒 Aghs Aghanim AghanimsScepter
blink:            跳刀 跳匕 BlinkDagger
arcane_blink:     智力跳 蓝跳
swift_blink:      敏捷跳 绿跳
```

**在本项目的落地建议**：
- 在 `ui/` 增加一份轻量的静态别名表（覆盖 31 个活动英雄 + 常见装备/古董），搜索时同步匹配官方中文名、内部 ID 和别名串。
- 可顺带保留常见错别字（例如对方甚至录入了 `卡尓`）。

### 2. 独立穿透 `ItemTip` 悬浮窗 + 滚轮转发

完美电竞助手没有把物品详情塞进窄小的浮层卡片里，而是单独创建了 `DotaItemTip` 悬浮窗：

- **窗口属性**：无边框、透明、`focusable: false`、`skipTaskbar: true`、`alwaysOnTop`、`setIgnoreMouseEvents(true)`（完全穿透，不抢焦点）。
- **防抖与生命周期**：鼠标悬停物品 **140ms** 后才请求主进程定位并显示；鼠标移出/点击/滚动时立刻隐藏；空闲 **6s** 后销毁窗口释放资源。
- **长文本滚动**：因为 tip 窗本身鼠标穿透，悬停源卡片监听 `wheel` 事件，把 `deltaY` 转发给主进程滚动 tip 内容（`e.preventDefault()`）。

**在本项目的落地建议**：
- 对覆盖层而言非常实用：物品/古董/强化说明较长时，不必把主面板拉得很宽，也不会挡住配件列表。
- Tauri 2 下可复用现有覆盖层窗口，或者按需维护一个独立 `item-tip` 无焦点透明子窗，配合 `IgnoreCursorEvents` 与 IPC 转发滚轮即可。

---

## 二、P1：数据源与环境集成

### 3. 读取 Steam `appcache/httpcache` 中的迷乱奇境战报缓存（已本机实测可行）

虽然完美电竞助手 UI 上「活动战绩」还标着“即将推出”，但主进程已实现 `DotaReportArchive`。经本机实测，**这条路径完全真实可用**：

- **扫描路径**：注册表 `HKCU\Software\Valve\Steam` 的 `SteamPath` → `<SteamPath>\appcache\httpcache`。
- **真实封装格式**（比后缀名更特别）：
  1. 文件头 8 KB 内含 URL 路径 `/570/<matchid>_<salt>.meta.bz2`；
  2. 近期对局的响应体实际上是 **zstd 压缩**（魔数 `28 b5 2f fd`），较早的旧缓存仍为 `BZh`（bzip2）；
  3. 解压后是标准 Dota 2 比赛元数据 protobuf：字段 `2`（wire tag `16`）为 `match_id`、字段 `3`（wire tag `26`）为 `meta` 子消息、`meta` 内字段 `5`（wire tag `42`）即为 `VBKV` 二进制表；
  4. `VBKV` 跳过 8 字节头后根键为 `dark_carnival_event_metadata`，按类型递归读取（`0`=对象、`1`=UTF-8 C 字符串、`2`=int32LE、`3`=float32LE、`7`=uint64LE、`10`=int64LE、`11`=表结束）。
- **本机实测结果**（扫描 `10000` 个缓存文件）：
  - 共命中 `7` 个 Dota 2 `.meta.bz2` 缓存（近期 4 个为 zstd，早期 3 个为 bzip2）；
  - 其中 **`9166001584`** 与 **`9165628715`**（均于 `2026-12-25` 缓存）成功解出完整 `dark_carnival_event_metadata`！另外 2 个近期缓存（`9154780826`、`8987649931`）不含该字段，应为普通模式比赛。
  - 字段完整度极高：
    - 顶层：`event_name`、`won_game`、`first_form_victory`、`reached_aghanim`、`ascension_level`（`+1` 即难度 N?）、`rounds_played`、`game_time`、`accolade_list`；
    - `round_list`：全部 15 轮的 `encounter_name`、`stars_earned` / `max_stars`、`gold_earned`、`objective` / `objective_result` / `objective_event_npc` / `objective_rewards`、`player_gold`；
    - `player_list`（4 名玩家）：`kills`/`deaths`/`hero_damage`/`healing`/`creep_kills`/`captain_kills`/`elite_kills`/`boss_damage`/`damage_taken`/`gold_earned`/`tickets_earned`/`active_blessing_points`/`has_scepter`/`has_shard`、`ability_list`、`damage_list`（可解析英雄名 `npc_dota_hero_*`）、`healing_list`、`boss_damage_list`，以及 **`item_list`**——不仅含普通/古董装备和完整 **`affix_list`（强化词条名、等级、额外加成）**，还包含 **`souvenir: 1` 的全部终局纪念品**！
  - 注：两场实测样本均显示 `won=1`、`diff=N5`、`rounds=15`（`9166001584` 含风行/昆卡/神谕/光法及各自 2~3 件纪念品、13~20 条强化；`9165628715` 含神谕/剧毒/玛尔斯/风行及各自 1~3 件纪念品、9~19 条强化）。
- **索引与节流**：
  - 将已识别 `VBKV` 拷贝到自有目录并写入 `report-summaries.json`，以 `size:mtimeMs:ctimeMs:ino` 做增量校验；
  - 对局进行中降低扫描频率（每 `16` 个条目让出 `12ms`），空闲时提高速度（每 `64` 个条目让出 `1ms`），避免影响游戏帧率。

**在本项目的落地建议**：
- 因为 Steam 只会在玩家看过结算或客户端拉取过比赛元数据时写入 `httpcache`（且可能被 LRU 淘汰），它适合作为**补充数据源**，用于「本地战报历史 / 一键提取最近通关的英雄与纪念品」（用户核对后合并进 `clears.json`），而不是完全替代手动勾选。
- 若需自动区分 4 名玩家里哪一位是本机用户，下一步可再核对 `meta.1.2`（`CDOTAMatchMetadata.Team.Player`）中是否携带玩家 `account_id`，以及是否需要同时支持旧版 bzip2。
- 另外由于 Rust 端可直接使用轻量 `zstd` 与手写 protobuf varint + VBKV 解析，无需引入任何重型依赖，全程只读、不联网。

### 4. GSI 启动参数检查与一键启动

完美电竞助手在 `DotaForeground.cs` 和主进程启动逻辑里做了几件很省心的细节：

- **命令行检测**：通过 WMI 查询 `dota2.exe` 的 `CommandLine`，用正则 `(?:^|\s)"?-gamestateintegration"?(?:\s|$)` 判断本次运行是否真正带了 `-gamestateintegration`。如果没带且一直收不到 GSI 数据，可直接提示用户“需要从助手重启 Dota 2”或检查启动项，避免用户困惑。
- **一键启动 + 国服/国际服切换**：写入 CFG 后调用 `steam://run/570//-gamestateintegration -perfectworld/`（或去掉 `-perfectworld`）。
- **DPI 感知**：`SetThreadDpiAwarenessContext(-4)`（Per-Monitor V2），减少多屏不同缩放下窗口坐标错位。
- **安全写入 CFG**：先写随机 `.tmp` 文件再 `link`/`rename`，并在发现同名配置文件内容被改动时保留原文件，不暴力覆盖。
- **焦点保护**：处理覆盖层交互后，检查当前前台窗再决定是否 `SetForegroundWindow` 还原回 Dota 2。

**在本项目的落地建议**：
- 对照 `src-tauri/src/gsicfg.rs` 和 `src-tauri/src/foreground.rs`，优先补充“未带 `-gamestateintegration` 或超过 15s 无数据时的明确提示”以及 Per-Monitor DPI 检查。
- 如果用户经常忘记开 `-gamestateintegration`，可选提供“启动 Dota 2”按钮（记忆国服/国际服偏好）。

---

## 三、P2：覆盖层智能化

### 5. 启发式回合估算 + Boss 后自动切页

在 [docs/gsi-dark-carnival.md](file:///c:/workspace/develop/projects/timothy/dota2-midwayofmadness-tools/docs/gsi-dark-carnival.md) 中我们已确认：**GSI 不直接提供当前回合数**。完美电竞助手的做法不依赖 `minimap`，只靠 `map.clock_time`、`player.gold` 和 `items` 做了轻量估算（`applyRoundEstimate`）：

1. **初始回合**：若 `clock >= 150s`，取 `clamp(1 + floor(clock / 165), 1, 15)`，否则为 `1`。
2. **回合推进条件**（同时满足时 `round += 1`，上限 15）：
   - `round < 15`
   - 物品数量**未减少**（排除卖装备导致的金币跳涨）
   - 距上次推进时间 `≥ 45s`（第 5/10 轮杂耍表演阶段改为 `≥ 30s`）
   - 本次金币增量 `payout ≥ 450`（第 5/10 轮用 **6 秒滑动窗口**累计正向金币变化，遇到扣钱或卖物品则清空窗口）
3. **自动联动**：在开局（R0/R1）以及判断为 Boss 后（`4→5`、`9→10`）时，自动把浮层切到「纪念品」页，提醒玩家更新纪念品状态。

**在本项目的落地建议**：
- 即使不做自动切 Tab，也可以在覆盖层标题栏展示估算回合或阶段提示（需标注为“约 R?”避免误导）。
- 需要注意：若要启用该逻辑，需要把 `player.gold` 加回 `gsicfg.rs` 的订阅段（目前本项目只订阅 `provider`、`map`、`hero`、`items`）。
- 另外还可以结合本项目已有的**神秘洗牌助手**思考边界：目前 `TODO.md` 仍保留手动「洗牌」入口避免误触发，这是正确的，回合估算更适合做“弱提示”而不是自动触发视觉追踪。

### 6. 高难通关样本驱动的动态出装推荐 + 手动纪念品标记

完美电竞助手内置了 `midwaymadness.org/zh/leaderboard`（截至 `2026-12-11`）的高难样本：

- **疯魔（Insanity）**：30 个英雄、296 条英雄出场记录，权重 `1.5`
- **N5+**：31 个英雄、448 条英雄出场记录，权重 `1.0`
- 纪念品说明与关联数据约 186 条

其核心推荐算法（`getOverlayRecommendations`）非常干净，完全在前端本地计算：

1. **纪念品过滤**：因为 GSI 看不到纪念品，玩家可在「纪念品」Tab 点书签手动勾选当前局持有的纪念品；匹配失败时优雅降级为“仅匹配 X/Y 件纪念品”或“按英雄推荐”。
2. **背包重合度排序**：按当前背包/储藏处物品（含是否持有 A 杖 `hasScepter`）计算每套通关出装的：
   - 已拥有成品数（`complete`）
   - 已拥有散件数（`direct + loose`，区分已被当成材料的配件）
   - 已拥有二级子配件数（`nested`）
   - 纪念品命中优先级（`preferred`）
   - 并自动排除与已穿鞋子冲突的其他鞋类候选。
3. **加权投票与强化摘要**：对候选样本按权重累计每件装备的出现率（出场率/持有率），优先展示最匹配的一套出装（置顶“下件建议合成”的装备），并把该局的强化词条按频次汇总展示“首选强化”。

**在本项目的落地建议**：
- 本项目优势在于**全量游戏文件导出**（装备池、强化四档数值、完整配方），劣势是没有“社区高难常选什么”的参考维度。
- 可以在百科或覆盖层增加**可选的参考层**：把通关样本统计（出场率 / 常用搭配）做成独立 JSON（标注样本来源与截止日期），与本机导出的规则数据严格分离，避免污染 [docs/site-diff.md](file:///c:/workspace/develop/projects/timothy/dota2-midwayofmadness-tools/docs/site-diff.md) 的核对基线。
- 覆盖层里「手动标记本局已拿纪念品」也很契合本项目现有纪念品库，顺手就能在推荐或词条高亮中复用。

---

## 四、P3：工程细节与调试能力

### 7. 按需开启的 GSI 字段结构采样（`DotaChoiceTrace`）

完美电竞助手留了一个环境变量开关 `POGPOG_DOTA_CHOICE_TRACE=1`：平时关闭零开销；开启后每 5s 或状态变化时记录脱敏后的 GSI 结构快照（跳过 `auth`/`steamid`/`players` 等隐私字段），重点探测是否新增了候选/回合/商店/强化类字段，单次会话最长 3 小时。

**在本项目的落地建议**：
- 比临时改 `gsicfg.rs` 再提交代码更安全：如果以后活动更新想重测 GSI 是否开放了纪念品或关卡字段，可以保留一个显式 env 开关驱动的脱敏结构日志。

---

## 五、不建议照搬的部分

- **Electron + 原生宿主双壳架构**：安装包与运行时约 385 MB，远重于本项目 Tauri 2 方案。
- **内置录屏回放（`pogpog.recorder`）**：涉及 WASAPI loopback、HDR 校正、WebM 编码、10 GB 配额管理、崩溃重建与 WASM 抽帧，维护成本极高，且与“轻量查表与辅助工具”定位无关。
- **硬编码且脱离游戏更新的静态数据快照**：完美电竞助手把来自 `midwaymadness.org` 的样本直接打进 JS bundle（截至 `2026-12-11`），活动补丁改动后容易滞后；本项目坚持由 `tools/export_pools.py` 从本机游戏文件导出仍是更稳妥的路线。
- **远程安装统计/更新服务**：本项目保持纯本机离线、零遥测体验更好。

---

## 项目决策记录（2026-12-28）

- **已采纳**：P0 两项（英雄/装备俗称与英文简称别名表；覆盖层独立穿透 `ItemTip` + 滚轮转发，复用全屏 `overlay` 窗口避免多开 WebView2）。
- **暂不采纳**：
  - Steam `httpcache` 战报缓存导入（暂不需要）；
  - `-gamestateintegration` 启动参数检测与一键启动（项目已确认无需该参数）；
  - 启发式回合估算与 Boss 后自动切页（神秘洗牌维持手动触发，覆盖层无纪念品勾选页）；
  - 高难通关样本驱动推荐（`midwaymadness.org` 的 `robots.txt` 禁止 `/api/` 与 `/data/` 且无公开 API，项目继续保持纯净本机百科）。

---

## 建议的下一步动作

1. 基于本次已验证的 `httpcache`（zstd + protobuf + `VBKV`）解析链路，决定是否给「成就/战绩」增加只读导入（需顺手确认能否从 `meta` 区分本机账号）。
2. 给 `ui/` 搜索补上**英雄/装备俗称别名表**（改动极小、体感提升立竿见影）。
3. 评估在覆盖层为物品卡片加**独立穿透 `ItemTip` 窗口**（解决长属性文本与窄面板冲突）。
4. 视需要补充 **GSI `-gamestateintegration` 启动参数检测**与更明确的未连接排障提示。
