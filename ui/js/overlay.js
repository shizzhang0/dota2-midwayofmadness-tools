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
 *  选人界面（还没选定英雄）时，木偶王通关过的英雄（桌面端标的，clears.js）在游戏的头像上画一个金色 ✓，
 *  位置按游戏的选人界面布局算（heroselect.js），不吃鼠标，点头像照常选人。
 *  限时特惠也可能刷出的，详情里强化槽右边挂"限时特惠"标签；只能从特惠拿到的（公共池里本英雄买不到、凑不出的，本英雄换成的专属整件，
 *  比如斧王的原力鞋）放在最后一组"限时特惠"：刷不刷得出来看运气、只能整件买，所以点开不画配方、不能加入清单。
 *  它们拆出来的配件（原力鞋里的原力法杖、望远镜里的以太透镜）买不到，不放。
 *  随便翻、随便查是桌面端的事。 */
import { invoke, listen, reportErrors, STALE_MS } from "./source.js";
import { loadPools, isEventMap, ownedItems, buildTree, heroGrid, heroIcon } from "./pooldata.js";
import { el } from "./dom.js";
import { recipeCard, fitChoices, itemImg, facts } from "./itemcard.js";
import { watchClears } from "./clears.js";
import { heroCardRects } from "./heroselect.js";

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
let cleared = new Set(); // 木偶王通关过的英雄
let shuffle = { phase: "idle", round: 0, total_rounds: 7, total_slots: 0, message: "", slots: [] };
let marksShown = ""; // 上次画 ✓ 用的屏幕大小 + 英雄，没变就不重画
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
  tab: saved.tab === "antique" || saved.tab === "normal" ? saved.tab : "all",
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
const shuffleMarks = $("shuffle-marks");
const shuffleBar = $("shuffle-bar");
const shuffleBtn = $("shuffle-btn");
const ovTabs = $("ov-tabs");
const itemTipEl = $("item-tip");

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

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const item = (id) => data?.items[id] || { name: id };
const name = (id) => item(id).name;

/** 物品图标；没有图标时占一个同样大小的空位 */
const icon = (id, cls) => itemImg(data, id, cls);

// ---------------------------------------------------------------- 显示、位置、鼠标区域

function inEventMatch() {
  const inMatch = !!last?.map && Date.now() - lastAt < STALE_MS;
  return front && inMatch && isEventMap(last.map);
}

function shuffleActive() {
  return front && shuffle.phase !== "idle";
}

function visible() {
  return inEventMatch() || shuffleActive();
}

function update() {
  const ev = inEventMatch();
  const sh = shuffleActive();
  document.body.classList.toggle("hidden", !(ev || sh));
  // 洗牌激活时（含实战与回放）临时收起装备面板、清单浮窗与小图标：
  // 1) 避免桌面 GDI 抓屏把面板/清单（尤其是右侧清单压住第 5 列）拍进去干扰追踪；
  // 2) 开箱定格时也不挡住左右两列箱子，点「关闭」后自动恢复原状
  document.body.classList.toggle("shuffle-only", sh);
  if (!ev || sh) hideTip();
  renderShuffle();
  reportRects();
  renderMarks();
}

const REWARD_META = {
  heart: { text: "♥", cls: "heart" },
  book: { text: "书", cls: "book" },
  gold500: { text: "500", cls: "gold500" },
  gold150: { text: "150", cls: "gold150" },
};

function renderShuffle() {
  const active = shuffleActive();
  shuffleBar.hidden = !active;
  if (shuffleBtn) {
    shuffleBtn.classList.toggle("on", shuffle.phase !== "idle");
    shuffleBtn.textContent = shuffle.phase === "idle" ? "洗牌" : "洗牌中";
  }
  if (!active) {
    shuffleMarks.replaceChildren();
    return;
  }
  const done = shuffle.phase === "done";
  shuffleBar.replaceChildren(
    el("span", { class: `sf-dot ${shuffle.phase}` }),
    el("span", { class: "sf-msg", text: shuffle.message || (done ? "洗牌完成" : "洗牌助手运行中") }),
    el("button", {
      type: "button",
      class: "sf-btn",
      text: done ? "再来一局" : "重置",
      onclick: () => invoke("shuffle_start").catch(() => {}),
    }),
    el("button", {
      type: "button",
      class: "sf-btn dim",
      text: "关闭",
      onclick: () => {
        shuffle = { phase: "idle", round: 0, total_rounds: 7, total_slots: 0, message: "", slots: [] };
        update();
        invoke("shuffle_stop").catch(() => {});
      },
    }),
  );
  if (!shuffle.slots?.length) {
    shuffleMarks.replaceChildren();
    return;
  }
  const marks = shuffle.slots.map((s) => {
    const meta = REWARD_META[s.reward] || { text: "?", cls: "gold150" };
    return el("span", {
      class: `sf-tag ${meta.cls}${s.ambig ? " ambig" : ""}`,
      style: `left:${(s.x * 100).toFixed(2)}%;top:${(s.y * 100).toFixed(2)}%`,
      text: s.ambig ? `${meta.text}?` : meta.text,
    });
  });
  shuffleMarks.replaceChildren(...marks);
}

