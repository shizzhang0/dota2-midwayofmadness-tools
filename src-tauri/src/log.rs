//! 写到 `%APPDATA%\<identifier>\logs\app.log` 的简单日志。移植自 dota2-game-helper2 的 `log.rs`，
//! 去掉了从设置里读级别的部分（这个项目还没有设置）：debug 构建记 Debug，release 记 Info。

use std::io::Write;
use std::sync::Mutex;
use tauri::Manager;

#[derive(PartialEq, PartialOrd, Clone, Copy)]
pub enum Level {
    Error = 0,
    Warn = 1,
    Info = 2,
    Debug = 3,
}

impl Level {
    fn parse(s: &str) -> Level {
        match s {
            "error" => Level::Error,
            "warn" => Level::Warn,
            "info" => Level::Info,
            _ => Level::Debug,
        }
    }
    fn tag(self) -> &'static str {
        match self {
            Level::Error => "ERROR",
            Level::Warn => "WARN",
            Level::Info => "INFO",
            Level::Debug => "DEBUG",
        }
    }
}

static STATE: Mutex<Option<(std::path::PathBuf, Level)>> = Mutex::new(None);

pub fn init(app: &tauri::AppHandle) {
    let Ok(dir) = app.path().app_config_dir().map(|d| d.join("logs")) else { return };
    let _ = std::fs::create_dir_all(&dir);
    let file = dir.join("app.log");
    // 超过 5MB 轮转一次，只留一个备份，够排查用
    if std::fs::metadata(&file).map(|m| m.len() > 5 * 1024 * 1024).unwrap_or(false) {
        let _ = std::fs::rename(&file, dir.join("app.1.log"));
    }
    // 新建时写 UTF-8 BOM：中文 Windows 上有些工具不带 BOM 会认错编码
    if !file.exists() {
        if let Ok(mut f) = std::fs::File::create(&file) {
            let _ = f.write_all(&[0xEF, 0xBB, 0xBF]);
        }
    }
    let level = if cfg!(debug_assertions) { Level::Debug } else { Level::Info };
    *STATE.lock().unwrap() = Some((file, level));
}

/// 本地时间 `2026-12-14 22:33:26`。用 `GetLocalTime`，时区和夏令时归系统管
fn stamp() -> String {
    // SAFETY: 只读当前时间，无参数、无指针，不会失败
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
            t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond)
}

pub fn write(level: Level, msg: &str) {
    // debug 构建同时打到控制台，开发时不用去翻日志文件
    if cfg!(debug_assertions) {
        eprintln!("[{}] {msg}", level.tag());
    }
    let guard = STATE.lock().unwrap();
    let Some((path, min)) = guard.as_ref() else { return };
    if level > *min {
        return;
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{} [{}] {msg}", stamp(), level.tag());
    }
}

#[macro_export]
macro_rules! logf {
    ($lv:expr, $($a:tt)*) => { $crate::log::write($lv, &format!($($a)*)) };
}

/// 前端错误转发。没有它的话，正式版里前端一抛异常就是界面空白且无声无息
#[tauri::command]
pub fn log_front(level: String, msg: String) {
    write(Level::parse(&level), &format!("[front] {msg}"));
}
