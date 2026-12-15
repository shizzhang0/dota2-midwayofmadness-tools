/** 游戏内覆盖层。窗口铺满主显示器，平时整窗鼠标穿透；只有小图标和展开的面板吃鼠标（hittest.rs），
 *  窗口也不抢焦点，点完直接按技能键就行。
 *
 *  显示条件：Dota 在前台、在迷乱奇境对局里。
 *  小图标按住能拖到任何位置，点一下展开 / 收起面板；位置、展开状态、分页、点开了哪几件都记在 localStorage。
 *  面板按当前英雄的池子列古董和装备，点开一件是它的合成路径，身上（含背包、储藏处）已有的标绿。
 *  随便翻、随便查是桌面端的事。 */
import { invoke, listen, reportErrors, STALE_MS } from "./source.js";
import { loadPools, isEventMap, ownedItems, buildTree, itemIcon, heroIcon } from "./pooldata.js";

reportErrors();

const STORE_KEY = "overlay.v1";
const GAP = 8; // 面板和小图标之间
const DRAG_PX = 4; // 按下后挪动超过这么多才算拖，不然算点
const TABS = ["antiques", "items", "souvenirs"];

let front = true;
let lastAt = 0;
let last = null;
let data = null;
let owned = new Map();
let shown = ""; // 上次画面板用的英雄 + 物品，没变就不重画

const saved = load();
const state = {
  x: Number.isFinite(saved.x) ? saved.x : null, // null = 默认位置（左边、屏幕 24% 高）
  y: Number.isFinite(saved.y) ? saved.y : null,
  open: saved.open === true,
  tab: TABS.includes(saved.tab) ? saved.tab : "antiques",
};
const expanded = new Set(Array.isArray(saved.expanded) ? saved.expanded : []);

const $ = (id) => document.getElementById(id);
const fab = $("fab");
const panel = $("panel");

function load() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY)) || {};
  } catch {
    return {};
  }
}

function save() {
  localStorage.setItem(STORE_KEY, JSON.stringify({ ...state, expanded: [...expanded] }));
}

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null) continue;
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c);
  return e;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const item = (id) => data?.items[id] || { name: id };
const name = (id) => item(id).name;

/** 物品图标；没有图标时占一个同样大小的空位 */
function icon(id, cls) {
  const src = data && itemIcon(data, id);
  if (id.startsWith("item_dark_carnival_relic_")) cls += " sq"; // 纪念品图是方的
  return src ? el("img", { class: cls, src, alt: "" }) : el("span", { class: `${cls} noimg` });
}

// ---------------------------------------------------------------- 显示、位置、鼠标区域

function visible() {
  const inMatch = !!last?.map && Date.now() - lastAt < STALE_MS;
  return front && inMatch && isEventMap(last.map);
}

function update() {
  document.body.classList.toggle("hidden", !visible());
  reportRects();
}

/** 小图标放到 state.x/y（夹在屏幕里），面板贴着它：图标在左半屏就往右开，在右半屏往左开 */
function place() {
  const W = innerWidth;
  const H = innerHeight;
  const size = fab.offsetWidth;
  state.x = clamp(state.x ?? 12, 0, W - size);
  state.y = clamp(state.y ?? Math.round(H * 0.24), 0, H - size);
  fab.style.left = `${state.x}px`;
  fab.style.top = `${state.y}px`;
  if (!panel.hidden) {
    const pw = panel.offsetWidth;
    const ph = panel.offsetHeight;
    const toRight = state.x + size / 2 < W / 2;
    panel.style.left = `${clamp(toRight ? state.x + size + GAP : state.x - GAP - pw, 0, W - pw)}px`;
    panel.style.top = `${clamp(state.y, 0, Math.max(0, H - ph))}px`;
  }
  reportRects();
}

let reported = "";

/** 把小图标、面板的矩形报给 Rust：只有这几块吃鼠标，其余地方穿透到游戏。藏起来时报空 */
function reportRects() {
  const rects = [];
  if (!document.body.classList.contains("hidden")) {
    for (const e of [fab, panel]) {
      if (e.hidden) continue;
      const r = e.getBoundingClientRect();
      rects.push([r.left, r.top, r.width, r.height].map((v) => Math.round(v * devicePixelRatio)));
    }
  }
  const key = JSON.stringify(rects);
  if (key === reported) return;
  reported = key;
  invoke("set_hit_rects", { rects }).catch(() => {});
}

// ---------------------------------------------------------------- 拖动、点开