/** 选人界面上、还没选定英雄时，在通关过的英雄头像右上角画 ✓。选定那一刻 GSI 的 hero 段才有名字，游戏的头像那排也同时收起 */
function renderMarks() {
  const picking = visible() && last?.map?.game_state === "DOTA_GAMERULES_STATE_HERO_SELECTION" && !last.hero?.name;
  const dpr = devicePixelRatio;
  const key = picking && data && cleared.size ? `${innerWidth}x${innerHeight}@${dpr}|${[...cleared].sort()}` : "";
  if (key === marksShown) return;
  marksShown = key;
  const rects = key && heroCardRects(data.heroes, Math.round(innerWidth * dpr), Math.round(innerHeight * dpr));
  if (!rects) {
    $("clears").replaceChildren();
    return;
  }
  const marks = [...cleared]
    .filter((id) => rects.has(id))
    .map((id) => {
      const r = rects.get(id);
      const size = Math.round(Math.min(r.w * 0.36, r.h * 0.3));
      const inset = Math.max(2, Math.round(size * 0.12));
      const css = (v) => `${v / dpr}px`;
      return el("img", {
        class: "clear-mark",
        src: "img/cleared.svg",
        alt: "",
        style: `left:${css(r.x + r.w - size - inset)};top:${css(r.y + inset)};width:${css(size)};height:${css(size)}`,
      });
    });
  $("clears").replaceChildren(...marks);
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

/** 把小图标、面板、洗牌状态条的矩形报给 Rust：只有这几块吃鼠标，其余地方穿透到游戏。藏起来时报空 */
function reportRects() {
  const rects = [];
  if (!document.body.classList.contains("hidden")) {
    const ev = inEventMatch();
    const list = [
      ...(ev && !shuffleActive() ? [fab, ...(panel.hidden ? [] : [panelMain, side]), planFloat] : []),
      shuffleBar,
    ];
    for (const e of list) {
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
  renderMarks();
});

// ---------------------------------------------------------------- 内容

/** 英雄、身上物品变了才重画；force 时（点开、换分页、选另一件）一定重画 */
function renderPanel(force = false) {
  const hero = last?.hero?.name;
  const h = data?.heroes[hero] || null;
  const key = `${hero}|${[...owned].map(([k, v]) => `${k}*${v}`).sort().join(",")}`;
  if (!force && key === shown) return;
  shown = key;
  const g = h && heroGrid(h, data);
  // 清单浮窗和面板分开：面板收起也画。清单里只留格子里有的（数据换过版本、英雄池子变了时对不上的不画，下次改清单时去掉）
  const plan = g ? (state.plans[hero] || []).filter((id) => g.ids.includes(id)) : [];
  renderPlan(hero, plan);
  if (panel.hidden) {
    if (tipAnchor?.closest("#panel")) hideTip();
    return;
  }

  const body = $("panel-body");
  if (!h) {
    $("panel-who").replaceChildren(el("span", { class: "hero-name", text: "迷乱奇境" }));
    ovTabs.hidden = true;
    body.replaceChildren(el("p", { class: "empty", text: data ? "选好英雄后，这里显示它的古董、装备和合成路径。" : "池子数据还没读出来。" }));
    side.replaceChildren();
    side.hidden = col.hidden = true;
    place();
    return;
  }
  const portrait = heroIcon(data, hero);
  $("panel-who").replaceChildren(portrait ? el("img", { class: "portrait", src: portrait, alt: "" }) : null, el("span", { class: "hero-name", text: h.name }));

  const tabItems = [
    ["all", "全部"],
    ["antique", "古董"],
    ["normal", "装备"],
  ];
  ovTabs.hidden = false;
  ovTabs.replaceChildren(
    ...tabItems.map(([key, label]) =>
      el("button", {
        type: "button",
        "aria-pressed": String(state.tab === key),
        text: label,
        onclick: () => {
          if (state.tab === key) return;
          state.tab = key;
          save();
          hideTip();
          renderPanel(true);
        },
      }),
    ),
  );
  const shownGroups =
    state.tab === "all"
      ? g.groups
      : g.groups.filter((grp) => (state.tab === "antique" ? grp.title === "古董" : grp.title === "装备"));
  const { blocks, card } = shop(shownGroups, { combo: g.combo, offer: g.offer, only: g.only, hero, plan });
  body.replaceChildren(...blocks);
  side.replaceChildren(...(card ? [card] : []));
  side.hidden = col.hidden = !card;
  // "或"框：一行放得下就一行，放不下就一种配法一行
  fitChoices(side);
  // 配方卡片出现、变宽会改面板宽度；面板在小图标左边时要跟着挪。ResizeObserver 也会调，
  // 但页面不在前台渲染时它不触发，这里直接调一次
  place();
}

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
        "data-tip-id": id,
        "data-tip-offer": only.has(id) ? "only" : offer.has(id) ? "also" : null,
        "data-tip-combo": combo.includes(id) ? "1" : null,
        onclick: () => {
          hideTip();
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

/** 选中那件的配方卡片（itemcard.js）：左上角一个按钮把正在看的这件放进清单（格子里有的才行），点一次放一件，
 *  同一件可以放几次；拿掉在清单浮窗里。右上角 × 关掉卡片（不选了），点格子再打开。
 *  点"能合成"里的一件就换成看那件，和点格子一样 */
function detail(id, { targets = [], combo = [], offer = new Set(), only = new Set(), hero = null, plan = [] } = {}) {
  // 加没加过都一样写"加入清单"，点一次加一件；满了变灰
  const full = plan.length >= PLAN_MAX;
  const add = (cur) =>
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
  return recipeCard(id, {
    data,
    drill,
    rerender: () => renderPanel(true),
    targets,
    combo,
    offer,
    only,
    buttons: (cur) => [close, add(cur)],
    onUse: (u) => {
      // 从配件里点上来的（比如 极 › 臂甲 › 护腕 点"极"）也回到那件最上面
      drill = { root: u, path: [] };
      pick = { hero, id: u };
      renderPanel(true);
      // 矮屏格子要滚时，选中的那格可能在下面看不到
      $("panel-body").querySelector(".cell.sel")?.scrollIntoView({ block: "nearest" });
    },
  });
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
  const costOf = (id) => item(id).cost || 0;
  return plan.map((id) => {
    if (pool.get(id) > 0) {
      pool.set(id, pool.get(id) - 1);
      return { id, done: true, need: 0 };
    }
    const tree = buildTree(id, data.items, pool);
    const top = [];
    const groups = [];
    let need = tree.scroll || 0;
    for (const c of tree.children || []) {
      if (c.owned) {
        top.push({ id: c.id, own: true });
        take(c);
      } else if (!c.children) {
        top.push({ id: c.id, own: false });
        need += costOf(c.id);
      } else {
        const g = { id: c.id, have: [], buy: [], scrolls: [] };
        const walk = (n) => {
          if (n.owned) {
            g.have.push(n.id);
            take(n);
          } else if (!n.children) {
            g.buy.push(n.id);
            need += costOf(n.id);
          } else {
            if (n.scroll) {
              g.scrolls.push([n.id, n.scroll]);
              need += n.scroll;
            }
            n.children.forEach(walk);
          }
        };
        walk(c);
        groups.push(g);
      }
    }
    // 合不成的（阿哈利姆魔晶）：它自己就是要买的那件
    if (!tree.children) {
      top.push({ id, own: false });
      need += costOf(id);
    }
    return { id, top, scroll: tree.scroll || 0, groups, need };
  });
}

/** 清单浮窗：清单空了就藏起来。标题栏（按住拖）：清单 n/6、收起 / 展开、清空；收起时标题栏上排一溜小图标 */
function renderPlan(hero, plan) {
  planFloat.hidden = !plan.length;
  if (!plan.length) {
    if (tipAnchor?.closest("#plan-float")) hideTip();
    planHead.replaceChildren();
    planBody.replaceChildren();
    placePlan();
    return;
  }
  const min = state.planMin;
  const rows = planRows(plan);
  const totalNeed = rows.reduce((s, r) => s + (r.need || 0), 0);
  planFloat.classList.toggle("min", min);
  planHead.replaceChildren(
    el("span", { class: "plan-title", text: "清单" }),
    el("span", { class: "plan-n", text: `${plan.length}/${PLAN_MAX}` }),
    el("span", { class: `plan-need${totalNeed ? "" : " done"}`, text: totalNeed ? `还差 ${totalNeed}` : "已齐" }),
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
  planBody.replaceChildren(...(min ? [] : planCard(hero, plan, rows)));
  placePlan();
}

/** 清单浮窗的内容，每件一块（参照 midwaymadness.org 的合成清单，按中间件分组）：
 *    图标 名字 [它直接要的：身上有的、基础物品] [它自己的卷轴]            ×
 *      ↳ 中间件  [这一组拆到底的配件] [这一组的卷轴]
 *  每张卷轴都在它那件所在的那一行，一组里有几张时合成一块、鼠标移上去写明细。
 *  一件配件一个小块，只画图标、下面写单价（名字鼠标移上去看），已有的在前、绿框打勾写"已有"，同样的几件挨着。
 *  一行最多：名字那行 4 块（阿哈利姆神杖），中间件那行 6 块（欺诈师斗篷），一行放得下。整件已经有了就只写"已合成" */
function planCard(hero, plan, rows) {
  const same = (ids) => [...new Set(ids)].flatMap((id) => ids.filter((x) => x === id));
  const chip = (id, own) => {
    const it = item(id);
    return el(
      "span",
      { class: `chip${own ? " own" : ""}`, "data-tip-id": id, "data-tip-own": own ? "1" : null },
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
  const blocks = rows.map((r, i) =>
    el(
      "div",
      { class: "pb" },
      el(
        "div",
        { class: "pb-head" },
        el(
          "span",
          { class: "pb-item", "data-tip-id": r.id },
          icon(r.id, "ic-pb"),
          el(
            "span",
            { class: "pb-txt" },
            el("span", { class: "pb-name", text: name(r.id) }),
            !r.done && r.need > 0 ? el("span", { class: "pb-need", text: `差 ${r.need}` }) : null,
          ),
        ),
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
              el("span", { class: "grp-l", "data-tip-id": g.id }, icon(g.id, "ic-grp"), el("span", { text: name(g.id) })),
              chips(g.have, g.buy, g.scrolls),
            ),
          ),
    ),
  );
  return blocks;
}

// ---------------------------------------------------------------- 独立穿透 ItemTip

const TIP_DELAY_MS = 140;
const TIP_GAP = 8;
let tipTimer = null;
let tipAnchor = null;
let tipBody = null;

function hideTip() {
  clearTimeout(tipTimer);
  tipTimer = null;
  if (tipAnchor?.dataset.savedTitle !== undefined) {
    tipAnchor.setAttribute("title", tipAnchor.dataset.savedTitle);
    delete tipAnchor.dataset.savedTitle;
  }
  tipAnchor = null;
  tipBody = null;
  if (itemTipEl) {
    itemTipEl.hidden = true;
    delete itemTipEl.dataset.scrollable;
    delete itemTipEl.dataset.moreTop;
    delete itemTipEl.dataset.moreBottom;
  }
}

function syncTipOverflow() {
  if (!itemTipEl || !tipBody || itemTipEl.hidden) return;
  const max = tipBody.scrollHeight - tipBody.clientHeight;
  const canScroll = max > 2;
  if (canScroll) itemTipEl.dataset.scrollable = "1";
  else delete itemTipEl.dataset.scrollable;
  if (canScroll && tipBody.scrollTop > 2) itemTipEl.dataset.moreTop = "1";
  else delete itemTipEl.dataset.moreTop;
  if (canScroll && tipBody.scrollTop < max - 2) itemTipEl.dataset.moreBottom = "1";
  else delete itemTipEl.dataset.moreBottom;
}

function tipContainerFor(anchor) {
  if (anchor.closest("#plan-float")) return planFloat;
  if (anchor.closest("#panel")) return panel;
  return anchor;
}

function showTip(anchor) {
  if (!data || !itemTipEl || document.body.classList.contains("hidden") || shuffleActive()) return;
  if (!anchor.isConnected) return;
  const id = anchor.dataset.tipId;
  const it = id && data.items[id];
  if (!it) return;
  // 正在看右侧配方卡片的那件格子，不再重复弹悬浮窗
  if (anchor.classList.contains("cell") && pick?.id === id && !side.hidden) return;

  const offer = anchor.dataset.tipOffer || null;
  const extra = anchor.dataset.tipOwn
    ? "身上已有"
    : anchor.dataset.tipCombo
      ? "凑齐配件自动合成"
      : offer === "only"
        ? "只能从限时特惠刷到"
        : null;
  const bodyContent = facts(data, id, offer);
  const body = el("div", { class: "it-body" }, bodyContent);
  const scrollHint = el("div", { class: "it-scroll", text: "滚轮滚动查看" });
  const head = el(
    "div",
    { class: "it-head" },
    icon(id, "ic-tip"),
    el(
      "div",
      { class: "it-meta" },
      el("div", { class: "it-name", text: it.name }),
      it.cost || extra
        ? el(
            "div",
            { class: "it-sub" },
            it.cost ? el("span", { class: "it-cost", text: `${it.cost} 金` }) : null,
            extra ? el("span", { text: extra }) : null,
          )
        : null,
    ),
  );
  itemTipEl.replaceChildren(head, body, scrollHint);
  itemTipEl.hidden = false;
  tipAnchor = anchor;
  tipBody = body;
  body.scrollTop = 0;

  // 清除原生 title 防止双重气泡（保留无悬浮窗场景的原语义，仅在展开悬浮窗时去掉）
  if (anchor.hasAttribute("title")) {
    anchor.dataset.savedTitle = anchor.getAttribute("title");
    anchor.removeAttribute("title");
  }

  // 定位到所属面板/浮窗外侧，不挡住相邻格子或配件；两侧优先挑空余更宽的一侧
  const box = tipContainerFor(anchor).getBoundingClientRect();
  const ar = anchor.getBoundingClientRect();
  const tw = itemTipEl.offsetWidth;
  const th = itemTipEl.offsetHeight;
  const spaceRight = innerWidth - box.right - TIP_GAP - 8;
  const spaceLeft = box.left - TIP_GAP - 8;
  const preferLeft = anchor.closest("#plan-float") ? spaceLeft >= tw || spaceLeft >= spaceRight : !(spaceRight >= tw || spaceRight >= spaceLeft);
  const left = preferLeft ? box.left - TIP_GAP - tw : box.right + TIP_GAP;
  itemTipEl.style.left = `${clamp(left, 8, Math.max(8, innerWidth - tw - 8))}px`;
  itemTipEl.style.top = `${clamp(Math.round((ar.top + ar.bottom) / 2 - th / 2), 8, Math.max(8, innerHeight - th - 8))}px`;
  syncTipOverflow();
}

document.addEventListener("mouseover", (e) => {
  const target = e.target instanceof Element ? e.target.closest("[data-tip-id]") : null;
  if (!target) return;
  if (target === tipAnchor) return;
  hideTip();
  tipTimer = setTimeout(() => {
    tipTimer = null;
    showTip(target);
  }, TIP_DELAY_MS);
});
document.addEventListener("mouseout", (e) => {
  const from = e.target instanceof Element ? e.target.closest("[data-tip-id]") : null;
  if (!from) return;
  const to = e.relatedTarget instanceof Element ? e.relatedTarget.closest("[data-tip-id]") : null;
  if (from === to) return;
  hideTip();
});
document.addEventListener("pointerdown", hideTip, true);
document.addEventListener("scroll", (e) => {
  if (e.target !== tipBody) hideTip();
}, true);
document.addEventListener("wheel", (e) => {
  if (!tipBody || !tipAnchor || itemTipEl.hidden) return;
  if (tipBody.scrollHeight <= tipBody.clientHeight) return;
  const over = e.target instanceof Element ? e.target.closest("[data-tip-id]") : null;
  if (over !== tipAnchor) return;
  e.preventDefault();
  tipBody.scrollTop += e.deltaY;
  syncTipOverflow();
}, { passive: false });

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
  renderMarks();
});

listen("shuffle-state", (st) => {
  if (st?.phase) shuffle = st;
  update();
});
invoke("shuffle_status").then(
  (st) => {
    if (st?.phase) shuffle = st;
    update();
  },
  () => {},
);
shuffleBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  const stop = shuffle.phase !== "idle";
  if (stop) {
    shuffle = { phase: "idle", round: 0, total_rounds: 7, total_slots: 0, message: "", slots: [] };
    update();
  }
  invoke(stop ? "shuffle_stop" : "shuffle_start").catch(() => {});
});

watchClears((r) => {
  cleared = r.heroes;
  renderMarks();
});

panel.hidden = !state.open;
fab.classList.toggle("open", state.open);
place();

// 断流也要能藏起来：断了不会再有包来触发 update
setInterval(update, 1000);
