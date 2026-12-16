/** 游戏内覆盖层。窗口铺满主显示器，平时整窗鼠标穿透；只有小图标和展开的面板吃鼠标（hittest.rs），
 *  窗口也不抢焦点，点完直接按技能键就行。
 *
 *  显示条件：Dota 在前台、在迷乱奇境对局里。
 *  小图标（程序图标，tools/make_icons.py 生成）按住能拖到任何位置，点一下展开 / 收起面板。
 *  面板贴着小图标开，两个是一整块：按住小图标或面板标题栏都能拖，一起走。
 *  小图标和面板的位置、展开状态、选中哪件都记在 localStorage。
 *  面板像商店，一页从上往下两组图标格子：古董、装备，各自按价格从高到低（成品在前、便宜的配件在后）；
 *  本英雄池子里的、只能从限时特惠格子换出来的（斧王的原力鞋这种），和合成它们要经过的中间件放在一起，
 *  按游戏的 IsAntique 分进古董或装备。
 *  选中那件的配方是挂在格子旁边的一张卡片，朝屏幕中间那侧（面板在小图标右边就放右边，在左边就放左边），
 *  只有内容那么高，下面的空处穿透到游戏。身上（含背包、储藏处）已有的标绿。
 *  限时特惠是全英雄共用的池子，不是本英雄的东西，不放在这里。
 *  随便翻、随便查是桌面端的事。 */
import { invoke, listen, reportErrors, STALE_MS } from "./source.js";
import { loadPools, isEventMap, ownedItems, buildTree, itemIcon, heroIcon } from "./pooldata.js";

reportErrors();

const STORE_KEY = "overlay.v1";
const GAP = 8; // 面板和小图标之间
const DRAG_PX = 4; // 按下后挪动超过这么多才算拖，不然算点

let front = true;
let lastAt = 0;
let last = null;
let data = null;
let owned = new Map();
let shown = ""; // 上次画面板用的英雄 + 物品，没变就不重画
// 合成树往下点到哪了：root 是格子里选中的那件，path 是从它往下点开过的配件
let drill = { root: null, path: [] };

const saved = load();
const state = {
  x: Number.isFinite(saved.x) ? saved.x : null, // null = 默认位置（左边、屏幕 24% 高）
  y: Number.isFinite(saved.y) ? saved.y : null,
  // 面板开在小图标哪一边；null = 自动（图标在左半屏往右开，右半屏往左开）。
  // 拖面板时锁住当前这边，不然拖过屏幕中线面板会从手底下跳到另一边；拖小图标又变回自动。
  // （以前面板能单独拖走，存在 saved.panel 里，现在不用了，下次保存就没了）
  side: saved.side === "left" || saved.side === "right" ? saved.side : null,
  open: saved.open === true,
  // 选中的物品。以前分页时存的是 { 分页: 物品 }，取当时那页选的
  sel: typeof saved.sel === "string" ? saved.sel : typeof saved.sel?.[saved.tab] === "string" ? saved.sel[saved.tab] : null,
};

