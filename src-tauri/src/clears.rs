//! 木偶王（N5）或更高难度通关过的英雄，用户在桌面端的头像墙上手动标。
//!
//! 游戏把这项进度（成就"使用所有英雄在木偶王或更高难度下击败科里奥克奇"）存在 Valve 服务器上，
//! 本机游戏文件里没有，GSI 也不给难度，所以只能手动标。
//! 存在 `%APPDATA%\<identifier>\clears.json`：`{"version":1,"heroes":["npc_dota_hero_axe", ...]}`。
//! 改了就发 `clears` 事件给所有窗口：桌面端头像墙、覆盖层在选人界面头像上画的 ✓ 一起变。

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::log::Level;
use crate::logf;

#[derive(Serialize, Deserialize)]
struct Doc {
    version: u32,
    heroes: Vec<String>,
}

/// 读写一次只让一个来，免得两次保存交错写坏文件
static LOCK: Mutex<()> = Mutex::new(());

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| format!("找不到程序的数据目录：{e}"))?;
    Ok(dir.join("clears.json"))
}

fn is_hero(s: &str) -> bool {
    s.strip_prefix("npc_dota_hero_").is_some_and(|r| {
        !r.is_empty() && r.len() < 64 && r.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    })
}

/// 只留像英雄 id 的，去重、按字母排（文件好对比）
fn clean(list: Vec<String>) -> Vec<String> {
    let mut v: Vec<String> = list.into_iter().filter(|h| is_hero(h)).collect();
    v.sort();
    v.dedup();
    v
}

fn read(app: &AppHandle) -> Vec<String> {
    let Ok(path) = file(app) else { return Vec::new() };
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Vec::new(),
        Err(e) => {
            logf!(Level::Warn, "[clears] 读 {} 失败：{e}", path.display());
            return Vec::new();
        }
    };
    match serde_json::from_slice::<Doc>(&bytes) {
        Ok(d) => clean(d.heroes),
        Err(e) => {
            // 读不懂的文件挪到一边再当空的：不然下次保存就把它盖掉了，手改坏的记录还能找回来
            let bad = path.with_extension("json.bad");
            let moved = std::fs::rename(&path, &bad).is_ok();
            logf!(Level::Warn, "[clears] {} 读不懂（{e}），{}", path.display(),
                  if moved { format!("挪到 {}", bad.display()) } else { "也没挪走".into() });
            Vec::new()
        }
    }
}

/// 先写临时文件再换名，写到一半断电也不会只剩半个文件
fn write(path: &PathBuf, heroes: &[String]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("建不了目录 {}：{e}", dir.display()))?;
    }
    let doc = Doc { version: 1, heroes: heroes.to_vec() };
    let text = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写不了 {}：{e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("写不了 {}：{e}", path.display()))
}

#[tauri::command]
pub fn get_clears(app: AppHandle) -> Vec<String> {
    let _g = LOCK.lock().unwrap();
    read(&app)
}

/// 整份换掉，返回存下来的（去掉了不像英雄 id 的）
#[tauri::command]
pub fn set_clears(app: AppHandle, heroes: Vec<String>) -> Result<Vec<String>, String> {
    let heroes = clean(heroes);
    {
        let _g = LOCK.lock().unwrap();
        write(&file(&app)?, &heroes).inspect_err(|e| logf!(Level::Error, "[clears] 保存失败：{e}"))?;
    }
    logf!(Level::Info, "[clears] 已保存 {} 个英雄", heroes.len());
    let _ = app.emit("clears", &heroes);
    Ok(heroes)
}

/// 导出一份到"下载"文件夹，返回文件路径
#[tauri::command]
pub fn export_clears(app: AppHandle) -> Result<String, String> {
    let heroes = {
        let _g = LOCK.lock().unwrap();
        read(&app)
    };
    let dir = app.path().download_dir().map_err(|e| format!("找不到下载文件夹：{e}"))?;
    // SAFETY: 只读当前时间，无参数、无指针，不会失败
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    let path = dir.join(format!("迷乱奇境通关记录-{:04}{:02}{:02}.json", t.wYear, t.wMonth, t.wDay));
    write(&path, &heroes)?;
    logf!(Level::Info, "[clears] 导出到 {}", path.display());
    Ok(path.display().to_string())
}
