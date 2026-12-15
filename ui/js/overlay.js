/** 游戏内覆盖层。窗口铺满主显示器，平时整窗鼠标穿透；只有小图标和展开的面板吃鼠标（hittest.rs），
 *  窗口也不抢焦点，点完直接按技能键就行。
 *
 *  显示条件：Dota 在前台、在迷乱奇境对局里。
 *  小图标（当前英雄头像）按住能拖到任何位置，点一下展开 / 收起面板；位置、展开状态、分页、每页选中哪件都记在 localStorage。
 *  面板像商店：上面是本英雄池子的图标格子，下面是选中那件的合成树，身上（含背包、储藏处）已有的标绿。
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
  sel: saved.sel && typeof saved.sel === "object" ? saved.sel : {}, // 分页 → 选中的物品
};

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
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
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
    renderPanel(true);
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

/** 英雄、身上物品变了才重画；force 时（点开、换分页、选另一件）一定重画 */
function renderPanel(force = false) {
  renderFab();
  const hero = last?.hero?.name;
  const h = data?.heroes[hero] || null;
  const key = `${hero}|${[...owned].map(([k, v]) => `${k}*${v}`).sort().join(",")}`;
  if (!force && key === shown) return;
  shown = key;
  if (panel.hidden) return;

  const body = $("panel-body");
  if (!h) {
    $("panel-who").replaceChildren(el("span", { class: "hero-name", text: "迷乱奇境" }));
    $("tabs").hidden = true;
    body.replaceChildren(el("p", { class: "empty", text: data ? "选好英雄后，这里显示它的古董、装备和合成路径。" : "池子数据还没读出来。" }));
    return;
  }
  $("tabs").hidden = false;
  const portrait = heroIcon(data, hero);
  $("panel-who").replaceChildren(portrait ? el("img", { class: "portrait", src: portrait, alt: "" }) : null, el("span", { class: "hero-name", text: h.name }));
  const counts = { antiques: h.antiques.length, items: h.items.length, souvenirs: h.exclusiveSouvenirs.length };
  for (const b of document.querySelectorAll("#tabs button")) {
    b.classList.toggle("active", b.dataset.tab === state.tab);
    b.dataset.count = counts[b.dataset.tab] ?? "";
  }

  if (state.tab === "souvenirs") body.replaceChildren(...souvenirs(h));
  else body.replaceChildren(...(state.tab === "items" ? upgrades(h) : []), ...shop(state.tab === "items" ? h.items : h.antiques));
}

const mark = (n) => (n.owned ? "own" : n.value > 0 ? "part" : "miss");

/** 商店式的一页：图标格子 + 选中那件的合成树。格子按游戏文件里的顺序，买了东西位置也不跳 */
function shop(ids) {
  const trees = new Map(ids.map((id) => [id, buildTree(id, data.items, owned)]));
  let sel = state.sel[state.tab];
  if (!trees.has(sel)) {
    // 没选过：选已有配件最多的那件，一件都没有就选第一件
    sel = ids.reduce((best, id) => (trees.get(id).value > trees.get(best).value ? id : best), ids[0]);
  }
  const grid = el(
    "div",
    { class: "grid" },
    ids.map((id) => {
      const done = owned.has(id);
      const t = trees.get(id);
      return el(
        "button",
        {
          type: "button",
          class: `cell${id === sel ? " sel" : ""}${done ? " own" : t.value > 0 ? " part" : ""}`,
          title: name(id),
          onclick: () => {
            state.sel[state.tab] = id;
            save();
            renderPanel(true);
          },
        },
        icon(id, "ic-cell"),
      );
    }),
  );
  return [grid, sel ? detail(sel, trees.get(sel)) : null];
}

/** 选中那件：合成树，成品在上，配件往下分叉；身上有的打勾、不再往下拆 */
function detail(id, tree) {
  const done = owned.has(id);
  const alts = [];
  const node = (n, root = false) => {
    const it = item(n.id);
    if (n.alts?.length) alts.push([n.id, n.alts]);
    const own = root ? done : n.owned;
    const box = el(
      "div",
      { class: `tbox ${root ? `root${done ? " own" : ""}` : mark(n)}`, title: it.cost ? `${it.name} · ${it.cost} 金` : it.name },
      el("span", { class: "tic" }, icon(n.id, root ? "ic-root" : "ic-node")),
      el("span", { class: "tn", text: it.name }),
      own ? null : it.cost ? el("span", { class: "tc", text: String(it.cost) }) : null,
      !own && n.scroll ? el("span", { class: "tsc", text: `+卷轴 ${n.scroll}` }) : null,
    );
    const kids = !own && n.children ? el("div", { class: "kids" }, n.children.map((c) => el("div", { class: "tnode" }, node(c)))) : null;
    return [box, kids];
  };
  return el(
    "div",
    { class: "detail" },
    el("div", { class: "tree" }, el("div", { class: "troot" }, node(tree, true))),
    alts.length
      ? el(
          "div",
          { class: "alts" },
          alts.map(([of, list]) => el("div", {}, `${name(of)}：`, el("span", { text: `另一种配法可用 ${list.map(name).join(" / ")}` }))),
        )
      : null,
  );
}

/** 装备页最上面：本英雄的特惠升级（买特惠池里的某件会直接变成另一件） */
function upgrades(h) {
  const ups = Object.entries(h.offerUpgrades || {});
  if (!ups.length) return [];
  return [
    el(
      "div",
      { class: "ups" },
      el("span", { class: "ups-label", text: "特惠升级" }),
      ups.map(([from, to]) =>
        el("span", { class: "up", title: `${name(from)} → ${name(to)}` }, icon(from, "ic-sm"), el("span", { class: "arrow", text: "→" }), icon(to, "ic-sm"), el("span", { text: name(to) })),
      ),
    ),
  ];
}

/** 纪念品页：专属纪念品的格子，下面是选中那个的效果 */
function souvenirs(h) {
  const ids = h.exclusiveSouvenirs;
  if (!ids.length) return [el("p", { class: "empty", text: "这个英雄没有专属纪念品。" })];
  const sel = ids.includes(state.sel.souvenirs) ? state.sel.souvenirs : ids[0];
  const grid = el(
    "div",
    { class: "grid" },
    ids.map((id) =>
      el(
        "button",
        {
          type: "button",
          class: `cell sq${id === sel ? " sel" : ""}`,
          title: name(id),
          onclick: () => {
            state.sel.souvenirs = id;
            save();
            renderPanel(true);
          },
        },
        icon(id, "ic-cell"),
      ),
    ),
  );
  const it = item(sel);
  return [
    el("div", { class: "section-title", text: "专属纪念品" }),
    grid,
    el("div", { class: "detail souvenir" }, el("div", { class: "s-name", text: it.name }), it.desc ? el("p", { class: "desc", text: it.desc }) : null),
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
