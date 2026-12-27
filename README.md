<div align="center">

<img src="src-tauri/icons/icon.png" width="96" alt="">

# 迷乱奇境工具

**查装备、看强化、规划清单；游戏里也能随手查看配方和掉落池。**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform: Windows](https://img.shields.io/badge/platform-Windows%2010%2F11-lightgrey.svg)

</div>

这是一个给 Dota 2 <strong>Midway of Madness（迷乱奇境）</strong>活动模式用的玩家工具，包含桌面百科和游戏内覆盖层。数据从本机 Dota 游戏文件导出；覆盖层通过 Valve 官方的 Game State Integration（GSI）获取当前英雄和物品。

## 截图

<p align="center">
  <img src="docs/images/equipment.jpg" alt="装备百科：按英雄筛选装备池和价格列表" width="900">
</p>

<p align="center">
  <img src="docs/images/augments.jpg" alt="强化词条：按英雄对照普通到传说四档数值" width="900">
</p>

## 功能

### 桌面百科

- **装备**：按英雄查看装备池、古董、合成路线、可合成物品和限时特惠；点物品查看配方、属性、说明和哪些英雄能获得。
- **纪念品**：查看专属、通用、主池和弹性池，以及纪念品说明和对应英雄。
- **强化词条**：查看英雄技能、纪念品和物品强化；按普通、罕见、稀有、传说四档对照数值。英雄技能和纪念品会跟随所选英雄筛选。
- **成就记录**：手动标记木偶王通关英雄和已收集纪念品；支持搜索、筛选、JSON 导入导出，以及导入游戏内「收集所有纪念品」截图自动识别已收集项（识别结果先由用户核对确认再合并，图片仅在本机处理）。游戏不会通过本机文件或 GSI 提供这些记录。

### 游戏内覆盖层

- Dota 在前台且正在进行迷乱奇境对局时显示；点击屏幕边上的小图标展开。
- 根据当前英雄显示装备池和古董，按价格排列；点击物品可查看配方、属性、说明和可用于合成的物品。
- 配方只显示一层直接配件和卷轴；可继续点配件查看它的配方。
- 清单按英雄分别保存，可加入多件装备；会拆分合成配件，并标记身上已有的物品和还需购买的价格。
- 选人阶段会在已标记通关的英雄头像上画勾；进入对局后自动收起。
- **神秘洗牌助手（杂耍表演 2）**：在覆盖层标题栏点击「洗牌」启动，自动识别亮牌阶段的奖励（`♥` / `书` / `500` / `150`）并在落箱后追踪全部 7 轮换位；锁箱及每轮结算后实时刷新箱头标签，洗牌结束后定格显示（不确定或被严重遮挡的箱子带 `?` 提示）。追踪期间自动收起装备面板与清单浮窗以防遮挡，点击「关闭」即恢复。
- 面板之外的鼠标操作会穿透到游戏，不会抢走游戏焦点。

## 使用

需要 Windows 10 / 11 和 Dota 2。游戏请使用<strong>无边框窗口</strong>模式；独占全屏无法显示外部覆盖层。

运行程序后，它会自动查找 Steam 库，并将 GSI 配置写入 Dota 的 `game/dota/cfg/gamestate_integration/`。Dota 只在启动时读取这个目录，所以首次写入配置后需要重启 Dota。

程序启动后如果 GSI 端口或配置有问题，会在桌面窗口顶部提示。

## 本地记录和日志

- 成就记录：`%APPDATA%\io.github.shizzhang0.dota2-midwayofmadness-tools\clears.json`
- 日志：`%APPDATA%\io.github.shizzhang0.dota2-midwayofmadness-tools\logs\app.log`

成就可以导出备份，也可以从备份文件导入并合并到现有记录。

## 开发

需要 Rust（MSVC 工具链）和 Python。

```powershell
cd src-tauri
cargo run
```

构建 release：

```powershell
cargo build --release
```

常用工具：

- **覆盖层测试台**：`python tools/overlay_lab.py`。无需开游戏或编译，可模拟 GSI 状态、分辨率、鼠标穿透区域和选人界面。
- **浏览器预览**：`python -m http.server 8080 -d ui`，然后打开 `http://127.0.0.1:8080/` 或 `/overlay.html`。没有 Tauri 时使用假数据。
- **神秘洗牌离线验证**：`uv run --with opencv-python-headless --with numpy python tools/shuffle_lab.py <录像.mp4>`，用于离线复现和回归验证亮牌识别与 7 轮箱子追踪。
- **更新游戏数据**：Dota 更新后运行 `python tools/export_pools.py`。脚本会从本机游戏文件导出装备池、强化数据和图标；检查改动后提交生成的数据文件。
- **Rust 检查**：`cargo clippy`。

数据说明见 [英雄池子](docs/hero-pools.md)、[强化词条](docs/augments.md) 和 [与 midwaymadness.org 的核对记录](docs/site-diff.md)。GSI 行为分析见 [迷乱奇境 GSI 记录](docs/gsi-dark-carnival.md)，神秘洗牌实测分析与追踪方案见 [神秘洗牌助手说明](docs/shuffle-helper.md)。

## 技术与隐私

- 桌面框架：Tauri 2（Rust + WebView2）；界面使用原生 HTML、CSS 和 JavaScript。
- GSI：游戏向 `127.0.0.1:2123` 推送状态，程序校验 token 后转发给桌面窗口和覆盖层。
- 覆盖层：透明、置顶、无边框窗口；按 Dota 是否在前台以及 GSI 对局状态决定显示。
- 神秘洗牌与纪念品截图识别：洗牌助手仅在点击「洗牌」后用 Windows 原生 GDI 抓取前台 `dota2.exe` 客户区画面，并在追踪期间对覆盖层启用 `WDA_EXCLUDEFROMCAPTURE` 抓屏隔离（结束后自动恢复），空闲与定格态 0% CPU；画面与截图均只在内存/本机处理，不落盘、不上传。
- 不读取游戏内存、不注入 DLL、不 Hook 图形接口、不模拟输入，也不修改游戏文件。程序只写入 GSI 配置和自己的本地记录、日志。

## 声明

这是玩家制作的非官方工具，与 Valve Corporation 无关联，也未获其认可。Dota 2 及相关名称、素材的权利归 Valve Corporation 所有；`ui/img/` 下的图标和 `ui/data/` 下的名称、描述来自游戏文件。

本项目采用 [MIT License](LICENSE)。