let drag = null;

fab.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  fab.setPointerCapture(e.pointerId);
  drag = { sx: e.clientX, sy: e.clientY, x0: state.x, y0: state.y, moved: false };
});

fab.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.sx;
  const dy = e.clientY - drag.sy;
  if (!drag.moved && Math.hypot(dx, dy) < DRAG_PX) return;
  drag.moved = true;
  fab.classList.add("dragging");
  state.x = drag.x0 + dx;
  state.y = drag.y0 + dy;
  place();
});

fab.addEventListener("pointerup", () => {
  if (!drag) return;
  const moved = drag.moved;
  drag = null;
  fab.classList.remove("dragging");
  if (!moved) {
    state.open = !state.open;
    panel.hidden = !state.open;
    fab.classList.toggle("open", state.open);
    renderPanel(true);
  }
  place();
  save();
});

fab.addEventListener("pointercancel", () => {
  drag = null;
  fab.classList.remove("dragging");
});

for (const b of document.querySelectorAll("#tabs button")) {
  b.addEventListener("click", () => {
    state.tab = b.dataset.tab;
    save();
    renderPanel(true, false);
  });
}

new ResizeObserver(place).observe(panel);
window.addEventListener("resize", place);

// ---------------------------------------------------------------- 内容

function renderFab() {
  const hero = last?.hero?.name;
  const src = data && hero && heroIcon(data, hero);
  const cur = fab.firstElementChild;
  if (src && cur?.getAttribute("src") === src) return;
  fab.replaceChildren(src ? el("img", { src, alt: "" }) : el("span", { class: "fab-mark", text: "?" }));
}

/** 英雄、身上物品变了才重画；force 时（点开、换分页、展开一件）一定重画。keepScroll：留在原来的滚动位置 */
function renderPanel(force = false, keepScroll = true) {
  renderFab();
  const hero = last?.hero?.name;
  const h = data?.heroes[hero] || null;
  const key = `${hero}|${[...owned].map(([k, v]) => `${k}*${v}`).sort().join(",")}`;
  if (!force && key === shown) return;
  shown = key;
  if (panel.hidden) return;

  for (const b of document.querySelectorAll("#tabs button")) {
    b.classList.toggle("active", b.dataset.tab === state.tab);
  }
  const body = $("panel-body");
  const scroll = keepScroll ? body.scrollTop : 0;

  if (!h) {
    $("panel-head").replaceChildren(el("div", { class: "hero-name", text: "迷乱奇境" }));
    $("tabs").hidden = true;
    body.replaceChildren(el("p", { class: "empty", text: data ? "选好英雄后，这里列出它的古董和装备合成路径。" : "池子数据还没读出来。" }));
    return;
  }
  $("tabs").hidden = false;
  const portrait = heroIcon(data, hero);
  $("panel-head").replaceChildren(
    portrait ? el("img", { class: "portrait", src: portrait, alt: "" }) : null,
    el("div", {}, el("div", { class: "hero-name", text: h.name }), el("div", { class: "legend" }, el("i", { class: "own-dot" }), "身上已有（含背包、储藏处）")),
  );
  const tabCount = { antiques: h.antiques.length, items: h.items.length, souvenirs: h.exclusiveSouvenirs.length };
  for (const b of document.querySelectorAll("#tabs button")) {
    b.dataset.count = tabCount[b.dataset.tab] ?? "";
  }

  if (state.tab === "antiques") body.replaceChildren(...entries(h.antiques));
  else if (state.tab === "items") body.replaceChildren(...upgrades(h), ...entries(h.items));
  else body.replaceChildren(...souvenirs(h));
  body.scrollTop = scroll;
}

/** 一组目标：已有部分多的排前面，已经合成的排最后 */
function entries(ids) {
  return ids
    .map((id, i) => ({ id, i, tree: buildTree(id, data.items, owned), done: owned.has(id) }))
    .sort((a, b) => a.done - b.done || b.tree.value - a.tree.value || a.i - b.i)
    .map(entry);
}