const $ = (id) => document.getElementById(id);
const fab = $("fab");
const panel = $("panel");
const panelMain = $("panel-main");
const side = $("panel-side");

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
  for (const c of children.flat(Infinity)) if (c != null && c !== false) e.append(c);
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
  // 配方放在格子外侧（朝屏幕中间）：面板在小图标左边时配方在格子左边。只换左右顺序，面板宽度不变
  panel.classList.toggle("detail-left", open && !right);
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
    // 面板是两块：格子那块和配方卡片，中间、卡片下面的空处穿透到游戏
    for (const e of panel.hidden ? [fab] : [fab, panelMain, side]) {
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
    body.replaceChildren(el("p", { class: "empty", text: data ? "选好英雄后，这里显示它的古董、装备和合成路径。" : "池子数据还没读出来。" }));
    side.replaceChildren();
    side.hidden = true;
    place();
    return;
  }
  const portrait = heroIcon(data, hero);
  $("panel-who").replaceChildren(portrait ? el("img", { class: "portrait", src: portrait, alt: "" }) : null, el("span", { class: "hero-name", text: h.name }));

  // 只能从限时特惠格子换出来的：池子里没有，特惠抽到 from 时本英雄拿到的是 to（斧王：原力法杖 → 原力鞋）
  const via = {};
  for (const [from, to] of Object.entries(h.offerUpgrades || {})) {
    if (!h.antiques.includes(to) && !h.items.includes(to)) (via[to] ||= []).push(name(from));
  }
  const offerOnly = Object.keys(via);
  const notes = Object.fromEntries(offerOnly.map((id) => [id, `只会从限时特惠刷出：抽到${via[id].join(" / ")}时换成这件`]));
  // 中间件也分古董、装备（臂甲、仙灵饰品这些是古董），和池子里的放一起按价格排
  const extra = [...offerOnly, ...h.intermediates];
  const groups = [
    { ids: byCost([...new Set([...h.antiques, ...extra.filter((id) => item(id).antique)])]), title: "古董" },
    { ids: byCost([...new Set([...h.items, ...extra.filter((id) => !item(id).antique)])]), title: "装备" },
  ].filter((g) => g.ids.length);
  const main = [...h.antiques, ...h.items];
  const { blocks, card } = shop(groups, { main, notes });
  body.replaceChildren(...blocks);
  side.replaceChildren(...(card ? [card] : []));
  side.hidden = !card;
  // "或"框：一行放得下就一行，放不下就一种配法一行，不要前两种一行、第三种掉到下一行
  for (const c of side.querySelectorAll(".choice")) {
    c.classList.remove("stack");
    c.classList.toggle("stack", new Set([...c.children].map((x) => x.offsetTop)).size > 1);
  }
  // 配方卡片出现、变宽会改面板宽度；面板在小图标左边时要跟着挪。ResizeObserver 也会调，
  // 但页面不在前台渲染时它不触发，这里直接调一次
  place();
}

/** 按价格从高到低：成品在前，便宜的中间件在后；同价的按游戏文件里的顺序。买了东西位置也不跳 */
const byCost = (ids) => [...ids].sort((a, b) => (item(b).cost || 0) - (item(a).cost || 0));


/** 商店式的一页：一组或几组图标格子 + 选中那件的配方（几组共用一个选中）。
 *  groups：[{ ids, title? }]；
 *  main：池子里的成品，没选过时只在这些里挑默认选中；notes：物品 → 点开时图片角上挂的特惠说明。
 *  详情里列"能合成"看的是格子里的所有东西（含中间件），按格子顺序 */
function shop(groups, { main = [], notes = {} } = {}) {
  const ids = groups.flatMap((g) => g.ids);
  const trees = new Map(ids.map((id) => [id, buildTree(id, data.items, owned)]));
  let sel = state.sel;
  if (!trees.has(sel)) {
    // 没选过（或换了英雄）：在池子里的成品里选已有配件最多的那件，一件都没有就选第一件；不挑中间件
    const picks = ids.filter((id) => main.includes(id)); // 按格子顺序，一件都没有时选的是格子里第一件成品
    const pool = picks.length ? picks : ids;
    sel = pool.reduce((best, id) => (trees.get(id).value > trees.get(best).value ? id : best), pool[0]);
  }
  const cell = (id) => {
    const done = owned.has(id);
    const t = trees.get(id);
    return el(
      "button",
      {
        type: "button",
        class: `cell${id === sel ? " sel" : ""}${done ? " own" : t.value > 0 ? " part" : ""}`,
        title: name(id),
        onclick: () => {
          state.sel = id;
          save();
          renderPanel(true);
        },
      },
      icon(id, "ic-cell"),
    );
  };
  const blocks = groups.flatMap((g, i) => [
    g.title ? el("div", { class: i ? "section-title sub" : "section-title", text: g.title }) : null,
    el("div", { class: "grid" }, g.ids.map(cell)),
  ]);
  // 格子放面板里，配方放旁边的卡片（左右由 place() 按面板在哪边定）
  return { blocks: blocks.filter(Boolean), card: sel ? detail(sel, trees.get(sel), { targets: ids, note: notes[sel] }) : null };
}

/** 选中那件的配方，只画一层，和游戏商店一样：
 *    这件
 *    ├ 几种配法都要的配件（同样的几件分开画、挨着放，已有的在前）
 *    ├ 有别的配法时：一个框，几种配法里不一样的那部分，中间写"或"；已有配件最多的那种排第一、标绿
 *    └ 卷轴（要的话）
 *  身上有的打勾、有一部分配件的角上绿点（和格子一样）；还能再拆的配件点一下钻进去看它的配方（已经有的也能），上面的路径点回去。
 *  正在看的这件（或它上面哪层）已经有了，照样画配方，配件只是不再标有没有。
 *  下面再列格子里哪些东西用得到它（往下几层、几种配法都算，最多 7 件）：直接用它合成的排前面，
 *  各自按格子顺序（价格从高到低） */
