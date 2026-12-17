/** 游戏内覆盖层。窗口铺满主显示器，平时整窗鼠标穿透；只有小图标、展开的面板和清单浮窗吃鼠标（hittest.rs），
 *  窗口也不抢焦点，点完直接按技能键就行。
 *
 *  显示条件：Dota 在前台、在迷乱奇境对局里。
 *  小图标（程序图标，tools/make_icons.py 生成）按住能拖到任何位置，点一下展开 / 收起面板。
 *  面板贴着小图标开，两个是一整块：按住小图标或面板标题栏都能拖，一起走。
 *  小图标和面板的位置、展开状态、选中哪件都记在 localStorage。
 *  面板像商店，一页从上往下两组图标格子：古董、装备，各自按价格从高到低（成品在前、便宜的配件在后）；
 *  本英雄池子里的、合成它们要经过的中间件，和池子里没有但配件凑齐会自动合成的（不要卷轴，比如矮人直升机的慧夜对剑）
 *  放在一起，按游戏的 IsAntique 分进古董或装备。
 *  选中那件的配方和详情（强化槽、属性、主动 / 被动）是挂在格子旁边的一张卡片，上面配方、下面详情，朝屏幕中间那侧
 *  （面板在小图标右边就放右边，在左边就放左边），只有内容那么高，下面的空处穿透到游戏。配方只画怎么配，不看身上有什么。
 *  配方卡片上能把这件放进清单（每个英雄一份，最多 6 件）。清单是单独一个浮窗，和面板分开：自己拖到哪算哪，
 *  面板收起也在，能收起成只剩标题栏；每件拆到底，身上（含背包、储藏处）已有的打勾，还要买的写单价，按中间件分组。
 *  "有没有"只在清单里标，格子和配方都不标。
 *  限时特惠也可能刷出的，详情里强化槽右边挂"限时特惠"标签；只能从特惠拿到的（公共池里本英雄买不到、凑不出的，本英雄换成的专属整件，
 *  比如斧王的原力鞋）放在最后一组"限时特惠"：刷不刷得出来看运气、只能整件买，所以点开不画配方、不能加入清单。
 *  它们拆出来的配件（原力鞋里的原力法杖、望远镜里的以太透镜）买不到，不放。
 *  随便翻、随便查是桌面端的事。 */
import { invoke, listen, reportErrors, STALE_MS } from "./source.js";
import { loadPools, isEventMap, ownedItems, buildTree, closureOf, intermediatesOf, itemIcon, heroIcon } from "./pooldata.js";

reportErrors();

const STORE_KEY = "overlay.v1";
const GAP = 8; // 面板和小图标之间
const DRAG_PX = 4; // 按下后挪动超过这么多才算拖，不然算点
const PLAN_MAX = 6; // 清单最多放几件，和物品栏一样

let front = true;
let lastAt = 0;
let last = null;
let data = null;
let owned = new Map();
let shown = ""; // 上次画面板用的英雄 + 物品，没变就不重画
// 格子里选中的那件（配方卡片看的就是它）：{ hero, id }；null = 没选，不出卡片。
// 不存 localStorage：程序刚开、换了英雄都是不选的，点格子才出卡片，卡片右上角 × 关掉
let pick = null;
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
  // （以前还存选中的物品 saved.sel，现在不存了，下次保存就没了）
  // 清单浮窗：和面板分开，自己拖到哪算哪；null = 默认（屏幕右边，和小图标默认一样高）。收起时只剩标题栏
  planX: Number.isFinite(saved.planX) ? saved.planX : null,
  planY: Number.isFinite(saved.planY) ? saved.planY : null,
  planMin: saved.planMin === true,
  // 清单：英雄 → 放进去的物品，按放进去的顺序；同一件可以放几次
  plans: Object.fromEntries(
    Object.entries(saved.plans && typeof saved.plans === "object" ? saved.plans : {})
      .filter(([, ids]) => Array.isArray(ids))
      .map(([hero, ids]) => [hero, ids.filter((id) => typeof id === "string").slice(0, PLAN_MAX)]),
  ),
};

