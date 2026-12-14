//! 对局录制：每局一个 `records/raw_<秒>_m<matchid>.jsonl.gz`，一行一包，全量不裁字段。
//! 录制的意义就在于事后能查任何东西——活动模式里 GSI 推了什么，只能靠录下来对比。
//!
//! 移植自 dota2-game-helper2 的 `record.rs`（文件格式相同，两边的分析脚本可以通用），不同的是：
//! - **不跳过非标准地图**。helper2 从 2026-12-07 起只录 `map.name == "start"` 且没有
//!   `customgamename` 的对局；这里要录的恰恰是活动（自定义玩法），所以全录，开文件时把地图记进日志
//! - **开文件时就把 matchid 写进文件名**：反正要等到有 matchid 的包才建文件，不必像 helper2 那样收尾后再改名
//! - **不在比赛结束 10 秒后封口**：活动的结算画面里也许就有活动数据，录到回主菜单为止
//! - 没有开关，一直录（开发阶段这个工具就是拿来录数据的）
//!
//! 照搬的规则和理由（详细的来龙去脉见 helper2 的 record.rs）：
//! - 录制器是全局的，退出、断流、换局、回主菜单几条路都能给文件收尾
//! - 每 50 包 flush 一次：gzip 把数据缓存在内存里，进程被杀时析构不执行，不 flush 就整段全丢
//! - 回到主菜单就收尾；没有 matchid 的包（主菜单心跳）不建文件
//! - 正在写的文件被外部删掉时，Windows 上写入照样返回 Ok，要自己查文件还在不在

use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use flate2::Compression;
use flate2::write::GzEncoder;
use serde::Serialize;
use tauri::Manager;

use crate::log::Level;
use crate::logf;

const FLUSH_EVERY: u32 = 50;

/// 多久没收到包就给当前文件收尾。必须长过 GSI 心跳（gsicfg.rs 里是 10 秒），否则暂停时会把一局切成几段
const IDLE_SECS: u64 = 40;

struct Recorder {
    sink: Option<GzEncoder<std::fs::File>>,
    since_flush: u32,
    /// 当前文件写了多少包（主窗口显示用）
    packets: u64,
    match_id: Option<String>,
}

static REC: Mutex<Recorder> = Mutex::new(Recorder { sink: None, since_flush: 0, packets: 0, match_id: None });
/// 最后一次写入的 unix 秒，看门狗靠它判断断流；0 表示还没写过
static LAST_WRITE: AtomicU64 = AtomicU64::new(0);
/// 正在写的那个文件
static CURRENT: Mutex<Option<PathBuf>> = Mutex::new(None);
/// 录制目录，init 时定下来
static DIR: Mutex<Option<PathBuf>> = Mutex::new(None);

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 主菜单的包：没有 `map`，`player` 是空对象、或者只说自己在主菜单（`activity: "menu"`）。
/// 判法和 helper2 一致（那边核对过十三份录制）
fn is_menu(v: &serde_json::Value) -> bool {
    v.get("map").is_none()
        && v.get("player").and_then(|p| p.as_object()).is_some_and(|o| {
            o.is_empty() || o.get("activity").and_then(|a| a.as_str()) == Some("menu")
        })
}

/// 这一包说自己属于哪一局。`"0"` 和空串当作"不知道"（主菜单、英雄演示就是这样）。
/// 要拼进文件名，所以只认纯数字：带 `..\` 之类的能把文件挪出录制目录
fn match_id(v: &serde_json::Value) -> Option<String> {
    let s = v.get("map")?.get("matchid")?.as_str()?;
    if s.is_empty() || s == "0" || !s.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some(s.to_string())
}

fn map_desc(v: &serde_json::Value) -> String {
    let m = &v["map"];
    let name = m["name"].as_str().unwrap_or("?");
    let custom = m["customgamename"].as_str().unwrap_or("");
    if custom.is_empty() { format!("地图 {name}") } else { format!("地图 {name}，自定义游戏 {custom}") }
}

impl Recorder {
    /// 收尾。**唯一会调 `finish()` 的地方**：换局、回主菜单、断流、文件被删、写入出错、程序退出都汇到这里
    fn close(&mut self, why: &str) {
        let Some(enc) = self.sink.take() else { return };
        let path = CURRENT.lock().unwrap().take();
        let shown = path.map(|p| p.display().to_string()).unwrap_or_default();
        match enc.finish() {
            Ok(_) => logf!(Level::Info, "[record] 收尾（{why}，{} 包）：{shown}", self.packets),
            Err(e) => logf!(Level::Error, "[record] 收尾失败（{why}）: {e}"),
        }
        self.since_flush = 0;
        self.match_id = None;
    }

