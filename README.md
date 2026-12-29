<div align="center">

<img src="src-tauri/icons/icon.png" width="92" alt="迷乱奇境工具图标">

# 迷乱奇境工具

**Dota 2「Midway of Madness（迷乱奇境）」活动模式桌面百科与游戏内 HUD 覆盖层**

查装备池、看强化档位、规划合成清单、记通关成就，还有局内神秘洗牌 7 轮追踪。

[![Platform: Windows](https://img.shields.io/badge/platform-Windows%2010%2F11-blue?style=flat-square)](https://www.microsoft.com/windows)
[![Stack: Tauri 2 + Rust](https://img.shields.io/badge/stack-Tauri%202%20%C2%B7%20Rust-orange?style=flat-square)](src-tauri/Cargo.toml)
[![Data: Valve GSI](https://img.shields.io/badge/integration-Valve%20GSI-6fcf8e?style=flat-square)](docs/gsi-dark-carnival.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-lightgrey?style=flat-square)](LICENSE)

[界面预览](#界面预览) · [核心功能](#核心功能) · [快速上手](#快速上手) · [安全与隐私](#安全与隐私) · [开发与构建](#开发与构建)

</div>

---

## 界面预览

### 桌面端 · 装备典藏与合成蓝图

按英雄筛选古董、常规装备与限时特惠，支持俗称 / 简称搜索、格子密度切换与多层配件下钻：

<p align="center">
  <img src="docs/images/equipment.jpg" alt="桌面端装备典藏：英雄主题横幅、古董与常规装备池及右侧合成蓝图卡" width="920">
</p>

### 游戏内覆盖层 · 商店面板、配方卡与出装进度清单

自动跟随当前对局英雄，面板外完全鼠标穿透且不抢游戏焦点；清单实时统计身上已有配件与总经济进度：

<p align="center">
  <img src="docs/images/overlay.jpg" alt="游戏内覆盖层：悬浮徽章、商店浮窗、合成蓝图与出装经济进度清单" width="920">
</p>

### 桌面端 · 成就收藏殿堂

双进度仪表盘记录木偶王通关与纪念品收集，支持选择图片或直接 `Ctrl+V` 粘贴游戏截图离线识别合并：

<p align="center">
  <img src="docs/images/achievements.jpg" alt="成就收藏殿堂：双进度仪表盘、截图识别导入与鎏金英雄墙" width="920">
</p>

### 游戏内覆盖层 · 神秘洗牌助手（杂耍表演 2）

自动识别亮牌奖励并追踪全部 7 轮换位，每轮实时刷新箱头铭牌，洗牌结束后定格显示（不确定箱子带 `?` 提示）：

<p align="center">
  <img src="docs/images/shuffle.jpg" alt="神秘洗牌助手：7 轮进度胶囊与 24 箱头顶奖励铭牌" width="920">
</p>

---

## 核心功能

### 桌面百科工作台

- **装备与古董典藏**：按英雄查看古董、常规装备、可自动合成物品与限时特惠；点击查看典藏卡片、强化槽位、合成蓝图（支持点击金框配件逐层下钻）、双列属性、主被动分色说明以及哪些英雄能刷到。支持舒适卡片 / 紧凑图标墙切换与最近查看记录。
- **纪念品图鉴**：按专属、通用、主池与弹性池分类浏览，清晰标注专属英雄归属及各英雄掉落池覆盖情况。
- **强化词条对照**：涵盖英雄技能、纪念品与物品强化；以规整数据表对照普通、罕见、稀有、传说四档静态数值与商店加价，并标注局内可升级至远古 / 神圣 / 不朽档位；全英雄浏览时左侧提供自动跟随滚动的英雄快速定位轨。
- **成就收藏殿堂**：
  - 顶部双进度仪表盘记录「木偶王通关英雄」与「已收集纪念品」，支持只看未完成与 JSON 备份导出 / 合并导入。
  - **纪念品截图识别**：选择图片或直接 `Ctrl+V` 粘贴游戏内「收集所有纪念品」截图，本机离线识别网格并弹窗核对确认后再合并，不覆盖已有记录。
- **全局俗称搜索与选人**：顶部搜索栏随时可用，内置常见俗称与英文简称映射（如 `火女`、`LC`、`卡尔`、`大炮`、`BKB`、`A杖`、`三叉戟` 等）；选人抽屉同样支持即时过滤并按 `Enter` 快速选中。
- **覆盖层快捷开关**：左侧导航轨底部提供独立弹出开关，可随时启停「游戏内覆盖层」总开关，或单独开关「N5 通关标识」与「洗牌助手」，实时同步至游戏内覆盖层。

### 游戏内覆盖层 HUD

- **自动显隐与鼠标穿透**：仅在 Dota 2 位于前台且处于迷乱奇境对局时出现；点击可拖动的悬浮徽章展开面板（徽章角标实时提示清单未完成件数）。面板之外区域完全穿透到游戏，点击后不抢焦点，可直接按技能键。
- **商店面板与穿透悬浮卡（ItemTip）**：按当前英雄展示古董、装备与限时特惠，支持 `全部 / 古董 / 装备` 筛选、`标准 / 紧凑` 尺寸切换，并在清单装备角落标出 `★`。鼠标移到任意格子或配件上自动在面板外侧弹出穿透详情卡，长说明支持原地滚轮滚动。
- **出装清单追踪浮窗**：每个英雄独立保存，最多规划 6 件；自动拆分底层配件与卷轴，高亮标记身上（含背包与储藏处）已有物品、单件与总剩余差价以及整体经济进度条；收起后缩成紧凑单行迷你条。
- **选人界面通关提示**：选人阶段自动在已标记「木偶王通关」的英雄头像右上角绘出金色 `✓`，选定进入对局后自动收起。
- **神秘洗牌助手（杂耍表演 2）**：在覆盖层标题栏点击「洗牌」启动，自动识别亮牌阶段奖励（`♥` / `书` / `500` / `150`）并在落箱后追踪全部 7 轮换位；顶部胶囊实时点亮 7 轮进度并在每轮结算后刷新箱头铭牌，洗牌结束后定格显示（不确定或被严重遮挡的箱子带 `?` 提示）。追踪期间自动收起装备面板与清单浮窗以防遮挡，等待亮牌超时自动停止恢复，点击「关闭」即恢复。

### 常用快捷操作

| 场景 | 操作 | 作用 |
| --- | --- | --- |
| 桌面端任意页 | `Ctrl+K` 或 `/` | 快速聚焦全局搜索框（支持俗称 / 简称） |
| 桌面端搜索 / 选人 | `Esc` | 清空搜索词、失焦或关闭选人抽屉 |
| 桌面端成就页 | `Ctrl+V` | 直接粘贴剪贴板中的纪念品界面截图并识别 |
| 覆盖层物品格子 / 配件 | 悬停 + `滚轮` | 原地滚动查看穿透悬浮详情卡（ItemTip）长说明 |
| 覆盖层悬浮徽章 / 标题栏 | 按住拖动 | 自由调整商店面板与清单浮窗位置（自动记忆） |

---

## 快速上手

> [!IMPORTANT]
> 1. **游戏显示模式请设为「无边框窗口」**：独占全屏下 Windows 无法显示外部置顶覆盖层。
> 2. **首次启动后需重启一次 Dota 2**：程序会自动查找 Steam 库并向 `game/dota/cfg/gamestate_integration/` 写入 GSI 配置，Dota 只在启动时读取该目录。

1. 运行程序（可参考下方 [开发与构建](#开发与构建) 编译 `dota2-midwayofmadness-tools.exe`）。
2. 观察桌面端左下角 **GSI 状态灯**：正常监听时亮起，若端口被占用或未找到 Steam 目录，窗口顶部会给出明确提示。
3. 重启 Dota 2 并进入迷乱奇境对局，覆盖层悬浮徽章会自动出现在屏幕左侧。

### 常见问题

- **进入游戏后覆盖层没有出现？**
  确认游戏为「无边框窗口」、首次写入配置后已重启 Dota 2、且当前进入的是「迷乱奇境（Dark Carnival）」模式；桌面端左下角 GSI 状态灯悬停可查看当前连接详情。
- **为什么通关英雄和纪念品不能自动读取？**
  Valve 将这部分活动成就进度保存在服务器端，本机文件和 GSI 均不提供，因此桌面端提供手动打勾、JSON 备份导入导出以及离线截图识别来降低维护成本。
- **本地数据与日志存在哪里？**
  - 成就记录：`%APPDATA%\io.github.shizzhang0.dota2-midwayofmadness-tools\clears.json`
  - 运行日志：`%APPDATA%\io.github.shizzhang0.dota2-midwayofmadness-tools\logs\app.log`

---

## 安全与隐私

本工具仅依赖官方公开接口与本机离线计算，遵守以下边界：

| 允许并采用的方式 | 绝不做的事情 |
| --- | --- |
| 通过 Valve 官方 Game State Integration（`127.0.0.1:2123` + token 校验）接收对局状态 | 不读取游戏进程内存 |
| 启动时自动写入官方格式的 GSI `.cfg` 配置文件 | 不注入 DLL、不 Hook 任何图形或系统接口 |
| 点击「洗牌」后按需用 Windows 原生 GDI 截取前台 `dota2.exe` 客户区并启用 `WDA_EXCLUDEFROMCAPTURE` 抓屏隔离，空闲与定格态 0% CPU | 不模拟鼠标键盘输入、不修改游戏本体文件 |
| 截图识别与洗牌追踪全部在本机内存中完成 | 不落盘游戏画面、不联网上传任何用户数据 |

---

## 开发与构建

环境要求：Windows 10 / 11、Rust（MSVC 工具链）与 Python 3。

```powershell
cd src-tauri
cargo run              # 开发运行
cargo build --release  # 构建 release（src-tauri/target/release/dota2-midwayofmadness-tools.exe）
```

常用脚本：覆盖层测试台 `python tools/overlay_lab.py` · 浏览器预览 `python -m http.server 8080 -d ui` · 更新游戏数据 `python tools/export_pools.py` · 洗牌离线验证 `uv run --with opencv-python-headless --with numpy python tools/shuffle_lab.py <录像.mp4>`。

技术文档：[英雄池子](docs/hero-pools.md) · [强化词条](docs/augments.md) · [GSI 记录](docs/gsi-dark-carnival.md) · [神秘洗牌助手](docs/shuffle-helper.md) · [站点核对记录](docs/site-diff.md)。

---

## 声明

这是玩家制作的非官方工具，与 Valve Corporation 无关联，也未获其认可。Dota 2 及相关名称、素材的权利归 Valve Corporation 所有；`ui/img/` 下的图标和 `ui/data/` 下的名称、描述提取自本机游戏文件。

本项目采用 [MIT License](LICENSE)。
