/** 和 Rust 侧打交道的唯一入口。
 *
 *  Tauri 里走 `__TAURI__`（tauri.conf.json 开了 withGlobalTauri，不需要打包器）；
 *  在浏览器里直接打开页面调样式时没有 `__TAURI__`，改用 fake.js 的假数据，页面代码不用分两套。 */
import { fakeInvoke, fakeListen } from "./fake.js";

export const isTauri = () => !!window.__TAURI__;

export function invoke(cmd, args) {
  if (isTauri()) return window.__TAURI__.core.invoke(cmd, args);
  return Promise.resolve(fakeInvoke(cmd, args));
}

/** 事件：`gsi`（每个 GSI 包，payload 是解析好的 JSON）、`dota-front`（Dota 是否在前台，变了才发） */
export function listen(event, cb) {
  if (isTauri()) {
    window.__TAURI__.event.listen(event, (e) => cb(e.payload));
    return;
  }
  fakeListen(event, cb);
}

/** 前端异常转发到 Rust 日志。正式版没有开发者工具，不转发的话出错就是界面空白、无声无息 */
export function reportErrors() {
  if (!isTauri()) return;
  const send = (msg) => invoke("log_front", { level: "error", msg }).catch(() => {});
  window.addEventListener("error", (e) => send(`${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener("unhandledrejection", (e) => send(`unhandled rejection: ${e.reason}`));
}

/** 多久没收到包就算断开。GSI 配置里 heartbeat 是 10 秒，留 5 秒余量 */
export const STALE_MS = 15000;