function entry({ id, tree, done }) {
  const it = item(id);
  const open = expanded.has(id) && !!tree.children;
  const head = el(
    "div",
    {
      class: "entry-head",
      onclick: tree.children
        ? () => {
            if (expanded.has(id)) expanded.delete(id);
            else expanded.add(id);
            save();
            renderPanel(true);
          }
        : null,
    },
    icon(id, "ic-lg"),
    el(
      "div",
      { class: "entry-main" },
      el(
        "div",
        { class: "entry-title" },
        el("span", { class: "name", text: it.name }),
        done ? el("span", { class: "tag own", text: "已有" }) : null,
        it.cost ? el("span", { class: "cost", text: String(it.cost) }) : null,
      ),
      tree.children && !done ? strip(tree) : null,
    ),
    tree.children ? el("span", { class: "chev", text: open ? "▾" : "▸" }) : null,
  );
  return el("div", { class: `entry${open ? " open" : ""}${done ? " done" : ""}` }, head, open ? treeRows(tree) : null);
}

const mark = (n) => (n.owned ? "own" : n.value > 0 ? "part" : "");

/** 收起时标题下面那一排：直接配件的小图标，已有的绿框打勾，里面有一部分已有的绿虚线框 */
function strip(t) {
  return el(
    "div",
    { class: "strip" },
    t.children.map((c) => el("span", { class: `slot ${mark(c)}`, title: name(c.id) }, icon(c.id, "ic-xs"))),
    t.scroll ? el("span", { class: "plus-scroll", text: "+卷轴" }) : null,
  );
}

/** 展开后的合成路径：一行一件，往下缩进是它的配件；已有的不再往下拆 */
function treeRows(t) {
  const box = el("div", { class: "tree" });
  if (t.alts?.length) box.append(el("div", { class: "alts-line", text: `另一种配法可用：${t.alts.map(name).join(" / ")}` }));
  const walk = (n, depth) => {
    for (const c of n.children) {
      const it = item(c.id);
      box.append(
        el(
          "div",
          { class: `trow ${mark(c)}`, style: `--d:${depth}` },
          el("span", { class: "check", text: c.owned ? "✓" : "" }),
          icon(c.id, "ic-sm"),
          el("span", { class: "tname", text: it.name }),
          c.alts?.length ? el("span", { class: "alts", text: `可换 ${c.alts.map(name).join(" / ")}` }) : null,
          it.cost ? el("span", { class: "tcost", text: String(it.cost) }) : null,
        ),
      );
      if (!c.owned && c.children) walk(c, depth + 1);
    }
    if (n.scroll) {
      box.append(
        el(
          "div",
          { class: "trow scroll", style: `--d:${depth}` },
          el("span", { class: "check" }),
          el("span", { class: "ic-sm noimg" }),
          el("span", { class: "tname", text: `${name(n.id)} 卷轴` }),
          el("span", { class: "tcost", text: String(n.scroll) }),
        ),
      );
    }
  };
  walk(t, 0);
  return box;
}

/** 装备页最上面：本英雄的特惠升级（买特惠池里的某件会直接变成另一件） */
function upgrades(h) {
  const ups = Object.entries(h.offerUpgrades || {});
  if (!ups.length) return [];
  return [
    el("div", { class: "section-title", text: "特惠升级：本英雄买到会变成" }),
    el(
      "div",
      { class: "ups" },
      ups.map(([from, to]) =>
        el("div", { class: "up" }, icon(from, "ic-sm"), el("span", { class: "arrow", text: "→" }), icon(to, "ic-sm"), el("span", { text: name(to) })),
      ),
    ),
    el("div", { class: "section-title", text: "装备池" }),
  ];
}

function souvenirs(h) {
  if (!h.exclusiveSouvenirs.length) return [el("p", { class: "empty", text: "这个英雄没有专属纪念品。" })];
  return [
    el("div", { class: "section-title", text: "专属纪念品" }),
    ...h.exclusiveSouvenirs.map((id) =>
      el(
        "div",
        { class: "souvenir" },
        icon(id, "ic-lg"),
        el("div", { class: "entry-main" }, el("div", { class: "name", text: name(id) }), item(id).desc ? el("p", { class: "desc", text: item(id).desc }) : null),
      ),
    ),
  ];
}

// ---------------------------------------------------------------- 数据

listen("dota-front", (v) => {
  front = v === true;
  update();
});
invoke("dota_front").then(
  (v) => {
    front = v !== false;
    update();
  },
  () => {},
);

listen("gsi", (p) => {
  lastAt = Date.now();
  last = p;
  owned = ownedItems(p?.items);
  update();
  renderPanel();
});

loadPools().then((d) => {
  data = d;
  renderPanel(true);
});

panel.hidden = !state.open;
fab.classList.toggle("open", state.open);
place();

// 断流也要能藏起来：断了不会再有包来触发 update
setInterval(update, 1000);
