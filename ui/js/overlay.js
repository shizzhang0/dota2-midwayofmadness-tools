/** 游戏内覆盖层。窗口铺满主显示器，平时整窗鼠标穿透；只有小图标和展开的面板吃鼠标（hittest.rs），
 *  窗口也不抢焦点，点完直接按技能键就行。
 *
 *  显示条件：Dota 在前台、在迷乱奇境对局里。
 *  小图标（程序图标，tools/make_icons.py 生成）按住能拖到任何位置，点一下展开 / 收起面板。
 *  面板贴着小图标开，两个是一整块：按住小图标或面板标题栏都能拖，一起走。
 *  小图标和面板的位置、展开状态、分页、每页选中哪件都记在 localStorage。
 *  面板像商店：上面是图标格子，下面是选中那件的合成树，身上（含背包、储藏处）已有的标绿。
 *  三页：本英雄的古董池、装备池（下面接着列配方中间件，按配方推算），以及商店"限时特惠"格子可能刷出的物品。
 *  随便翻、随便查是桌面端的事。 */
import { invoke, listen, reportErrors, STALE_MS } from "./source.js";
import { loadPools, isEventMap, ownedItems, buildTree, itemIcon, heroIcon } from "./pooldata.js";

reportErrors();

const STORE_KEY = "overlay.v1";
const GAP = 8; // 面板和小图标之间
const DRAG_PX = 4; // 按下后挪动超过这么多才算拖，不然算点
const TABS = ["antiques", "items", "offer"];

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
  // 面板开在小图标哪一边；null = 自动（图标在左半屏往右开，右半屏往左开）。
  // 拖面板时锁住当前这边，不然拖过屏幕中线面板会从手底下跳到另一边；拖小图标又变回自动。
  // （以前面板能单独拖走，存在 saved.panel 里，现在不用了，下次保存就没了）
  side: saved.side === "left" || saved.side === "right" ? saved.side : null,
  open: saved.open === true,
  // 中间件原来单独一页（"parts"），现在并进了装备页
  tab: saved.tab === "parts" ? "items" : TABS.includes(saved.tab) ? saved.tab : "antiques",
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

/** 面板开在小图标哪一边 */
function sideOf() {
  return state.side ?? (state.x + fab.offsetWidth / 2 < innerWidth / 2 ? "right" : "left");
}

/** 小图标放到 state.x/y，面板贴在它旁边（sideOf）。展开时小图标加面板当一整块夹在屏幕里；
 *  面板太高、往下超出屏幕时只把面板往上挪，小图标不动 */
function place() {
  const W = innerWidth;
  const H = innerHeight;
  const size = fab.offsetWidth;
  state.x ??= 12;
  state.y = clamp(state.y ?? Math.round(H * 0.24), 0, H - size);
  const open = !panel.hidden;
  const right = open && sideOf() === "right";
  const room = open ? panel.offsetWidth + GAP : 0;
  const lo = open && !right ? room : 0;
  const hi = W - size - (right ? room : 0);
  state.x = clamp(state.x, lo, Math.max(lo, hi));
  fab.style.left = `${state.x}px`;
  fab.style.top = `${state.y}px`;
  if (open) {
    const pw = panel.offsetWidth;
    panel.style.left = `${right ? state.x + size + GAP : state.x - GAP - pw}px`;
    panel.style.top = `${clamp(state.y, 0, Math.max(0, H - panel.offsetHeight))}px`;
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

/** 按住 handle 拖：挪过 DRAG_PX 才算拖，不然算点。
 *  start() 返回起点，move(x, y) 跟着鼠标走，end(moved, ok) 松手时调（ok = false 是被系统取消了） */
function draggable(handle, { canStart = () => true, start, move, end }) {
  let d = null;
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !canStart(e)) return;
    handle.setPointerCapture(e.pointerId);
    const [x0, y0] = start();
    d = { sx: e.clientX, sy: e.clientY, x0, y0, moved: false };
  });
  handle.addEventListener("pointermove", (e) => {
    if (!d) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (!d.moved && Math.hypot(dx, dy) < DRAG_PX) return;
    if (!d.moved) handle.classList.add("dragging");
    d.moved = true;
    move(d.x0 + dx, d.y0 + dy);
  });
  const finish = (ok) => {
    if (!d) return;
    const moved = d.moved;
    d = null;
    handle.classList.remove("dragging");
    end(moved, ok);
  };
  handle.addEventListener("pointerup", () => finish(true));
  handle.addEventListener("pointercancel", () => finish(false));
}

// 小图标：拖到哪算哪（面板跟着走），点一下展开 / 收起
draggable(fab, {
  start: () => [state.x, state.y],
  move: (x, y) => {
    state.side = null; // 面板开在哪边又按图标在哪半屏自动定
    state.x = x;
    state.y = y;
    place();
  },
  end: (moved, ok) => {
    if (!moved && ok) {
      state.open = !state.open;
      panel.hidden = !state.open;
      fab.classList.toggle("open", state.open);
      renderPanel(true);
    }
    place();
    save();
  },
});

