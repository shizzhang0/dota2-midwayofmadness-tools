//! 接收 Dota 2 Game State Integration 推送的状态，转成 `gsi` 事件发给所有窗口。
//!
//! 请求体上限、token 校验、先回 200 再处理的写法移植自 dota2-game-helper2 的 `gsi.rs`
//! （dota2-highlight-recorder 的 `crates/game/src/gsi.rs` 也是同一套）。

use std::io::Read;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::log::Level;
use crate::logf;

/// GSI 端口。**不能和你本机其他 GSI 工具撞**：Dota 会给 `gamestate_integration/` 里的每份配置都推包，
/// 已经占用的有 dota2-game-helper2 的 53000、dota2-highlight-recorder 的 2122（netcon 是 2121）。
/// 和 recorder 一样避开 Windows 的临时端口范围（49152–65535）。
/// 配置只在游戏启动时读，所以端口和 token 都是固定的：改了就得重启游戏
pub const PORT: u16 = 2123;

/// Dota 每包都会把配置里的 auth 段原样带回来，拿它认包。
/// 认的是"别的 GSI 工具误发到这个端口"，不是防攻击：token 写在开源的配置文件里
pub const AUTH_TOKEN: &str = "dota2-midwayofmadness-tools";

/// 一包的上限。Dota 的包是几 KB 到几十 KB，4MB 是"明显不是 Dota"
const MAX_BODY: usize = 4 * 1024 * 1024;

/// 监听结果：`None` = 还没起，`Some(Err)` = 端口被占等原因没起来。主窗口拿它显示状态
static LISTEN: Mutex<Option<Result<(), String>>> = Mutex::new(None);
/// 最近一包 GSI 里的 `(matchid, hero)`，仅用于日志关联对局
static LATEST_CTX: Mutex<(String, String)> = Mutex::new((String::new(), String::new()));

pub fn latest_match_ctx() -> (String, String) {
    LATEST_CTX.lock().map(|g| g.clone()).unwrap_or_default()
}

enum Auth { Ok, Missing, Wrong }

/// 没带 auth 段的放行（只警告一次）：改过配置而 Dota 还开着时，这一局 Dota 一直按旧配置发。
/// 带了 auth 但 token 不对的才丢
fn check_auth(v: &serde_json::Value) -> Auth {
    match v.get("auth") {
        None => Auth::Missing,
        Some(a) if a.get("token").and_then(|t| t.as_str()) == Some(AUTH_TOKEN) => Auth::Ok,
        Some(_) => Auth::Wrong,
    }
}

/// 监听 GSI 推送。收包先回 200 再处理，绝不让游戏等待
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        let server = match tiny_http::Server::http(("127.0.0.1", PORT)) {
            Ok(s) => s,
            Err(e) => {
                logf!(Level::Error, "[gsi] 无法监听 {PORT}: {e}");
                *LISTEN.lock().unwrap() = Some(Err(e.to_string()));
                return;
            }
        };
        *LISTEN.lock().unwrap() = Some(Ok(()));
        logf!(Level::Info, "[gsi] 监听 http://127.0.0.1:{PORT}");
        let (mut warned_missing, mut wrong) = (false, 0u32);
        for mut req in server.incoming_requests() {
            // 先看声明的长度，超了直接拒；读的时候再用 take 限一道，chunked 或谎报长度都不会读超
            if req.body_length().is_some_and(|n| n > MAX_BODY) {
                logf!(Level::Warn, "[gsi] 丢弃一个 {} 字节的请求（上限 {MAX_BODY}）", req.body_length().unwrap_or(0));
                let _ = req.respond(tiny_http::Response::from_string("too large").with_status_code(413));
                continue;
            }
            let mut body = String::new();
            let _ = req.as_reader().take(MAX_BODY as u64 + 1).read_to_string(&mut body);
            let _ = req.respond(tiny_http::Response::from_string("ok"));
            if body.len() > MAX_BODY {
                logf!(Level::Warn, "[gsi] 丢弃一个超过 {MAX_BODY} 字节的请求");
                continue;
            }
            let mut v = match serde_json::from_str::<serde_json::Value>(&body) {
                Ok(v) => v,
                Err(e) => {
                    logf!(Level::Error, "[gsi] JSON 解析失败: {e}");
                    continue;
                }
            };
            match check_auth(&v) {
                Auth::Ok => {}
                Auth::Missing => {
                    if !warned_missing {
                        warned_missing = true;
                        logf!(Level::Warn, "[gsi] 包里没有 auth 段：Dota 还在用旧的 GSI 配置，重启 Dota 后生效（先照收）");
                    }
                }
                Auth::Wrong => {
                    // 只记第 1 包和之后每 100 包一条：误发的东西往往是连着来的
                    if wrong % 100 == 0 {
                        logf!(Level::Warn, "[gsi] auth.token 不对，丢弃（第 {} 包）", wrong + 1);
                    }
                    wrong += 1;
                    continue;
                }
            }
            // token 认完就拿掉，前端用不着
            if let Some(o) = v.as_object_mut() {
                o.remove("auth");
            }
            let mid = v
                .get("map")
                .and_then(|m| m.get("matchid"))
                .and_then(|id| {
                    id.as_str()
                        .map(str::to_owned)
                        .or_else(|| id.as_u64().map(|n| n.to_string()))
                })
                .unwrap_or_default();
            let hero = v
                .get("hero")
                .and_then(|h| h.get("name"))
                .and_then(|n| n.as_str())
                .unwrap_or_default()
                .strip_prefix("npc_dota_hero_")
                .unwrap_or_default()
                .to_owned();
            if let Ok(mut ctx) = LATEST_CTX.lock() {
                *ctx = (mid, hero);
            }
            let _ = app.emit("gsi", v);
        }
    });
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GsiStatus {
    port: u16,
    /// `None` = 监听线程还没起来
    listening: Option<bool>,
    listen_error: Option<String>,
    cfg: crate::gsicfg::CfgStatus,
}

/// 主窗口显示的 GSI 状态：端口有没有监听上、配置文件写在哪
#[tauri::command]
pub fn gsi_status() -> GsiStatus {
    let listen = LISTEN.lock().unwrap().clone();
    GsiStatus {
        port: PORT,
        listening: listen.as_ref().map(|r| r.is_ok()),
        listen_error: listen.and_then(|r| r.err()),
        cfg: crate::gsicfg::status(),
    }
}
