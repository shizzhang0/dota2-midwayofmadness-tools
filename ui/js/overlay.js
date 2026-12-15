/** 游戏内覆盖层。窗口铺满主显示器、整窗鼠标穿透（main.rs），这里只管画什么、显不显示。
 *
 *  显示条件：Dota 在前台、并且最近收到过带 map 段的包（在对局里）。
 *  覆盖层点不了，所以只放已经筛好的东西：在迷乱奇境里、选了英雄之后，按这个英雄的池子和
 *  身上（含背包、储藏处）已有的物品，列出凑得最多的古董和装备、还差什么。
 *  随便翻、随便查是桌面端的事。 */
import { invoke, listen, reportErrors, STALE_MS, formatClock } from "./source.js";
import { loadPools, isEventMap, ownedItems, inProgress } from "./pooldata.js";

reportErrors();

const MAX_ANTIQUES = 4;
const MAX_ITEMS = 3;

let front = true;
let lastAt = 0;
let last = null;
let data = null;
let shown = ""; // 上次画面板用的英雄 + 物品，没变就不重画

const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function update() {
  const inMatch = !!last?.map && Date.now() - lastAt < STALE_MS;
  document.body.classList.toggle("hidden", !(front && inMatch));
  if (inMatch) {
    const clock = formatClock(last.map.clock_time);
    $("badge-text").textContent = clock ? `Midway of Madness · ${clock}` : "Midway of Madness";
  }
}

function renderPanel() {
  const hero = last?.hero?.name;
  const h = data && isEventMap(last?.map) ? data.heroes[hero] : null;
  const owned = ownedItems(last?.items);
  const key = h ? `${hero}|${[...owned].map(([k, v]) => `${k}*${v}`).sort().join(",")}` : "";
  if (key === shown) return;
  shown = key;
  $("panel").hidden = !h;
  if (!h) return;

  const items = data.items;
  const name = (id) => items[id]?.name || id;
  $("panel-hero").textContent = h.name;
  const body = $("panel-body");
  body.replaceChildren();

  const antiques = inProgress(h.antiques, items, owned).slice(0, MAX_ANTIQUES);
  body.append(el("div", "title", antiques.length ? "古董 · 凑得最多的" : "本英雄的古董"));
  if (antiques.length) antiques.forEach((p) => body.append(progressRow(p, name)));
  else body.append(el("div", "names", h.antiques.map(name).join("、")));

  const pool = inProgress(h.items, items, owned).slice(0, MAX_ITEMS);
  if (pool.length) {
    body.append(el("div", "title", "装备池 · 凑得最多的"));
    pool.forEach((p) => body.append(progressRow(p, name)));
  }

  const ups = Object.entries(h.offerUpgrades || {});
  if (ups.length) {
    body.append(el("div", "title", "特惠升级（本英雄）"));
    body.append(el("div", "names", ups.map(([from, to]) => `${name(from)} → ${name(to)}`).join("、")));
  }
  if (h.exclusiveSouvenirs.length) {
    body.append(el("div", "title", "专属纪念品"));
    body.append(el("div", "names", h.exclusiveSouvenirs.map(name).join("、")));
  }
}

/** 一行进度：名字 + 百分比 + 进度条，下面是还差什么 */
function progressRow(p, name) {
  const pct = Math.min(100, Math.round((p.have / p.total) * 100));
  const row = el("div", "row");
  const head = el("div", "row-head");
  head.append(el("span", "name", name(p.id)), el("span", "pct", `${pct}%`));
  const bar = el("div", "bar");
  bar.append(el("i"));
  bar.firstChild.style.width = `${pct}%`;

  const counts = new Map();
  for (const m of p.missing) counts.set(m, (counts.get(m) || 0) + 1);
  const parts = [...counts].map(([id, n]) => (n > 1 ? `${name(id)}×${n}` : name(id)));
  const gold = p.total - p.have;
  const miss = parts.length ? `还差 ${parts.join("、")}` : "只差卷轴";
  row.append(head, bar, el("div", "miss", gold > 0 ? `${miss} · ${gold} 金` : miss));
  return row;
}

listen("dota-front", (v) => { front = v === true; update(); });
invoke("dota_front").then((v) => { front = v !== false; update(); }, () => {});

listen("gsi", (p) => {
  lastAt = Date.now();
  last = p;
  update();
  renderPanel();
});

loadPools().then((d) => {
  data = d;
  renderPanel();
});

// 断流也要能藏起来：断了不会再有包来触发 update
setInterval(update, 1000);
