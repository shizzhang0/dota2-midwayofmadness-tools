//! 覆盖层**只有小图标和展开的面板吃鼠标**，其余地方照常穿透到游戏。
//! 移植自 dota2-game-helper2 的 `hittest.rs`（那边是编辑态的设置卡片）。
//!
//! Tauri 只能整窗切换穿透，没法只放开一块区域，所以这里轮询鼠标位置：
//! 鼠标在前端报过来的矩形里就关掉穿透，离开就恢复。矩形由 `ui/js/overlay.js` 的 `reportRects`
//! 在显示 / 隐藏、展开 / 收起、拖动、面板尺寸变化时报过来；覆盖层藏起来时报空，整窗穿透。
//!
//! **按住左键时不切**：拖小图标拖得快，鼠标可能跑到还没更新的矩形外面，这时切成穿透，
//! 松手那一下就落进游戏里了；反过来在游戏里按住左键框选时划过图标，也不能半路把鼠标截走。
//! 所以只有左键松开时才按鼠标位置重新判。
//!
//! 窗口本身是 `focusable: false`（tauri.conf.json，Windows 上是 WS_EX_NOACTIVATE）：
//! 点图标、点面板都不会把焦点从 Dota 抢过来，点完直接按技能键就行。

use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

/// 吃鼠标的矩形，窗口客户区里的**物理像素**（前端乘过 devicePixelRatio）：[x, y, w, h]。
/// 小图标一块，面板展开时再加一块；分开报，免得两块之间的空当也挡住游戏
static RECTS: Mutex<Vec<[f64; 4]>> = Mutex::new(Vec::new());

/// 矩形往外放这么多物理像素再判，免得贴着边缘时一会儿穿透一会儿不穿透
const MARGIN: f64 = 6.0;

#[tauri::command]
pub fn set_hit_rects(rects: Vec<[f64; 4]>) {
    *RECTS.lock().unwrap() = rects;
}

pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        // 上一次实际设下去的值。启动时 main.rs 已经设成穿透
        let mut applied = true;
        // 窗口客户区左上角的屏幕坐标。窗口启动时铺满主屏、之后不再挪；有矩形时才读，没有就清掉，
        // 下次有矩形再读一次（换了主显示器之类的情况下次显示时就跟上了）
        let mut origin: Option<(f64, f64)> = None;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(30));
            let Some(w) = app.get_webview_window("overlay") else { continue };
            let rects = RECTS.lock().unwrap().clone();
            let ignore = if rects.is_empty() {
                // 没东西可点一律穿透，按没按左键都一样：图标刚藏起来就不该再截鼠标
                origin = None;
                true
            } else {
                if origin.is_none() {
                    origin = w.inner_position().ok().map(|p| (p.x as f64, p.y as f64));
                }
                let inside = origin.is_some_and(|(ox, oy)| {
                    let mut pt = POINT::default();
                    unsafe { GetCursorPos(&mut pt) }.is_ok() && {
                        let (px, py) = (pt.x as f64 - ox, pt.y as f64 - oy);
                        rects.iter().any(|[x, y, rw, rh]| {
                            px >= x - MARGIN && px <= x + rw + MARGIN && py >= y - MARGIN && py <= y + rh + MARGIN
                        })
                    }
                });
                let held = (unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } as u16 & 0x8000) != 0;
                if held { applied } else { !inside }
            };
            if applied != ignore && w.set_ignore_cursor_events(ignore).is_ok() {
                applied = ignore;
            }
        }
    });
}
