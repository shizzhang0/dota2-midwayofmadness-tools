# dota2-midwayofmadness-tools

为 Dota 2 新活动 **Midway of Madness** 制作的辅助工具。

> 🚧 项目处于早期开发阶段，功能和结构随时可能变化。

## 功能

- [ ] 待规划

## 技术方案

| 部分 | 选型 |
| --- | --- |
| 桌面框架 | [Tauri 2](https://tauri.app/)（Rust 后端 + WebView 前端），体积小、游戏时占用低 |
| 前端 | React + TypeScript + Vite，包管理用 pnpm |
| 游戏内覆盖层 | 独立的透明、无边框、置顶、可鼠标穿透窗口；需要游戏使用"无边框窗口"显示模式 |
| 游戏数据 | Dota 2 官方 Game State Integration (GSI)：游戏把状态 POST 到本地 HTTP 端口，由 Rust 后端接收 |

不使用 DLL 注入、DirectX Hook 或读取游戏内存等方式，避免触发 VAC。

## 开发

本地运行方式在项目脚手架搭好后补充。需要的环境：Node.js、pnpm、Rust 工具链。

## 声明

本项目为玩家自制的非官方工具，与 Valve Corporation 无关联，也未获其认可。
Dota 2 及相关名称、素材的权利归 Valve Corporation 所有。
