//! 主窗口图标按系统图标尺寸从 exe 的图标资源里取，任务栏、Alt+Tab 里才清楚。
//!
//! Tauri 2.11（`tauri-codegen` 2.6）把 `icon.ico` 的**第一张**当默认窗口图标，我们的 ICO 第一张是 16×16，
//! 任务栏拿它放大到 32～48 像素，糊。Tauri 2.12 起改成按系统尺寸从图标资源里取
//! （`default_window_icon_from_app_icon_resource`），但要把 rust-version 提到 1.92；
//! 这里先自己做同样的事，升到 2.12 以后这个文件可以删。

use tauri::WebviewWindow;
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, ICON_BIG, ICON_SMALL, IMAGE_ICON, LR_DEFAULTCOLOR, LoadImageW, SM_CXICON, SM_CXSMICON,
    SM_CYICON, SM_CYSMICON, SendMessageW, WM_SETICON,
};
use windows::core::PCWSTR;

use crate::log::Level;
use crate::logf;

/// tauri-build 把 icon.ico 嵌成这个编号的图标资源（和 `IDI_APPLICATION` 同值）
const APP_ICON_ID: usize = 32512;

/// 大图标（任务栏、Alt+Tab）和小图标各按系统尺寸取一张，换掉 Tauri 设的 16×16
pub fn apply(window: &WebviewWindow) {
    let Ok(h) = window.hwnd() else { return };
    // tauri 和我们依赖的 windows crate 版本不同，HWND 不是同一个类型，按指针转
    let hwnd = HWND(h.0);
    unsafe {
        let Ok(module) = GetModuleHandleW(PCWSTR::null()) else { return };
        for (kind, cx, cy) in [(ICON_BIG, SM_CXICON, SM_CYICON), (ICON_SMALL, SM_CXSMICON, SM_CYSMICON)] {
            let (w, h) = (GetSystemMetrics(cx), GetSystemMetrics(cy));
            // 不带 LR_SHARED：图标归窗口用到程序退出，不用释放
            match LoadImageW(HINSTANCE(module.0), PCWSTR(APP_ICON_ID as *const u16), IMAGE_ICON, w, h, LR_DEFAULTCOLOR) {
                Ok(icon) => {
                    SendMessageW(hwnd, WM_SETICON, WPARAM(kind as usize), LPARAM(icon.0 as isize));
                }
                Err(e) => logf!(Level::Warn, "[icon] 取 {w}×{h} 的窗口图标失败：{e}"),
            }
        }
    }
}
