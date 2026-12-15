/** 主窗口：GSI 连接状态、对局概要、英雄查询、最新一包的原始数据。
 *  原始数据是给开发阶段摸底用的：活动模式里 GSI 到底推哪些字段，要实际进一局看。 */
import { invoke, listen, reportErrors, STALE_MS, shortState, formatClock } from "./source.js";
import { initPools, heroLabel } from "./pools.js";

reportErrors();
initPools();

const $ = (id) => document.getElementById(id);

let count = 0;
let lastAt = 0;
let last = null;
let rawDirty = false;

function setText(id, text, cls) {
  const el = $(id);
  el.textContent = text;
  el.className = cls || "";
}

async function refreshStatus() {
  const s = await invoke("gsi_status");
  if (!s) return;
  if (s.listening === null) setText("listen", `127.0.0.1:${s.port} 启动中…`);
  else if (s.listening) setText("listen", `127.0.0.1:${s.port}`, "ok");
  else setText("listen", `127.0.0.1:${s.port} 监听失败：${s.listenError}`, "bad");

  const c = s.cfg;
  setText("cfg", c.path ? `${c.message}\n${c.path}` : c.message, c.ok ? (c.changed ? "warn" : "ok") : "bad");

  const r = await invoke("record_status");
  if (!r) return;
  const total = `目录里共 ${r.files} 个文件，${formatBytes(r.bytes)}`;
  if (r.current) setText("rec", `正在录：${r.current}（${r.packets} 包）\n${total}`, "ok");
  else setText("rec", `进入对局后自动开始\n${total}`);
}

function formatBytes(n) {
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

$("open-rec").addEventListener("click", () => invoke("open_records_dir"));

function renderSummary(p) {
  const map = p.map || {};
  setText("g-mode", map.customgamename || map.name || "—");
  setText("g-state", shortState(map.game_state) || "—");
  setText("g-clock", formatClock(map.clock_time) || "—");
  const hero = p.hero?.name || "";
  setText("g-hero", heroLabel(hero) || hero.replace(/^npc_dota_hero_/, "") || "—");
  setText("g-match", map.matchid && map.matchid !== "0" ? map.matchid : "—");
  $("sections").textContent = Object.keys(p).join(" · ");
}

listen("gsi", (p) => {
  count += 1;
  lastAt = Date.now();
  last = p;
  rawDirty = true;
  renderSummary(p);
  renderConn(); // 不等下一秒的定时器，包一到状态就跟上
});

// 原始数据最多半秒刷一次：开了 minimap 一包能有好几 KB，每包都 stringify 没必要
setInterval(() => {
  if (!rawDirty || !last || $("pause").checked || !$("raw").closest("details").open) return;
  rawDirty = false;
  $("raw").textContent = JSON.stringify(last, null, 2);
}, 500);

// 连接状态按"多久没收到包"算，所以除了收包时还要每秒算一次：断了是不会有事件来的
setInterval(renderConn, 1000);

function renderConn() {
  const fresh = lastAt && Date.now() - lastAt < STALE_MS;
  const conn = $("conn");
  conn.textContent = fresh ? "Dota 已连接" : "未连接";
  conn.className = fresh ? "pill on" : "pill";
  if (count) {
    const ago = Math.round((Date.now() - lastAt) / 1000);
    setText("packets", `${count} 包，最近一包 ${ago} 秒前`, fresh ? "ok" : "warn");
  }
}

// 监听线程可能比页面晚一点起来，状态隔几秒取一次
refreshStatus();
setInterval(refreshStatus, 3000);