function detail(id, tree, { targets = [], note = null } = {}) {
  if (drill.root !== id) drill = { root: id, path: [] };
  // 已经有的也照样画配方，只是不再按身上有没有打勾、加绿点（已经合成了，这里只是看它怎么配）：
  // 换成一棵不看身上物品的树，标 owned
  const plainTree = (pid) => ({ ...buildTree(pid, data.items, new Map()), owned: true });
  // 顺着点过的路径往下找；找不到（比如换了配法）就停在找得到的那层
  const trail = [owned.has(id) ? plainTree(id) : tree];
  for (const step of drill.path) {
    // 路径里每步是物品名，点的是已有的那件时后面带 "!"（臂甲要两个护腕、有一个时，点哪个就进哪个）
    const pid = step.replace(/!$/, "");
    if (!item(pid).recipe) break;
    const same = subNodes(trail.at(-1)).filter((c) => c.id === pid);
    const next = same.find((c) => !!c.owned === step.endsWith("!")) || same[0];
    if (!next) break;
    trail.push(next.owned && !next.routes ? plainTree(pid) : next);
  }
  drill.path = drill.path.slice(0, trail.length - 1);
  const cur = trail.at(-1);
  const done = cur.owned; // 正在看的这件身上已经有了：标绿打勾
  const plain = trail.some((n) => n.owned); // 它或者它上面哪层已经有了：下面的配件不标有没有
  const go = (path) => {
    drill.path = path;
    renderPanel(true);
  };

  const crumbs =
    trail.length > 1
      ? el(
          "div",
          { class: "crumbs" },
          trail.map((n, i) =>
            i < trail.length - 1
              ? [
                  el("button", { type: "button", class: "crumb", text: name(n.id), onclick: () => go(drill.path.slice(0, i)) }),
                  el("span", { class: "crumb-sep", text: "›" }),
                ]
              : el("span", { class: "crumb cur", text: name(n.id) }),
          ),
        )
      : null;

  const it = item(cur.id);
  const top = el(
    "div",
    { class: `tbox root${done ? " own" : ""}`, title: it.cost ? `${it.name} · ${it.cost} 金` : it.name },
    el(
      "span",
      { class: "tic" },
      icon(cur.id, "ic-root"),
      // 只能从限时特惠换出来的：图片右上角挂一个折扣角标，鼠标移上去看是哪件换的
      note && trail.length === 1 ? el("img", { class: "offer-badge", src: "img/offer.svg", alt: "限时特惠", title: note }) : null,
    ),
    el("span", { class: "tn", text: it.name }),
    it.cost ? el("span", { class: "tc", text: String(it.cost) }) : null,
  );

  // 一格一件：配方要两个护腕就画两格，不写 ×2
  const part = (n) => {
    const pid = n.id;
    const pit = item(pid);
    const m = plain ? "plain" : n.owned ? "own" : n.value > 0 ? "part" : "miss";
    const open = !!pit.recipe; // 还能再拆的都能点进去，已经有的也一样
    const tip = [pit.cost ? `${pit.name} · ${pit.cost} 金` : pit.name, open ? "点一下看它的配方" : null];
    return el(
      open ? "button" : "div",
      {
        type: open ? "button" : null,
        class: `tbox ${m}${open ? " open" : ""}`,
        title: tip.filter(Boolean).join("\n"),
        onclick: open ? () => go([...drill.path, n.owned ? `${pid}!` : pid]) : null,
      },
      el("span", { class: "tic" }, icon(pid, "ic-node")),
      el("span", { class: "tn", text: pit.name }),
      m === "own" || !pit.cost ? null : el("span", { class: "tc", text: String(pit.cost) }),
    );
  };
  // 同样的几件挨着画，已有的排前面
  const parts = (nodes) => groupById(nodes).flatMap((g) => [...g].sort((a, b) => b.owned - a.owned)).map(part);

  let kids = [];
  if (cur.routes) {
    const routes = [...cur.routes].sort((a, b) => b.best - a.best); // 用的那条排第一
    const common = commonIds(routes.map((r) => r.ids));
    kids = parts(splitOff(routes[0].children, common)[0]);
    if (routes.length > 1) {
      const rest = routes.map((r) => splitOff(r.children, common)[1]);
      const lead = rest[0].reduce((s, n) => s + n.value, 0) > 0; // 第一种已经有配件了才标绿
      kids.push(
        el(
          "div",
          { class: "choice", title: "这几种配法任选一种" },
          // "或"和后面那种配法连在一起；放不下一行时 renderPanel 给框加 stack，一种一行、"或"夹在中间
          rest.map((nodes, i) => {
            const opt = el("div", { class: `opt${i === 0 && lead ? " pick" : ""}` }, parts(nodes));
            return i ? el("div", { class: "alt" }, el("span", { class: "or", text: "或" }), opt) : opt;
          }),
        ),
      );
    }
    if (cur.scroll) {
      kids.push(
        el(
          "div",
          { class: "tbox scroll", title: `卷轴 ${cur.scroll} 金，合成时另付` },
          el("span", { class: "tic" }, el("img", { class: "ic-node", src: "img/recipe.png", alt: "" })),
          el("span", { class: "tn", text: "卷轴" }),
          el("span", { class: "tc", text: String(cur.scroll) }),
        ),
      );
    }
  }

  const all = targets.filter((tg) => tg !== cur.id && contains(tg, cur.id));
  const direct = (tg) => data.items[tg]?.recipe?.some((route) => route.includes(cur.id));
  const uses = [...all.filter(direct), ...all.filter((tg) => !direct(tg))];
  return el(
    "div",
    { class: "detail" },
    crumbs,
    el(
      "div",
      { class: "tree" },
      el("div", { class: "troot" }, top, kids.length ? el("div", { class: "kids" }, kids.map((k) => el("div", { class: "tnode" }, k))) : null),
    ),
    uses.length
      ? el(
          "div",
          { class: "uses" },
          el("span", { class: "uses-label", text: "能合成" }),
          uses.map((u) => el("span", { class: "use", title: name(u) }, icon(u, "ic-sm"), el("span", { text: name(u) }))),
        )
      : null,
  );
}

