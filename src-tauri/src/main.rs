#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod foreground;
mod gsi;
mod gsicfg;
mod hittest;
mod log;
mod record;

use tauri::{Manager, WindowEvent};

use crate::log::Level;

fn main() {
    tauri::Builder::default()
        // **必须是第一个插件**：要赶在别的插件做任何事之前判掉第二个进程。
        // 第二个进程抢不到 GSI 端口，屏幕上还会叠两层覆盖层，所以只让它把已有的主窗口提到前面
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            logf!(Level::Info, "[instance] 又启动了一次，把主窗口提到前面");
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .setup(|app| {
            log::init(app.handle()); // 必须最先，否则其他模块的启动日志会丢
            logf!(Level::Info, "[app] 启动 v{}", env!("CARGO_PKG_VERSION"));

            // 覆盖层铺满主显示器、先整窗鼠标穿透；只有小图标和面板吃鼠标，由 hittest.rs 按鼠标位置切。
            // 内容由前端按"Dota 在前台 + 在迷乱奇境对局里"决定显不显示
            let ov = app.get_webview_window("overlay").unwrap();
            if let Some(mon) = ov.primary_monitor()? {
                ov.set_position(*mon.position())?;
                ov.set_size(*mon.size())?;
            }
            ov.set_ignore_cursor_events(true)?;

            record::init(app.handle()); // 必须在 gsi 之前：第一包来的时候录制目录得已经定下来
            gsi::spawn(app.handle().clone());
            foreground::spawn(app.handle().clone());
            hittest::spawn(app.handle().clone());
            gsicfg::ensure_cfg();
            Ok(())
        })
        // 覆盖层没有标题栏、不在任务栏，主窗口关掉后用户就没法退出了，所以主窗口关闭 = 退出程序。
        // 以后加了托盘常驻，这里改成"关窗口收进托盘"
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .invoke_handler(tauri::generate_handler![
            gsi::gsi_status,
            foreground::dota_front,
            hittest::set_hit_rects,
            record::record_status,
            record::open_records_dir,
            log::log_front
        ])
        .build(tauri::generate_context!())
        .expect("tauri build")
        // 关主窗口走的是 app.exit()，析构不会执行：不在这里收尾，录制最后没 flush 的那一段就丢了
        .run(|_app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                record::shutdown();
            }
        });
}
