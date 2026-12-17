/** 主窗口：自己画的标题栏（titlebar.js）、三页百科（desk.js，不跟着对局走），标题栏右边显示 Dota 连没连上。
 *  GSI 只在出问题、要用户动手时在顶上提示一行：端口监听失败、配置写不进去、配置刚写入而还没收到数据。 */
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
  const fresh = lastAt > 0 && Date.now() - lastAt < STALE_MS;
  const conn = $("conn");
  conn.textContent = fresh ? "Dota 已连接" : "未连接";
  conn.className = fresh ? "pill on" : "pill";

  const [text, cls] = notice(status, fresh);
  const n = $("notice");
  n.textContent = text;
  n.className = `notice ${cls}`;
  n.hidden = !text;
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

// 连接状态按"多久没收到包"算，断了是不会有事件来的，所以每秒算一次；
// 监听线程可能比页面晚一点起来，GSI 状态隔几秒取一次
setInterval(render, 1000);
refreshStatus();
setInterval(refreshStatus, 3000);
