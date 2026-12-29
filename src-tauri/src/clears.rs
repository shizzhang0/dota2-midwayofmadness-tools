//! 成就记录，桌面端「成就」页上手动打勾：
//! - `heroes`：木偶王（N5）或更高难度通关过的英雄。覆盖层在游戏选人界面的头像上也画 ✓
//! - `souvenirs`：收集过的纪念品，只在桌面端看
//!
//! 游戏把这些进度（成就"使用所有英雄在木偶王或更高难度下击败科里奥克奇""收集所有纪念品"）存在 Valve 服务器上，
//! 本机游戏文件里没有，GSI 也不给难度、看不到纪念品，所以只能手动标。
//! 存在 `%APPDATA%\<identifier>\clears.json`：`{"version":1,"heroes":[...],"souvenirs":[...]}`
//! （最早只有 heroes，没有 souvenirs 的旧文件照样读）。
//! 改了就发 `clears` 事件给所有窗口，带整份记录。

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::log::Level;
use crate::logf;

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Clears {
    #[serde(default)]
    heroes: Vec<String>,
    #[serde(default)]
    souvenirs: Vec<String>,
}

#[derive(Serialize)]
struct Doc<'a> {
    version: u32,
    #[serde(flatten)]
    clears: &'a Clears,
}

/// 读写一次只让一个来，免得两次保存交错写坏文件
static LOCK: Mutex<()> = Mutex::new(());

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| format!("找不到程序的数据目录：{e}"))?;
    Ok(dir.join("clears.json"))
}

/// `prefix` 后面跟小写字母、数字、下划线
fn is_id(s: &str, prefix: &str) -> bool {
    s.strip_prefix(prefix).is_some_and(|r| {
        !r.is_empty() && r.len() < 80 && r.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    })
}

/// 只留像 id 的，去重、按字母排（文件好对比）
fn clean(list: Vec<String>, prefix: &str) -> Vec<String> {
    let mut v: Vec<String> = list.into_iter().filter(|h| is_id(h, prefix)).collect();
    v.sort();
    v.dedup();
    v
}

fn cleaned(c: Clears) -> Clears {
    Clears { heroes: clean(c.heroes, "npc_dota_hero_"), souvenirs: clean(c.souvenirs, "item_") }
}

fn read(app: &AppHandle) -> Clears {
    let Ok(path) = file(app) else { return Clears::default() };
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Clears::default(),
        Err(e) => {
            logf!(Level::Warn, "[clears] 读 {} 失败：{e}", path.display());
            return Clears::default();
        }
    };
    match serde_json::from_slice::<Clears>(&bytes) {
        Ok(c) => cleaned(c),
        Err(e) => {
            // 读不懂的文件挪到一边再当空的：不然下次保存就把它盖掉了，手改坏的记录还能找回来
            let bad = path.with_extension("json.bad");
            let moved = std::fs::rename(&path, &bad).is_ok();
            logf!(Level::Warn, "[clears] {} 读不懂（{e}），{}", path.display(),
                  if moved { format!("挪到 {}", bad.display()) } else { "也没挪走".into() });
            Clears::default()
        }
    }
}

/// 先写临时文件再换名，写到一半断电也不会只剩半个文件；换名失败时清理残留临时文件
fn write(path: &PathBuf, clears: &Clears) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("建不了目录 {}：{e}", dir.display()))?;
    }
    let text = serde_json::to_string_pretty(&Doc { version: 1, clears }).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写不了 {}：{e}", tmp.display()))?;
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("写不了 {}：{e}", path.display()));
    }
    Ok(())
}

#[tauri::command]
pub fn get_clears(app: AppHandle) -> Clears {
    let _g = LOCK.lock().unwrap();
    read(&app)
}

/// 给了哪项就整项换掉，没给的不动；返回存下来的整份（去掉了不像 id 的）
#[tauri::command]
pub fn set_clears(app: AppHandle, heroes: Option<Vec<String>>, souvenirs: Option<Vec<String>>) -> Result<Clears, String> {
    let saved = {
        let _g = LOCK.lock().unwrap();
        let mut c = read(&app);
        if let Some(h) = heroes {
            c.heroes = h;
        }
        if let Some(s) = souvenirs {
            c.souvenirs = s;
        }
        let c = cleaned(c);
        write(&file(&app)?, &c).inspect_err(|e| logf!(Level::Error, "[clears] 保存失败：{e}"))?;
        c
    };
    logf!(Level::Info, "[clears] 已保存：英雄 {} 个，纪念品 {} 件", saved.heroes.len(), saved.souvenirs.len());
    let _ = app.emit("clears", &saved);
    Ok(saved)
}

/// 导出一份到"下载"文件夹，同日多次导出自动附带时分秒避免静默覆盖，返回文件路径
#[tauri::command]
pub fn export_clears(app: AppHandle) -> Result<String, String> {
    let clears = {
        let _g = LOCK.lock().unwrap();
        read(&app)
    };
    let dir = app.path().download_dir().map_err(|e| format!("找不到下载文件夹：{e}"))?;
    // SAFETY: 只读当前时间，无参数、无指针，不会失败
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    let base = format!("迷乱奇境成就记录-{:04}{:02}{:02}", t.wYear, t.wMonth, t.wDay);
    let mut path = dir.join(format!("{base}.json"));
    if path.exists() {
        let stamped = format!("{base}-{:02}{:02}{:02}", t.wHour, t.wMinute, t.wSecond);
        path = dir.join(format!("{stamped}.json"));
        let mut n = 2u32;
        while path.exists() {
            path = dir.join(format!("{stamped}-{n}.json"));
            n += 1;
        }
    }
    write(&path, &clears)?;
    logf!(Level::Info, "[clears] 导出到 {}", path.display());
    Ok(path.display().to_string())
}