const $ = (id) => document.getElementById(id);
const fab = $("fab");
const panel = $("panel");
const panelMain = $("panel-main");
const col = $("panel-col");
const side = $("panel-side");
const planFloat = $("plan-float");
const planHead = $("plan-head");
const planBody = $("plan-body");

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

/** 清单浮窗放到 state.planX/planY，夹在屏幕里（只夹显示的位置，存的不改：清单变高被往上挤，变矮又回原处） */
function placePlan() {
  if (!planFloat.hidden) {
    const w = planFloat.offsetWidth;
    const h = planFloat.offsetHeight;
    const x = state.planX ?? innerWidth - w - 16;
    const y = state.planY ?? Math.round(innerHeight * 0.24);
    planFloat.style.left = `${clamp(x, 0, Math.max(0, innerWidth - w))}px`;
    planFloat.style.top = `${clamp(y, 0, Math.max(0, innerHeight - h))}px`;
  }
  reportRects();
}

let reported = "";

/** 把小图标、面板的矩形报给 Rust：只有这几块吃鼠标，其余地方穿透到游戏。藏起来时报空 */
function reportRects() {
  const rects = [];
  if (!document.body.classList.contains("hidden")) {
    // 面板是两块：格子那块、配方卡片，中间、卡片下面的空处穿透到游戏；清单浮窗另算，面板收起也在
    for (const e of [fab, ...(panel.hidden ? [] : [panelMain, side]), planFloat]) {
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

// 清单浮窗：按住标题栏（按钮除外）拖
draggable(planHead, {
  canStart: (e) => !e.target.closest("button"),
  start: () => [planFloat.offsetLeft, planFloat.offsetTop],
  move: (x, y) => {
    state.planX = clamp(x, 0, Math.max(0, innerWidth - planFloat.offsetWidth));
    state.planY = clamp(y, 0, Math.max(0, innerHeight - planFloat.offsetHeight));
    placePlan();
  },
  end: (moved) => {
    if (moved) save();
  },
});

new ResizeObserver(place).observe(panel);
new ResizeObserver(placePlan).observe(planFloat);
window.addEventListener("resize", () => {
  place();
  placePlan();
});

// ---------------------------------------------------------------- 内容

/** 英雄、身上物品变了才重画；force 时（点开、换分页、选另一件）一定重画 */
function renderPanel(force = false) {
  const hero = last?.hero?.name;
  const h = data?.heroes[hero] || null;
  const key = `${hero}|${[...owned].map(([k, v]) => `${k}*${v}`).sort().join(",")}`;
  if (!force && key === shown) return;
  shown = key;
  const g = h && grid(h);
  // 清单浮窗和面板分开：面板收起也画。清单里只留格子里有的（数据换过版本、英雄池子变了时对不上的不画，下次改清单时去掉）
  const plan = g ? (state.plans[hero] || []).filter((id) => g.ids.includes(id)) : [];
  renderPlan(hero, plan);
  if (panel.hidden) return;

  const body = $("panel-body");
  if (!h) {
    $("panel-who").replaceChildren(el("span", { class: "hero-name", text: "迷乱奇境" }));
    body.replaceChildren(el("p", { class: "empty", text: data ? "选好英雄后，这里显示它的古董、装备和合成路径。" : "池子数据还没读出来。" }));
    side.replaceChildren();
    side.hidden = col.hidden = true;
    place();
    return;
  }
  const portrait = heroIcon(data, hero);
  $("panel-who").replaceChildren(portrait ? el("img", { class: "portrait", src: portrait, alt: "" }) : null, el("span", { class: "hero-name", text: h.name }));

  const { blocks, card } = shop(g.groups, { combo: g.combo, offer: g.offer, only: g.only, hero, plan });
  body.replaceChildren(...blocks);
  side.replaceChildren(...(card ? [card] : []));
  side.hidden = col.hidden = !card;
  // "或"框：一行放得下就一行，放不下就一种配法一行，不要前两种一行、第三种掉到下一行
  for (const c of side.querySelectorAll(".choice")) {
    c.classList.remove("stack");
    c.classList.toggle("stack", new Set([...c.children].map((x) => x.offsetTop)).size > 1);
  }
  // 配方卡片出现、变宽会改面板宽度；面板在小图标左边时要跟着挪。ResizeObserver 也会调，
  // 但页面不在前台渲染时它不触发，这里直接调一次
  place();
}

/** 一个英雄的格子：古董、装备两组，各自按价格从高到低。
 *  中间件也分古董、装备（臂甲、仙灵饰品这些是古董），和池子里的放一起按价格排。
 *  只从池子往下拆，不用导出的 intermediates（那份连特惠换来的整件也拆了）。
 *  再加上池子里没有、但不要卷轴、配件都买得到的（combo，凑齐自动合成），它们的配件都已经在格子里了。
 *  offer：限时特惠也可能刷出的（公共特惠池，本英雄会换成专属版本的按换成的算）：详情里挂"限时特惠"标签；
 *  only：其中本英雄买不到、凑不出的（池子往下所有层都没有，也不是能凑出来的），放最后一组"限时特惠"。
 *  ids 是古董、装备两组的，只有这些能加入清单、算"能合成" */
function grid(h) {
  const main = [...h.antiques, ...h.items];
  const combo = h.combinable || [];
  const extra = [...intermediatesOf(main, data.items), ...combo];
  const up = h.offerUpgrades || {};
  const offer = new Set((data.shared?.offer || []).map((id) => up[id] || id));
  const reach = new Set([...closureOf(main, data.items), ...combo]);
  const only = new Set([...offer].filter((id) => !reach.has(id) && data.items[id]));
  const groups = [
    { ids: byCost([...new Set([...h.antiques, ...extra.filter((id) => item(id).antique)])]), title: "古董" },
    { ids: byCost([...new Set([...h.items, ...extra.filter((id) => !item(id).antique)])]), title: "装备" },
  ].filter((x) => x.ids.length);
  const ids = groups.flatMap((x) => x.ids);
  if (only.size) groups.push({ ids: byCost(only), title: "限时特惠", note: "只能从特惠刷到，整件买" });
  return { groups, ids, combo, offer, only };
}

/** 按价格从高到低：成品在前，便宜的中间件在后；同价的按游戏文件里的顺序。买了东西位置也不跳 */
const byCost = (ids) => [...ids].sort((a, b) => (item(b).cost || 0) - (item(a).cost || 0));


/** 商店式的一页：一组或几组图标格子 + 选中那件的配方（几组共用一个选中）。
 *  groups：[{ ids, title?, note? }]；没选过时不选，不出卡片；
 *  combo：池子里没有、配件凑齐自动合成的；
 *  offer：限时特惠也可能刷出的（详情里挂标签）；only：只能从特惠拿到的（"限时特惠"那组，不能加入清单）。
 *  详情里列"能合成"看的是格子里除了 only 的所有东西（含中间件），按格子顺序 */
function shop(groups, { combo = [], offer = new Set(), only = new Set(), hero = null, plan = [] } = {}) {
  const ids = groups.flatMap((g) => g.ids);
  const targets = ids.filter((id) => !only.has(id));
  const sel = pick?.hero === hero && ids.includes(pick.id) ? pick.id : null;
  // 格子不标有没有（看清单），只标选中的那件
  const cell = (id) =>
    el(
      "button",
      {
        type: "button",
        class: `cell${id === sel ? " sel" : ""}`,
        title: only.has(id)
          ? `${name(id)}（只能从限时特惠刷到，整件买）`
          : [name(id), combo.includes(id) ? "（不在池子里，配件凑齐自动合成）" : "", offer.has(id) ? "（限时特惠也可能刷出）" : ""].join(""),
        onclick: () => {
          // 点格子都从那件最上面看起（点正在看的那格也回到最上面）
          drill = { root: id, path: [] };
          pick = { hero, id };
          renderPanel(true);
        },
      },
      icon(id, "ic-cell"),
    );
  const blocks = groups.flatMap((g, i) => [
    g.title
      ? el("div", { class: i ? "section-title sub" : "section-title" }, g.title, g.note ? el("span", { class: "st-note", text: g.note }) : null)
      : null,
    el("div", { class: "grid" }, g.ids.map(cell)),
  ]);
  // 格子放面板里，配方放旁边的卡片（左右由 place() 按面板在哪边定）
  return { blocks: blocks.filter(Boolean), card: sel ? detail(sel, { targets, combo, offer, only, hero, plan }) : null };
}

/** 选中那件的配方，只画一层，和游戏商店一样：
 *    这件
 *    ├ 几种配法都要的配件（同样的几件分开画、挨着放）
 *    ├ 有别的配法时：一个框，几种配法里不一样的那部分，中间写"或"（按游戏文件里的顺序）
 *    └ 卷轴（要的话）
 *  只画怎么配，不看身上有什么：有没有看清单。还能再拆的配件点一下钻进去看它的配方，上面的路径点回去。
 *  左上角一个按钮把正在看的这件放进清单（格子里有的才行），点一次放一件，同一件可以放几次；拿掉在清单浮窗里。
 *  右上角 × 关掉卡片（不选了），点格子再打开。
 *  "能合成"下面是这件的详情（facts）：强化槽、属性、主动 / 被动说明；点进配件就换成配件的。
 *  配方放最上面：这件的图标在卡片顶上，换选中时配方也不会被长短不一的说明挤得上下跳
 *  下面再列格子里哪些东西用得到它（往下几层、几种配法都算，最多 7 件）：直接用它合成的排前面，
 *  各自按格子顺序（价格从高到低）；点一件就换成看那件，和点格子一样 */
function detail(id, { targets = [], combo = [], offer = new Set(), only = new Set(), hero = null, plan = [] } = {}) {
  if (drill.root !== id) drill = { root: id, path: [] };
  const plainTree = (pid) => buildTree(pid, data.items, new Map());
  // 顺着点过的路径往下找；找不到（比如数据换了）就停在找得到的那层
  const trail = [plainTree(id)];
  for (const pid of drill.path) {
    const next = item(pid).recipe && subNodes(trail.at(-1)).find((c) => c.id === pid);
    if (!next) break;
    trail.push(next);
  }
  drill.path = drill.path.slice(0, trail.length - 1);
  const cur = trail.at(-1);
  const go = (path) => {
    drill.path = path;
    renderPanel(true);
  };

  // 加没加过都一样写"加入清单"，点一次加一件；满了变灰
  const full = plan.length >= PLAN_MAX;
  const add =
    hero && targets.includes(cur.id)
      ? el("button", {
          type: "button",
          class: "add-plan",
          disabled: full ? "" : null,
          title: full ? `清单最多 ${PLAN_MAX} 件，先在清单里拿掉一件` : "加入清单：清单浮窗里列出拆到底要哪些配件，点一次加一件",
          text: "＋ 加入清单",
          onclick: () => setPlan(hero, [...plan, cur.id]),
        })
      : null;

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
    { class: "tbox root", title: it.cost ? `${it.name} · ${it.cost} 金` : it.name },
    el("span", { class: "tic" }, icon(cur.id, "ic-root")),
    el("span", { class: "tn", text: it.name }),
    it.cost ? el("span", { class: "tc", text: String(it.cost) }) : null,
  );

  // 一格一件：配方要两个护腕就画两格，不写 ×2
  const part = (n) => {
    const pid = n.id;
    const pit = item(pid);
    const open = !!pit.recipe; // 还能再拆的都能点进去
    const tip = [pit.cost ? `${pit.name} · ${pit.cost} 金` : pit.name, open ? "点一下看它的配方" : null];
    return el(
      open ? "button" : "div",
      {
        type: open ? "button" : null,
        class: `tbox${open ? " open" : ""}`,
        title: tip.filter(Boolean).join("\n"),
        onclick: open ? () => go([...drill.path, pid]) : null,
      },
      el("span", { class: "tic" }, icon(pid, "ic-node")),
      el("span", { class: "tn", text: pit.name }),
      pit.cost ? el("span", { class: "tc", text: String(pit.cost) }) : null,
    );
  };
  // 同样的几件挨着画
  const parts = (nodes) => groupById(nodes).flat().map(part);

  // 只能从特惠拿到的整件买，配方不画（配件本英雄也凑不齐）
  let kids = [];
  if (cur.routes && !only.has(cur.id)) {
    const routes = cur.routes; // 不看身上有什么，按游戏文件里的顺序
    const common = commonIds(routes.map((r) => r.ids));
    kids = parts(splitOff(routes[0].children, common)[0]);
    if (routes.length > 1) {
      const rest = routes.map((r) => splitOff(r.children, common)[1]);
      kids.push(
        el(
          "div",
          { class: "choice", title: "这几种配法任选一种" },
          // "或"和后面那种配法连在一起；放不下一行时 renderPanel 给框加 stack，一种一行、"或"夹在中间
          rest.map((nodes, i) => {
            const opt = el("div", { class: "opt" }, parts(nodes));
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
  // 右上角关掉卡片：不选了，点格子再打开
  const close = el("button", {
    type: "button",
    class: "card-close",
    title: "关掉配方卡片（点格子再打开）",
    text: "×",
    onclick: () => {
      pick = null;
      drill = { root: null, path: [] };
      renderPanel(true);
    },
  });
  return el(
    "div",
    { class: "detail" },
    close,
    add,
    crumbs,
    el(
      "div",
      { class: "tree" },
      el("div", { class: "troot" }, top, kids.length ? el("div", { class: "kids" }, kids.map((k) => el("div", { class: "tnode" }, k))) : null),
    ),
    // 池子里没有的：说一下它是怎么来的
    combo.includes(cur.id) ? el("p", { class: "combo-note", text: "不在本英雄池子里：配件都买得到、不要卷轴，凑齐自动合成" }) : null,
    only.has(cur.id)
      ? el("p", { class: "combo-note", text: "只能从限时特惠刷到：整件买、打折，刷不刷得到看运气，所以不画配方、不能加入清单" })
      : null,
    uses.length
      ? el(
          "div",
          { class: "uses" },
          el("span", { class: "uses-label", text: "能合成" }),
          // 一行放不下时折到下一行，和第一件对齐，不跑到"能合成"底下
          el(
            "div",
            { class: "uses-list" },
            uses.map((u) =>
              el(
                "button",
                {
                  type: "button",
                  class: "use",
                  title: `看${name(u)}的配方`,
                  onclick: () => {
                    // 从配件里点上来的（比如 极 › 臂甲 › 护腕 点"极"）也回到那件最上面
                    drill = { root: u, path: [] };
                    pick = { hero, id: u };
                    renderPanel(true);
                    // 矮屏格子要滚时，选中的那格可能在下面看不到
                    $("panel-body").querySelector(".cell.sel")?.scrollIntoView({ block: "nearest" });
                  },
                },
                icon(u, "ic-sm"),
                el("span", { text: name(u) }),
              ),
            ),
          ),
        )
      : null,
    facts(cur.id, only.has(cur.id) ? "only" : offer.has(cur.id) ? "also" : null),
  );
}

/** 详情（游戏里鼠标移到物品上看到的那些）：强化槽、属性、主动 / 被动说明，和上面的配方之间一条线；什么都没有时是 null。
 *  offer："also"（限时特惠也可能刷出）、"only"（只能从限时特惠刷到）时强化槽右边挂"限时特惠"标签 */
function facts(id, offer = null) {
  const it = item(id);
  const stats = it.stats || [];
  // "主动：xxx""被动：xxx"这种是小标题；空行只是分段，不画
  const desc = (it.desc || "")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => el("div", { class: /^(主动|被动|开关|使用|切换)：/.test(l) ? "dh" : "dl", text: l }));
  if (!it.slots && !offer && !stats.length && !desc.length) return null;
  const tag = offer
    ? el("span", {
        class: "offer-tag",
        title: offer === "only" ? "只能从限时特惠刷到：整件买、打折" : "限时特惠也可能刷出这件（打折），平时也能买、能合成",
        text: "限时特惠",
      })
    : null;
  return el(
    "div",
    { class: "facts" },
    it.slots || tag
      ? el(
          "div",
          { class: "slots" },
          it.slots
            ? el(
                "span",
                { class: "slots-in", title: `强化槽 ${it.slots} 个：配方拆到底有几件基础物品就有几个，基础物品 1 个` },
                el("span", { class: "slots-l", text: "强化槽" }),
                el("span", { class: "pips" }, Array.from({ length: it.slots }, () => el("i"))),
                el("span", { class: "slots-n", text: String(it.slots) }),
              )
            : null,
          tag,
        )
      : null,
    stats.length ? el("ul", { class: "stats" }, stats.map((l) => el("li", { text: l }))) : null,
    desc.length ? el("div", { class: "desc" }, desc) : null,
  );
}

/** 一个节点下一层的所有配件（几种配法都算），点开时按 id 找 */
const subNodes = (n) => (n.routes || []).flatMap((r) => r.children);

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

// ---------------------------------------------------------------- 清单

/** 换这个英雄的清单，存起来重画 */
function setPlan(hero, ids) {
  if (ids.length) state.plans[hero] = ids;
  else delete state.plans[hero];
  save();
  renderPanel(true);
}

/** 清单里每件拆开：{ id, done }（整件已经有了），或者
 *  { id, top, scroll, groups }：top 是它直接要的、不用再拆的（身上有的那件、基础物品），scroll 是它自己的卷轴；
 *  groups 是它直接要的中间件，每个一组：{ id, have: 身上用得上的, buy: 还要买的基础物品, scrolls: [[物品, 卷轴价]] }，
 *  这一组里更深的中间件（法师克星里的坚韧球）不再单独分组，拆进来，卷轴也算进来。
 *  身上的东西每件只算一次，按清单的顺序先到先得；有几种配法时按身上配件最多的那种算（一样多就是游戏文件里第一种） */
function planRows(plan) {
  const pool = new Map(owned);
  const take = (n) => pool.set(n.id, pool.get(n.id) - 1);
  return plan.map((id) => {
    if (pool.get(id) > 0) {
      pool.set(id, pool.get(id) - 1);
      return { id, done: true };
    }
    const tree = buildTree(id, data.items, pool);
    const top = [];
    const groups = [];
    for (const c of tree.children || []) {
      if (c.owned) {
        top.push({ id: c.id, own: true });
        take(c);
      } else if (!c.children) top.push({ id: c.id, own: false });
      else {
        const g = { id: c.id, have: [], buy: [], scrolls: [] };
        const walk = (n) => {
          if (n.owned) {
            g.have.push(n.id);
            take(n);
          } else if (!n.children) g.buy.push(n.id);
          else {
            if (n.scroll) g.scrolls.push([n.id, n.scroll]);
            n.children.forEach(walk);
          }
        };
        walk(c);
        groups.push(g);
      }
    }
    // 合不成的（阿哈利姆魔晶）：它自己就是要买的那件
    if (!tree.children) top.push({ id, own: false });
    return { id, top, scroll: tree.scroll || 0, groups };
  });
}

/** 清单浮窗：清单空了就藏起来。标题栏（按住拖）：清单 n/6、收起 / 展开、清空；收起时标题栏上排一溜小图标 */
function renderPlan(hero, plan) {
  planFloat.hidden = !plan.length;
  if (!plan.length) {
    planHead.replaceChildren();
    planBody.replaceChildren();
    placePlan();
    return;
  }
  const min = state.planMin;
  planFloat.classList.toggle("min", min);
  planHead.replaceChildren(
    el("span", { class: "plan-title", text: "清单" }),
    el("span", { class: "plan-n", text: `${plan.length}/${PLAN_MAX}` }),
    // 收起时标题栏上排一溜小图标，知道里面是什么
    min ? el("span", { class: "plan-mini" }, plan.map((id) => icon(id, "ic-mini"))) : el("span", { class: "plan-sp" }),
    el("button", {
      type: "button",
      class: "plan-btn",
      title: min ? "展开清单" : "收起清单，只留标题栏",
      text: min ? "展开" : "收起",
      onclick: () => {
        state.planMin = !state.planMin;
        save();
        renderPanel(true);
      },
    }),
    el("button", { type: "button", class: "plan-btn", text: "清空", onclick: () => setPlan(hero, []) }),
  );
  planBody.replaceChildren(...(min ? [] : planCard(hero, plan)));
  placePlan();
}

/** 清单浮窗的内容，每件一块（参照 midwaymadness.org 的合成清单，按中间件分组）：
 *    图标 名字 [它直接要的：身上有的、基础物品] [它自己的卷轴]            ×
 *      ↳ 中间件  [这一组拆到底的配件] [这一组的卷轴]
 *  每张卷轴都在它那件所在的那一行，一组里有几张时合成一块、鼠标移上去写明细。
 *  一件配件一个小块，只画图标、下面写单价（名字鼠标移上去看），已有的在前、绿框打勾写"已有"，同样的几件挨着。
 *  一行最多：名字那行 4 块（阿哈利姆神杖），中间件那行 6 块（欺诈师斗篷），一行放得下。整件已经有了就只写"已合成" */
function planCard(hero, plan) {
  const same = (ids) => [...new Set(ids)].flatMap((id) => ids.filter((x) => x === id));
  const chip = (id, own) => {
    const it = item(id);
    return el(
      "span",
      { class: `chip${own ? " own" : ""}`, title: own ? `${it.name}：身上有了` : it.cost ? `${it.name} · ${it.cost} 金` : it.name },
      icon(id, "ic-chip"),
      el("span", { class: "cp", text: own ? "已有" : it.cost ? String(it.cost) : "" }),
    );
  };
  const scrollChip = (scrolls) => {
    const sum = scrolls.reduce((s, [, v]) => s + v, 0);
    const tip = scrolls.length > 1 ? `卷轴一共 ${sum} 金：${scrolls.map(([id, v]) => `${name(id)} ${v}`).join(" + ")}` : `${name(scrolls[0][0])}的卷轴 ${sum} 金`;
    return el("span", { class: "chip scroll", title: tip }, el("img", { class: "ic-chip", src: "img/recipe.png", alt: "" }), el("span", { class: "cp", text: String(sum) }));
  };
  const chips = (have, buy, scrolls) =>
    el("div", { class: "chips" }, same(have).map((id) => chip(id, true)), same(buy).map((id) => chip(id, false)), scrolls.length ? scrollChip(scrolls) : null);
  const blocks = planRows(plan).map((r, i) =>
    el(
      "div",
      { class: "pb" },
      el(
        "div",
        { class: "pb-head" },
        icon(r.id, "ic-pb"),
        el("span", { class: "pb-name", text: name(r.id) }),
        r.done
          ? el("span", { class: "pb-done", text: "已合成 ✓" })
          : chips(
              r.top.filter((x) => x.own).map((x) => x.id),
              r.top.filter((x) => !x.own).map((x) => x.id),
              r.scroll ? [[r.id, r.scroll]] : [],
            ),
        el("button", { type: "button", class: "pb-x", title: "从清单里拿掉", text: "×", onclick: () => setPlan(hero, plan.filter((_, j) => j !== i)) }),
      ),
      r.done
        ? null
        : r.groups.map((g) =>
            el(
              "div",
              { class: "grp" },
              el("span", { class: "grp-l", title: name(g.id) }, icon(g.id, "ic-grp"), el("span", { text: name(g.id) })),
              chips(g.have, g.buy, g.scrolls),
            ),
          ),
    ),
  );
  return blocks;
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
