/** 主窗口：自定义标题栏（titlebar.js）、左侧导航与四页百科（desk.js，不跟着对局走），
 *  以及左下角覆盖层开关浮卡（ovprefs.js）与 GSI 状态指示灯。 */
import { invoke, listen, reportErrors, STALE_MS } from "./source.js";
import { initTitlebar } from "./titlebar.js";
import { initDesk } from "./desk.js";
import { saveOverlayPrefs, watchOverlayPrefs } from "./ovprefs.js";

const $ = (id) => document.getElementById(id);

reportErrors();
initTitlebar();
initDesk();
initOverlayControls();

let lastAt = 0;
let status = null;

listen("gsi", () => {
  lastAt = Date.now();
  render(); // 不等下一秒的定时器，包一到状态就跟上
});

function render() {
  // 收到数据就说明 Dota 读到了配置，"要重启"的提示不用再显示
  const fresh = lastAt > 0 && Date.now() - lastAt < STALE_MS;
  const [text, cls] = notice(status, fresh);
  const n = $("notice");
  n.textContent = text;
  n.className = `notice ${cls}`;
  n.hidden = !text;

  // 左侧导航底部的 GSI 状态指示灯
  const pill = $("gsi-pill");
  if (pill) {
    let state = "idle";
    let tip = "GSI 检测中…";
    if (status) {
      if (status.listening === false || !status.cfg?.ok) {
        state = "bad";
        tip = text || "GSI 配置或端口异常";
      } else if (fresh) {
        state = "live";
        tip = `GSI 已连接（端口 ${status.port}），正在接收 Dota 2 对局数据`;
      } else if (status.cfg?.changed) {
        state = "warn";
        tip = "已写入 GSI 配置，请重启 Dota 2 以接收数据";
      } else {
        state = "ready";
        tip = `GSI 监听就绪（端口 ${status.port}），等待进入 Dota 2 对局`;
      }
    }
    pill.dataset.state = state;
    pill.title = tip;
  }
}

/** 左下角覆盖层控制浮卡：游戏内覆盖层总开关、N5 通关标识、洗牌助手 */
function initOverlayControls() {
  const btn = $("ov-cfg-btn");
  const pop = $("ov-pop");
  const pill = $("ov-state-pill");
  const swEnabled = $("ov-sw-enabled");
  const swClears = $("ov-sw-clears");
  const swShuffle = $("ov-sw-shuffle");
  if (!btn || !pop) return;

  let cur = { enabled: true, clears: true, shuffle: true };

  const sync = (p) => {
    cur = p;
    btn.dataset.enabled = String(p.enabled);
    btn.title = p.enabled ? "游戏内覆盖层：已开启（点击调整开关）" : "游戏内覆盖层：已关闭（点击开启）";
    pop.classList.toggle("is-off", !p.enabled);
    pill.textContent = p.enabled ? "已开启" : "已关闭";
    pill.classList.toggle("off", !p.enabled);
    swEnabled.setAttribute("aria-checked", String(p.enabled));
    swClears.setAttribute("aria-checked", String(p.clears));
    swShuffle.setAttribute("aria-checked", String(p.shuffle));
    swClears.disabled = !p.enabled;
    swShuffle.disabled = !p.enabled;
  };

  watchOverlayPrefs(sync);

  const toggleKey = (key) => {
    const next = saveOverlayPrefs({ [key]: !cur[key] });
    sync(next);
    // 关掉覆盖层或洗牌助手时，立刻通知 Rust 侧停止可能正在运行的洗牌抓屏
    if (!next.enabled || !next.shuffle) {
      invoke("shuffle_stop").catch(() => {});
    }
  };

  swEnabled.addEventListener("click", () => toggleKey("enabled"));
  swClears.addEventListener("click", () => toggleKey("clears"));
  swShuffle.addEventListener("click", () => toggleKey("shuffle"));

  const close = () => {
    pop.hidden = true;
    btn.setAttribute("aria-expanded", "false");
  };
  btn.addEventListener("click", () => {
    const open = pop.hidden;
    pop.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
  });
  document.addEventListener("pointerdown", (e) => {
    if (!pop.hidden && !e.target.closest("#ov-ctrl")) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !pop.hidden) close();
  });
}

/** 要提示的那一行和它的颜色，不用提示时返回空串 */
function notice(s, fresh) {
  if (!s) return ["", ""];
  if (s.listening === false) return [`GSI 端口 ${s.port} 监听失败，收不到游戏数据，覆盖层不会出现：${s.listenError}`, "bad"];
  const c = s.cfg;
  if (!c.ok) return [c.path ? `GSI 配置：${c.message}（${c.path}）` : `GSI 配置：${c.message}`, "bad"];
  // 已经收到数据就说明开着的 Dota 读到了配置（旧配置也行），不用再提示重启
  if (c.changed && !fresh) return ["已写入 GSI 配置。Dota 如果开着，要重启一次才收得到数据", "warn"];
  return ["", ""];
}

async function refreshStatus() {
  status = await invoke("gsi_status");
  render();
}

setInterval(render, 1000);
refreshStatus();
setInterval(refreshStatus, 3000);