// 面板：按住标题栏（分页按钮除外）拖，其实是挪小图标，面板贴着它一起走
const head = $("panel-head");
draggable(head, {
  canStart: (e) => !e.target.closest("button"),
  start: () => [state.x, state.y],
  move: (x, y) => {
    state.side ??= sideOf(); // 锁住面板这边，拖过屏幕中线也不翻
    state.x = x;
    // 面板已经顶到屏幕下沿就不再往下，免得小图标自己顺着面板边往下滑
    state.y = Math.min(y, Math.max(0, innerHeight - panel.offsetHeight));
    place();
  },
  end: (moved) => {
    if (moved) save();
  },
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

/** 英雄、身上物品变了才重画；force 时（点开、换分页、选另一件）一定重画 */
function renderPanel(force = false) {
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
  const counts = { antiques: h.antiques.length, items: h.items.length, offer: data.shared.offer.length };
  for (const b of document.querySelectorAll("#tabs button")) {
    b.classList.toggle("active", b.dataset.tab === state.tab);
    b.dataset.count = counts[b.dataset.tab] ?? "";
  }

  const targets = [...h.antiques, ...h.items];
  if (state.tab === "antiques") body.replaceChildren(...shop([{ ids: h.antiques }], { targets }));
  else if (state.tab === "items") {
    const parts = h.intermediates.length
      ? [{ ids: byCost(h.intermediates), title: `中间件 ${h.intermediates.length}　合成上面这些要经过的，按价格排`, dense: true }]
      : [];
    body.replaceChildren(...shop([{ ids: h.items }, ...parts], { targets }));
  } else body.replaceChildren(...offerNote(), ...shop([{ ids: data.shared.offer }], { targets, upgrades: h.offerUpgrades || {} }));
}

/** 中间件是推算出来的，游戏文件里没有顺序：按价格从低到高，和商店一样 */
const byCost = (ids) => [...ids].sort((a, b) => (item(a).cost || 0) - (item(b).cost || 0));

const mark = (n) => (n.owned ? "own" : n.value > 0 ? "part" : "miss");

/** 商店式的一页：一组或几组图标格子 + 选中那件的合成树（几组共用一个选中、一棵树）。格子顺序固定，买了东西位置也不跳。
 *  groups：[{ ids, title?, dense? }]，dense 的格子小一号（装备页下面的中间件）；
 *  targets：本英雄的古董 + 装备，详情里列"能合成"用；upgrades：限时特惠页里本英雄会换成专属版本的那几件 */
function shop(groups, { targets = [], upgrades = null } = {}) {
  const ids = groups.flatMap((g) => g.ids);
  const trees = new Map(ids.map((id) => [id, buildTree(id, data.items, owned)]));
  let sel = state.sel[state.tab];
  if (!trees.has(sel)) {
    // 没选过：在第一组里选已有配件最多的那件，一件都没有就选第一件
    const first = groups[0].ids;
    sel = first.reduce((best, id) => (trees.get(id).value > trees.get(best).value ? id : best), first[0]);
  }
  const cell = (id) => {
    const done = owned.has(id);
    const t = trees.get(id);
    return el(
      "button",
      {
        type: "button",
        class: `cell${id === sel ? " sel" : ""}${done ? " own" : t.value > 0 ? " part" : ""}${upgrades?.[id] ? " up" : ""}`,
        title: upgrades?.[id] ? `${name(id)}（本英雄会换成${name(upgrades[id])}）` : name(id),
        onclick: () => {
          state.sel[state.tab] = id;
          save();
          renderPanel(true);
          // 点的是下面的中间件时，树可能在可视范围下面：滚到能看见
          $("panel-body").querySelector(".detail")?.scrollIntoView({ block: "nearest" });
        },
      },
      icon(id, "ic-cell"),
    );
  };
  const blocks = groups.flatMap((g) => [
    g.title ? el("div", { class: "section-title sub", text: g.title }) : null,
    el("div", { class: g.dense ? "grid dense" : "grid" }, g.ids.map(cell)),
  ]);
  // 结果直接给 replaceChildren，那边不认 null（会插进一段 "null" 文字），所以滤掉
  return [...blocks, sel ? detail(sel, trees.get(sel), { targets, upgrade: upgrades?.[sel] }) : null].filter(Boolean);
}

/** 选中那件：合成树，成品在上，配件往下分叉；身上有的打勾、不再往下拆。
 *  下面再列它能合成本英雄的哪些古董、装备；限时特惠页还写本英雄会换成什么 */
function detail(id, tree, { targets = [], upgrade = null } = {}) {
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
  const uses = targets.filter((tg) => tg !== id && contains(tg, id));
  return el(
    "div",
    { class: "detail" },
    upgrade
      ? el("div", { class: "note up-note" }, "本英雄会换成", icon(upgrade, "ic-sm"), el("b", { text: name(upgrade) }))
      : null,
    el("div", { class: "tree" }, el("div", { class: "troot" }, node(tree, true))),
    uses.length
      ? el(
          "div",
          { class: "uses" },
          el("span", { class: "uses-label", text: "能合成" }),
          uses.map((u) => el("span", { class: "use", title: name(u) }, icon(u, "ic-sm"), el("span", { text: name(u) }))),
        )
      : null,
    alts.length
      ? el(
          "div",
          { class: "alts" },
          alts.map(([of, list]) => el("div", {}, `${name(of)}：`, el("span", { text: `另一种配法可用 ${list.map(name).join(" / ")}` }))),
        )
      : null,
  );
}

/** target 的配方（往下所有层、所有配法）里有没有 part */
function contains(target, part, depth = 0) {
  const r = data.items[target]?.recipe;
  if (!r || depth > 10) return false;
  return r.some((route) => route.some((c) => c === part || contains(c, part, depth + 1)));
}

/** 限时特惠：商店每次只有一个格子、刷什么和多少钱都不一定，所以只列可能刷出的物品，不写价格 */
function offerNote() {
  return [el("div", { class: "section-title", text: "商店的限时特惠格子可能刷出这些（每次不一定）。标 ↑ 的本英雄会换成专属版本" })];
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
