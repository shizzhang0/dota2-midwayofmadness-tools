//! 把 GSI 配置写进 Dota 的 `game/dota/cfg/gamestate_integration/`。
//! 找 Steam 库、只在内容变化时重写的写法移植自 dota2-game-helper2 的 `gsicfg.rs`。
//!
//! Dota 只在启动时读这个目录，所以配置第一次写入（或内容有变化）时，开着的游戏要重启才生效。
//! **不需要 `-gamestateintegration` 启动项**：只要配置文件在，Dota 就会推（2026-12-14 用户确认：
//! 启动项里没有它，helper2 照样一直收得到。helper2 的 README 里那条要求是多余的）。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use winreg::RegKey;
use winreg::enums::HKEY_CURRENT_USER;

use crate::gsi::{AUTH_TOKEN, PORT};
use crate::log::Level;
use crate::logf;

const CFG_NAME: &str = "gamestate_integration_midwayofmadness.cfg";

/// data 段只开覆盖层用得上的：`map`（认迷乱奇境、判断在不在对局里）、`hero`（选的英雄）、
/// `items`（装备栏、背包、储藏处）。`provider` 很小，留着让主菜单里的心跳包不是空的。
/// 开发初期开得很宽（还有 player、abilities、events、buildings、minimap），录了两局摸清字段后收窄，
/// 结论见 docs/gsi-dark-carnival.md。
///
/// 内容一变 ensure_cfg 就会重写文件。开着的 Dota 继续按旧配置推，旧配置里这几段也都有，所以不影响使用。
///
/// heartbeat 10 秒：菜单里状态不变时 Dota 只发心跳，主窗口靠它判断"Dota 连着"
fn cfg_text() -> String {
    format!(
        r#""dota2-midwayofmadness-tools"
{{
  "uri" "http://127.0.0.1:{PORT}/"
  "timeout" "5.0"
  "buffer" "0.1"
  "throttle" "0.1"
  "heartbeat" "10.0"
  "auth"
  {{
    "token" "{AUTH_TOKEN}"
  }}
  "data"
  {{
    "provider" "1"
    "map" "1"
    "hero" "1"
    "items" "1"
  }}
}}
"#
    )
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CfgStatus {
    /// 配置文件在位并且是最新的
    pub ok: bool,
    /// 这次启动写了新内容：Dota 如果开着，要重启才读得到
    pub changed: bool,
    pub path: Option<String>,
    pub message: String,
}

static STATUS: Mutex<Option<CfgStatus>> = Mutex::new(None);

pub fn status() -> CfgStatus {
    STATUS.lock().unwrap().clone().unwrap_or(CfgStatus {
        ok: false,
        changed: false,
        path: None,
        message: "还没检查".into(),
    })
}

fn set(ok: bool, changed: bool, path: Option<&PathBuf>, message: String) {
    let lv = if ok { Level::Info } else { Level::Error };
    logf!(lv, "[gsicfg] {message}");
    *STATUS.lock().unwrap() = Some(CfgStatus {
        ok,
        changed,
        path: path.map(|p| p.display().to_string()),
        message,
    });
}

fn steam_path() -> Option<PathBuf> {
    let key = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Valve\Steam").ok()?;
    let p: String = key.get_value("SteamPath").ok()?;
    Some(PathBuf::from(p.replace('/', "\\")))
}

/// Steam 可能装多个库，Dota 不一定在主库里，逐个找
fn libraries(steam: &Path) -> Vec<PathBuf> {
    let mut out = vec![steam.to_path_buf()];
    let vdf = steam.join("steamapps").join("libraryfolders.vdf");
    if let Ok(s) = fs::read_to_string(&vdf) {
        for line in s.lines() {
            let t = line.trim();
            if t.starts_with("\"path\"") {
                if let Some(v) = t.split('"').nth(3) {
                    out.push(PathBuf::from(v.replace("\\\\", "\\")));
                }
            }
        }
    }
    out
}

/// 启动时把 GSI 配置写进 Dota 的 cfg 目录。找不到只提示，不当作错误
/// （用户可以手动放，程序其余部分照常工作）
pub fn ensure_cfg() {
    let Some(steam) = steam_path() else {
        set(false, false, None, format!("注册表里没找到 Steam，请手动放置 {CFG_NAME}"));
        return;
    };
    for lib in libraries(&steam) {
        let cfg_dir = lib.join(r"steamapps\common\dota 2 beta\game\dota\cfg");
        if !cfg_dir.is_dir() {
            continue;
        }
        let dir = cfg_dir.join("gamestate_integration");
        let file = dir.join(CFG_NAME);
        if let Err(e) = fs::create_dir_all(&dir) {
            set(false, false, Some(&file), format!("建目录失败: {e}"));
            return;
        }
        let text = cfg_text();
        if fs::read_to_string(&file).is_ok_and(|s| s == text) {
            set(true, false, Some(&file), "配置已是最新".into());
            return;
        }
        match fs::write(&file, &text) {
            Ok(()) => set(true, true, Some(&file), "已写入配置，Dota 如果开着需要重启".into()),
            Err(e) => set(false, false, Some(&file), format!("写入失败: {e}")),
        }
        return;
    }
    set(false, false, None, format!("没找到 Dota 2 安装目录，请手动放置 {CFG_NAME}"));
}
