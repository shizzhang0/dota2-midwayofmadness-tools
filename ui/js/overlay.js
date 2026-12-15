/** 游戏内覆盖层。窗口铺满主显示器、整窗鼠标穿透（main.rs），这里只管画什么、显不显示。
 *
 *  显示条件：Dota 在前台、并且最近收到过带 map 段的包（在对局里）。
 *  覆盖层点不了，所以只放已经筛好的东西：在迷乱奇境里、选了英雄之后，按这个英雄的池子和
 *  身上（含背包、储藏处）已有的物品，列出凑得最多的古董和装备、还差什么。
 *  随便翻、随便查是桌面端的事。 */
import { invoke, listen, reportErrors, STALE_MS, formatClock } from "./source.js";
import { loadPools, isEventMap, ownedItems, inProgress, itemIcon, heroIcon } from "./pooldata.js";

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

function img(src, cls) {
  const e = el(src ? "img" : "span", src ? cls : `${cls} noimg`);
  if (src) e.src = src;
  return e;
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
  const icon = (id, cls) => img(itemIcon(data, id), cls);
  $("panel-hero").replaceChildren(img(heroIcon(data, hero), "portrait"), el("span", "hero-name", h.name));
  const body = $("panel-body");
  body.replaceChildren();

  const antiques = inProgress(h.antiques, items, owned).slice(0, MAX_ANTIQUES);
  body.append(el("div", "title", antiques.length ? "古董 · 凑得最多的" : "本英雄的古董"));
  if (antiques.length) antiques.forEach((p) => body.append(progressRow(p, name, icon)));
  else body.append(iconList(h.antiques, name, icon));

  const pool = inProgress(h.items, items, owned).slice(0, MAX_ITEMS);
  if (pool.length) {
    body.append(el("div", "title", "装备池 · 凑得最多的"));
    pool.forEach((p) => body.append(progressRow(p, name, icon)));
  }

  const ups = Object.entries(h.offerUpgrades || {});
  if (ups.length) {
    body.append(el("div", "title", "特惠升级（本英雄）"));
    const list = el("div", "ups");
    for (const [from, to] of ups) {
      const u = el("div", "up");
      u.append(icon(from, "ic-sm"), el("span", "arrow", "→"), icon(to, "ic-sm"), el("span", null, name(to)));
      list.append(u);
    }
    body.append(list);
  }
  if (h.exclusiveSouvenirs.length) {
    body.append(el("div", "title", "专属纪念品"));
    body.append(iconList(h.exclusiveSouvenirs, name, icon, "sq"));
  }
}

/** 两列的"图标 + 名字"列表 */
function iconList(ids, name, icon, extra = "") {
  const list = el("div", "icon-list");
  for (const id of ids) {
    const e = el("div", "icon-item");
    e.append(icon(id, `ic-sm ${extra}`), el("span", null, name(id)));
    list.append(e);
  }
  return list;
}

/** 一行进度：左边古董 / 装备图标，右边名字、百分比、进度条，下面是还差的配件图标和金币。
 *  还差的只画图标：商店刷出来的也是图标，对着找最快 */
function progressRow(p, name, icon) {
  const pct = Math.min(100, Math.round((p.have / p.total) * 100));
  const row = el("div", "row");
  const right = el("div", "row-main");
  const head = el("div", "row-head");
  head.append(el("span", "name", name(p.id)), el("span", "pct", `${pct}%`));
  const bar = el("div", "bar");
  bar.append(el("i"));
  bar.firstChild.style.width = `${pct}%`;

  const counts = new Map();
  for (const m of p.missing) counts.set(m, (counts.get(m) || 0) + 1);
  const miss = el("div", "miss");
  if (counts.size) {
    miss.append(el("span", "miss-label", "还差"));
    for (const [id, n] of counts) {
      const m = el("span", "miss-item");
      m.append(icon(id, "ic-xs"));
      if (n > 1) m.append(el("b", null, `×${n}`));
      miss.append(m);
    }
  } else {
    miss.append(el("span", "miss-label", "只差卷轴"));
  }
  const gold = p.total - p.have;
  if (gold > 0) miss.append(el("span", "gold", `${gold}`));
  right.append(head, bar, miss);
  row.append(icon(p.id, "ic-lg"), right);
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