    fn open(&mut self, id: &str, v: &serde_json::Value) {
        let Some(dir) = DIR.lock().unwrap().clone() else { return };
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join(format!("raw_{}_m{id}.jsonl.gz", now()));
        match std::fs::File::create(&path) {
            Ok(f) => {
                logf!(Level::Info, "[record] 开始录制（{}）：{}", map_desc(v), path.display());
                *CURRENT.lock().unwrap() = Some(path);
                self.sink = Some(GzEncoder::new(f, Compression::default()));
                self.since_flush = 0;
                self.packets = 0;
                self.match_id = Some(id.to_string());
            }
            Err(e) => logf!(Level::Error, "[record] 建文件失败: {e}"),
        }
    }
}

/// 定下录制目录、起看门狗。必须在 GSI 起来之前调用
pub fn init(app: &tauri::AppHandle) {
    *DIR.lock().unwrap() = app.path().app_config_dir().ok().map(|d| d.join("records"));
    watchdog();
}

/// 写一包（gsi.rs 拿掉 auth 之后调用）。文件在这里懒建
pub fn write(v: &serde_json::Value) {
    let mut r = REC.lock().unwrap();
    if r.sink.is_some() && is_menu(v) {
        r.close("回到主菜单");
        return;
    }
    // **两个都是真 matchid 且不相等**才算换局：GSI 推的是增量，map 段可能整包缺席
    let id = match_id(v);
    if let (Some(new), Some(cur)) = (id.as_deref(), r.match_id.as_deref()) {
        if new != cur {
            r.close("换局");
        }
    }
    if r.sink.is_none() {
        let Some(id) = id.as_deref() else { return };
        r.open(id, v);
    }
    let line = v.to_string();
    let Some(enc) = r.sink.as_mut() else { return };
    if writeln!(enc, "{line}").is_err() {
        r.close("写入失败");
        return;
    }
    LAST_WRITE.store(now(), Ordering::Relaxed);
    r.packets += 1;
    r.since_flush += 1;
    if r.since_flush >= FLUSH_EVERY {
        r.since_flush = 0;
        let failed = r.sink.as_mut().is_some_and(|e| e.flush().is_err());
        if failed {
            r.close("flush 失败");
        }
    }
}

/// 程序退出时收尾，挂在 `RunEvent::Exit` 上：`app.exit()` 不跑析构，不在这里 finish 会丢掉最后没 flush 的一段
pub fn shutdown() {
    REC.lock().unwrap().close("程序退出");
}

/// 看门狗：2 秒一跳，管断流和文件被删
fn watchdog() {
    std::thread::spawn(|| loop {
        std::thread::sleep(std::time::Duration::from_secs(2));
        let last = LAST_WRITE.load(Ordering::Relaxed);
        let idle = last != 0 && now().saturating_sub(last) >= IDLE_SECS;
        let mut r = REC.lock().unwrap();
        if r.sink.is_none() {
            continue;
        }
        if idle {
            r.close("断流");
        } else if CURRENT.lock().unwrap().as_deref().is_some_and(|p| !p.exists()) {
            logf!(Level::Error, "[record] 录制文件不见了（被外部删除？），之前写的那段已经丢失；换新文件继续");
            r.close("文件被删");
        }
    });
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordStatus {
    dir: Option<String>,
    /// 正在写的文件名，没在录就是 None
    current: Option<String>,
    packets: u64,
    /// 目录里一共几个录制文件、多大
    files: usize,
    bytes: u64,
}

#[tauri::command]
pub fn record_status() -> RecordStatus {
    let dir = DIR.lock().unwrap().clone();
    let (mut files, mut bytes) = (0, 0);
    if let Some(rd) = dir.as_ref().and_then(|d| std::fs::read_dir(d).ok()) {
        for e in rd.flatten() {
            let name = e.file_name();
            let name = name.to_string_lossy();
            if name.starts_with("raw_") && name.ends_with(".jsonl.gz") {
                files += 1;
                bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    let current = CURRENT
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().into_owned());
    let packets = if current.is_some() { REC.lock().unwrap().packets } else { 0 };
    RecordStatus { dir: dir.map(|d| d.display().to_string()), current, packets, files, bytes }
}

/// 在资源管理器里打开录制目录（没有就先建）
#[tauri::command]
pub fn open_records_dir() {
    let Some(dir) = DIR.lock().unwrap().clone() else { return };
    let _ = std::fs::create_dir_all(&dir);
    if let Err(e) = std::process::Command::new("explorer").arg(&dir).spawn() {
        logf!(Level::Error, "[record] 打开目录失败: {e}");
    }
}