/** 一个节点下一层的所有配件（几种配法都算，用的那条在前），点开时按 id 找 */
const subNodes = (n) => [...(n.routes || [])].sort((a, b) => b.best - a.best).flatMap((r) => r.children);

/** 几种配法都要的配件：id → 件数（取各条配方里最少的件数） */
function commonIds(routes) {
  const count = (ids) => ids.reduce((m, c) => m.set(c, (m.get(c) || 0) + 1), new Map());
  const [first, ...others] = routes.map(count);
  for (const m of others) for (const [c, k] of first) first.set(c, Math.min(k, m.get(c) || 0));
  return first;
}

/** 把一条配方拆出来的子节点分成两份：common 里的那几件、剩下的 */
function splitOff(children, common) {
  const left = new Map(common);
  const shared = [];
  const rest = [];
  for (const n of children) {
    if (left.get(n.id) > 0) {
      left.set(n.id, left.get(n.id) - 1);
      shared.push(n);
    } else rest.push(n);
  }
  return [shared, rest];
}

/** 同样的配件并成一组，按第一次出现的顺序 */
function groupById(nodes) {
  const groups = new Map();
  for (const n of nodes) groups.set(n.id, [...(groups.get(n.id) || []), n]);
  return [...groups.values()];
}

/** target 的配方（往下所有层、所有配法）里有没有 part */
function contains(target, part, depth = 0) {
  const r = data.items[target]?.recipe;
  if (!r || depth > 10) return false;
  return r.some((route) => route.some((c) => c === part || contains(c, part, depth + 1)));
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
  // 名字里的"（活动版）"去掉（宽容之靴、静谧之鞋）：覆盖层里一个英雄只会碰到其中一个版本，不会重名。
  // 桌面端百科两个版本都列，那边保留
  for (const it of Object.values(data.items)) it.name = it.name.replace(/\s*[（(]活动版[）)]/, "");
  renderPanel(true);
});

panel.hidden = !state.open;
fab.classList.toggle("open", state.open);
place();

// 断流也要能藏起来：断了不会再有包来触发 update
setInterval(update, 1000);
