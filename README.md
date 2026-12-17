<img src="src-tauri/icons/icon.png" width="96" alt="">

# dota2-midwayofmadness-tools

为 Dota 2 新活动 **Midway of Madness** 制作的辅助工具，分两部分：

- **桌面端**：百科，随便查任意英雄的池子、古董配方、纪念品效果，不跟着对局走
- **游戏内覆盖层**：按你选的英雄、身上已有的装备，只显示筛好的数据

> 🚧 项目处于早期开发阶段，功能和结构随时可能变化。

## 功能

- [x] 接收 Dota 2 GSI 数据，自动写好 GSI 配置
- [x] 桌面端英雄查询：从英雄头像墙里选一个英雄，看它在迷乱奇境里的固定池子（物品、纪念品都带图标）
  - 商店池：古董（配方、属性、效果）、本英雄装备池、按配方推算的中间件、池子里没有但配件凑齐自动合成的（不要卷轴，推算）、限时特惠可能刷出的物品和本英雄会换成的专属版本
  - 纪念品：主池、弹性池，标出本英雄专属的，带效果说明
  - 数据从本机游戏文件导出，见 [英雄池子的数据](docs/hero-pools.md)
- [x] 主窗口右上角显示 Dota 连没连上；GSI 端口监听失败、配置写不进去、配置刚写入还没收到数据时，在顶上提示一行
- [x] 覆盖层：Dota 在前台、在迷乱奇境对局里时，屏幕边上有个程序图标（马戏帐篷）样子的小图标，按住能拖到任何位置，点一下展开面板：
  - 面板贴着小图标开，按住小图标或面板标题栏都能拖，两个一起走
  - 左边（或右边）是两组格子：古董、装备，各自按价格从高到低，最后还有一组"限时特惠"；选中那件的配方是挂在旁边（朝屏幕中间那侧）的一张卡片，只有内容那么高，下面的空处点击穿透到游戏。合成要经过的中间件、池子里没有但配件凑齐自动合成的（矮人直升机的慧夜对剑这种）也按游戏里是不是古董分进这两组；限时特惠也可能刷出的，点开时强化槽右边挂一个"限时特惠"标签；只能从特惠拿到的（公共池里本英雄买不到、凑不出的，本英雄换成的专属整件比如斧王的原力鞋、望远镜）放在"限时特惠"组，点开只看详情，不画配方、不能加入清单
  - 像商店一样的图标格子，只标选中的那件；身上有没有（含背包、储藏处）只在清单里标
  - 点一个图标，旁边一张卡片：上面画出它的配方，和游戏商店一样只画一层：直接配件加一格卷轴；配方只画怎么配，不标身上有没有。下面是详情：强化槽几个、属性、主动 / 被动说明（强化槽按配方拆到底的基础件数算）
  - 还能再拆的配件鼠标移上去会发亮，点一下看它的配方，上面的路径点回去；有几种配法的（动力鞋、臂甲、极、三叉戟）画成一个框，几种配法中间写"或"
  - 再列出格子里哪些东西用得到它（中间件也算），直接用它合成的排前面；点一件就换成看那件
  - 清单：卡片右上角"＋ 加入清单"把这件加进去，点一次加一件、同一件可以加几次（每个英雄一份，最多 6 件），清单是单独一个浮窗，按住标题栏拖到哪算哪、面板收起也在、能收起成一行：每件按中间件分组拆到底（猎鹰战刃一行、法师克星一行，每张卷轴在它那一行），一件配件一个小图标（名字鼠标移上去看），身上已有的打勾，还要买的写单价；整件已经有了写"已合成"
  - 只有图标、面板和清单浮窗接收鼠标，其余地方照常点到游戏；点它也不会把焦点从游戏抢走
- [ ] 桌面端：技能和强化、按物品 / 纪念品反查英雄

## 使用前

需要 Windows 10 / 11。

