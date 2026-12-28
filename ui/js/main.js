/** 主窗口：自定义标题栏（titlebar.js）、左侧导航与四页百科（desk.js，不跟着对局走）。
 *  GSI 在左栏底部以状态灯展示连接状态，仅在出问题、要用户动手时在顶部展示一条提示。 */
import { invoke, listen, reportErrors, STALE_MS } from "./source.js";
import { initTitlebar } from "./titlebar.js";
import { initDesk } from "./desk.js";

reportErrors();
initTitlebar();
initDesk();

const $ = (id) => document.getElementById(id);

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

// "收没收到数据"按多久没收到包算，断了是不会有事件来的，所以每秒算一次；
// 监听线程可能比页面晚一点起来，GSI 状态隔几秒取一次
setInterval(render, 1000);
refreshStatus();
setInterval(refreshStatus, 3000);
