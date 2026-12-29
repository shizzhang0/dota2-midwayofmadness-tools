//! 轮询前台窗口是不是 Dota，结果变了才发 `dota-front` 事件。覆盖层拿它决定显不显示：
//! 切到浏览器、桌面时 Dota 照样在后台推包，不判前台的话面板就压在别的程序上面。
//! 移植自 dota2-game-helper2 的 `foreground.rs`。
//!
//! **按进程名认 `dota2.exe`**，不认窗口标题或类名：标题随语言变、类名是 SDL 的通用名。
//! 只读、不注入：拿到 pid 后只用 `PROCESS_QUERY_LIMITED_INFORMATION` 读 exe 路径，
//! 和任务管理器显示进程名是同一个权限级别。
//!
//! **前台是覆盖层自己时维持原状**：覆盖层的小图标和面板能点，窗口设了不抢焦点（hittest.rs），
//! 正常不会跑到前台；万一跑到了，也不能因为"前台不是 Dota"把面板藏了。
//! 和 helper2 不同的是这里还有主窗口：helper2 认的是"前台是本进程"，搬过来后主窗口在前台时
//! 覆盖层也照样显示，盖在主窗口上（2026-12-14 实测）。所以按覆盖层的窗口句柄认，主窗口算"不是 Dota"。

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager};
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
use windows::core::PWSTR;

use crate::log::Level;
use crate::logf;

/// 初值为真：还没轮询到之前宁可显示
static DOTA_FRONT: AtomicBool = AtomicBool::new(true);

/// 250ms 一次：切回游戏时面板最多晚四分之一秒出现，察觉不到
const POLL_MS: u64 = 250;

enum Front {
    Dota,
    Overlay,
    Other,
}

/// `overlay` 是覆盖层窗口的句柄（按整数比，裸指针不能跨线程）
fn front(overlay: isize) -> Front {
    // SAFETY: 都是只读查询；句柄用完就关
    unsafe {
        let hwnd = GetForegroundWindow();
        // 前台为空：Alt+Tab 切换的那一瞬间、锁屏时都会这样，按"不是 Dota"算
        if hwnd.0.is_null() {
            return Front::Other;
        }
        if hwnd.0 as isize == overlay {
            return Front::Overlay;
        }
        // 主窗口不用特判：下面按进程名认，本程序的 exe 不是 dota2.exe，自然算 Other
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 {
            return Front::Other;
        }
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return Front::Other;
        };
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(h);
        if !ok {
            return Front::Other;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let name = path.rsplit(['\\', '/']).next().unwrap_or("");
        if name.eq_ignore_ascii_case("dota2.exe") { Front::Dota } else { Front::Other }
    }
}

#[tauri::command]
pub fn dota_front() -> bool {
    DOTA_FRONT.load(Ordering::Relaxed)
}

pub fn spawn(app: AppHandle) {
    let overlay = app
        .get_webview_window("overlay")
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize)
        .unwrap_or(0);
    std::thread::spawn(move || {
        let mut cur: Option<bool> = None;
        let mut last_mon: Option<((i32, i32), (u32, u32))> = None;
        let mut sync_ticks = 0u32;
        loop {
            let now = match front(overlay) {
                Front::Dota => true,
                Front::Other => false,
                Front::Overlay => cur.unwrap_or(true),
            };
            let switched = cur != Some(now);
            if switched {
                cur = Some(now);
                DOTA_FRONT.store(now, Ordering::Relaxed);
                let _ = app.emit("dota-front", now);
                logf!(Level::Debug, "[foreground] Dota 在前台 = {now}");
            }
            // Dota 切回前台或运行中每 ~2s 校验一次主屏尺寸/位置，适配中途改分辨率、换缩放或切换主屏
            if now
                && (switched || sync_ticks % 8 == 0)
                && let Some(w) = app.get_webview_window("overlay")
                && let Ok(Some(mon)) = w.primary_monitor()
            {
                let pos = *mon.position();
                let size = *mon.size();
                let geom = ((pos.x, pos.y), (size.width, size.height));
                if last_mon != Some(geom) {
                    if last_mon.is_some() {
                        logf!(
                            Level::Info,
                            "[foreground] 主屏几何变化，同步覆盖层至 {}x{} @ ({},{})",
                            size.width,
                            size.height,
                            pos.x,
                            pos.y
                        );
                    }
                    let _ = w.set_position(pos);
                    let _ = w.set_size(size);
                    last_mon = Some(geom);
                }
            }
            sync_ticks = sync_ticks.wrapping_add(1);
            std::thread::sleep(std::time::Duration::from_millis(POLL_MS));
        }
    });
}