1. 游戏用**无边框窗口**模式（独占全屏下任何外部覆盖层都显示不了）
2. 运行本程序，它会把 `gamestate_integration_midwayofmadness.cfg` 写进
   `dota 2 beta\game\dota\cfg\gamestate_integration\`。Dota 只在启动时读这个目录，第一次写入后要重启 Dota

不需要 `-gamestateintegration` 启动项：只要配置文件在，Dota 就会推数据。

## 技术方案

和 [dota2-game-helper2](https://github.com/shizzhang0/dota2-game-helper2)、[dota2-highlight-recorder](https://github.com/shizzhang0/dota2-highlight-recorder) 同一套：

| 部分 | 选型 |
| --- | --- |
| 桌面框架 | [Tauri 2](https://tauri.app/)（Rust 后端 + WebView2 前端） |
| 前端 | `ui/` 下的原生 HTML/CSS/JS（ES 模块），不打包，编译期嵌进 exe |
| 游戏内覆盖层 | 铺满主显示器的透明、无边框、置顶、不抢焦点的窗口；轮询鼠标位置，只在图标和面板上关掉鼠标穿透；按 `dota2.exe` 是否在前台决定显示 |
| 游戏数据 | Dota 2 官方 Game State Integration：游戏把状态 POST 到 `127.0.0.1:2123`，Rust 后端校验 token 后转发给前端。只要 `map`、`hero`、`items` 三段：认出迷乱奇境，拿到选的英雄和装备栏、背包、储藏处里的物品 |
| 池子数据 | `tools/export_pools.py` 读本机游戏文件，导出成 `ui/data/hero-pools.json` 随程序打包 |
| 图标 | 同一个脚本从游戏文件里解出物品、纪念品、英雄头像，存成 `ui/img/` 下的 PNG 随程序打包 |

GSI 接收和配置写入移植自 dota2-game-helper2 的 `gsi.rs` / `gsicfg.rs`。端口 2123 避开了 helper2 的 53000 和 recorder 的 2122：
Dota 会给目录里的每份 GSI 配置都推包，几个工具可以同时开着。

不使用 DLL 注入、DirectX Hook 或读取游戏内存，不改游戏文件，不模拟输入。

英雄页的分区（商店池、纪念品）参考了 [midwaymadness.org](https://midwaymadness.org/)，数据不取自该站。

## 开发

需要 Rust（MSVC 工具链）。

```powershell
cd src-tauri
cargo run       # 启动 debug 版，日志同时打在控制台
cargo clippy
```

- 只改 `ui/` 下的文件也会触发重新编译（`build.rs` 逐个文件声明了依赖）
- **覆盖层测试台**：`python tools/overlay_lab.py`，会自动打开浏览器。不用开游戏，也不用编译。
  - 左边是假的游戏画面，覆盖层按选的分辨率铺在上面，和游戏里一样大。
  - 默认缩小到放得下；勾「实际大小」按 1:1 显示，画面可以滚动。浏览器窗口窄时控制栏挪到画面下面。
  - 右边模拟 GSI：Dota 在不在前台、是不是迷乱奇境、选哪个英雄、物品栏 / 背包 / 储藏处里放什么、断不断流。
  - 可以换背景（暗、亮、自己的游戏截图），标出 Dota 界面的大致位置，以及覆盖层吃鼠标的区域。
  - 改了 `ui/` 下的文件，点"重新载入覆盖层"就生效。
- 在浏览器里调界面：`python -m http.server 8080 -d ui`，打开 `http://127.0.0.1:8080/` 或 `/overlay.html`，没有 Tauri 时自动用 `ui/js/fake.js` 的假数据
  （假装在打迷乱奇境：斧王，身上带几件古董配件）
- 不开游戏测试 GSI：程序运行时往 `http://127.0.0.1:2123/` POST 一段带 `"auth":{"token":"dota2-midwayofmadness-tools"}` 的 JSON
- 日志：`%APPDATA%\io.github.shizzhang0.dota2-midwayofmadness-tools\logs\app.log`
- 程序不录制对局。活动模式里 GSI 推哪些字段，开发初期录了两局摸清了，结论在 [docs/gsi-dark-carnival.md](docs/gsi-dark-carnival.md)；
  录制代码在 git 历史里（`src-tauri/src/record.rs`）。分析脚本留着，读的是 dota2-game-helper2 格式的录制：
  - `python tools/gsi_paths.py <录制>... [--baseline <标准局录制>...]` 列出所有字段，或者只列活动录制独有的字段和取值
  - `python tools/match_timeline.py <录制>...` 还原一局的过程：状态、阵亡、技能栏、小地图单位的出场时间
- 更新池子数据和图标：游戏更新后跑 `python tools/export_pools.py`（自动找 Dota 安装目录，也可以 `--dota` 指定，十秒左右），提交新的 `ui/data/hero-pools.json` 和 `ui/img/`
- 程序图标（马戏帐篷）是 `tools/make_icons.py` 按几何定义画的，不依赖图形库；改图案后跑 `python tools/make_icons.py`，会重新生成 `src-tauri/icons/` 和覆盖层小图标 `ui/img/app-icon.png`。挑新图案时加 `--preview 目录` 先看各候选

## 声明

本项目为玩家自制的非官方工具，与 Valve Corporation 无关联，也未获其认可。
Dota 2 及相关名称、素材的权利归 Valve Corporation 所有，`ui/img/` 下的图标和 `ui/data/` 下的名称、描述都取自游戏文件。
