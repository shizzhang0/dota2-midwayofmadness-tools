/** 主窗口自己画的标题栏（tauri.conf.json 里主窗口 decorations: false，没有系统标题栏）。
 *
 *  拖动、双击最大化由 Tauri 自带的脚本做：标题栏上有 data-tauri-drag-region="deep"，
 *  里面的按钮（导航、窗口按钮）点了是按钮，不会拖。
 *  权限在 src-tauri/capabilities/main-window.json，只给主窗口。
 *  浏览器里直接打开页面调样式时没有 __TAURI__，三个按钮什么都不做。 */
import { isTauri, invoke, listen } from "./source.js";

export function initTitlebar() {
  const win = isTauri() ? window.__TAURI__.window.getCurrentWindow() : null;
  const $ = (id) => document.getElementById(id);
  const max = $("win-max");
  const shuf = $("tb-shuffle");

  $("win-min").addEventListener("click", () => win?.minimize());
  max.addEventListener("click", () => win?.toggleMaximize());
  $("win-close").addEventListener("click", () => win?.close());

  // 标题栏快速启动/停止神秘洗牌助手（方便在回放里没有 GSI 对局包时直接测试）
  if (shuf) {
    let phase = "idle";
    const syncShuf = (st) => {
      phase = st?.phase || "idle";
      const on = phase !== "idle";
      shuf.classList.toggle("on", on);
      shuf.textContent = on ? "停止洗牌" : "洗牌助手";
    };
    shuf.addEventListener("click", () => {
      const stop = phase !== "idle";
      if (stop) syncShuf({ phase: "idle" });
      invoke(stop ? "shuffle_stop" : "shuffle_start").catch(() => {});
    });
    listen("shuffle-state", syncShuf);
    invoke("shuffle_status").then(syncShuf, () => {});
  }

  // 最大化时按钮换成"还原"的图标；拖到屏幕顶上、双击标题栏也会变，所以跟着窗口大小变化查一次
  const sync = async () => {
    const on = win ? await win.isMaximized().catch(() => false) : false;
    document.body.classList.toggle("maximized", on);
    max.title = on ? "还原" : "最大化";
    max.setAttribute("aria-label", max.title);
  };
  win?.onResized(sync);
  sync();
}
