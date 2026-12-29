/** 游戏内覆盖层（方案 A：暗黑马戏团 × 魔典 HUD）。
 *  窗口铺满主显示器，平时整窗鼠标穿透；只有小图标、展开的面板、清单浮窗和洗牌条吃鼠标（hittest.rs），
 *  窗口也不抢焦点，点完直接按技能键就行。 */
import { invoke, listen, reportErrors, STALE_MS } from "./source.js";
import { loadPools, isEventMap, ownedItems, buildTree, heroGrid, heroIcon } from "./pooldata.js";
import { el } from "./dom.js";
import { recipeCard, fitChoices, itemImg, facts } from "./itemcard.js";
import { watchClears } from "./clears.js";
import { heroCardRects } from "./heroselect.js";
import { loadOverlayPrefs, watchOverlayPrefs } from "./ovprefs.js";

reportErrors();

const STORE_KEY = "overlay.v1";
const GAP = 8;
const DRAG_PX = 4;
const PLAN_MAX = 6;

let front = true;
let lastAt = 0;
let last = null;
let data = null;
let owned = new Map();
let cleared = new Set();
let prefs = loadOverlayPrefs();
let shuffle = { phase: "idle", round: 0, total_rounds: 7, total_slots: 0, message: "", slots: [] };
let shuffleShown = "";
let marksShown = "";
let shown = "";
let pick = null;
let drill = { root: null, path: [] };

const saved = load();
const state = {
  x: Number.isFinite(saved.x) ? saved.x : null,
  y: Number.isFinite(saved.y) ? saved.y : null,
  side: saved.side === "left" || saved.side === "right" ? saved.side : null,
  open: saved.open === true,
  compact: saved.compact === true,
  tab: saved.tab === "antique" || saved.tab === "normal" ? saved.tab : "all",
  planX: Number.isFinite(saved.planX) ? saved.planX : null,
  planY: Number.isFinite(saved.planY) ? saved.planY : null,
  planMin: saved.planMin === true,
  plans: Object.fromEntries(
    Object.entries(saved.plans && typeof saved.plans === "object" ? saved.plans : {})
      .filter(([, ids]) => Array.isArray(ids))
      .map(([hero, ids]) => [hero, ids.filter((id) => typeof id === "string").slice(0, PLAN_MAX)]),
  ),
};

const $ = (id) => document.getElementById(id);
const fab = $("fab");
const fabBadge = $("fab-badge");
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
const compactBtn = $("ov-compact-btn");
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
const icon = (id, cls) => itemImg(data, id, cls);

function syncCompact() {
  document.body.classList.toggle("ov-compact", state.compact);
  if (compactBtn) {
    compactBtn.textContent = state.compact ? "紧凑" : "标准";
    compactBtn.classList.toggle("on", state.compact);
  }
}
compactBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  state.compact = !state.compact;
  save();
  syncCompact();
  place();
});
syncCompact();

// ---------------------------------------------------------------- 显示、位置、鼠标区域

function inEventMatch() {
  if (!prefs.enabled) return false;
  const inMatch = !!last?.map && Date.now() - lastAt < STALE_MS;
  return front && inMatch && isEventMap(last.map);
}

function shuffleActive() {
  if (!prefs.enabled || !prefs.shuffle) return false;
  return front && shuffle.phase !== "idle";
}

function visible() {
  return inEventMatch() || shuffleActive();
}

function update() {
  prefs = loadOverlayPrefs();
  if ((!prefs.enabled || !prefs.shuffle) && shuffle.phase !== "idle") {
    shuffle = { phase: "idle", round: 0, total_rounds: 7, total_slots: 0, message: "", slots: [] };
    invoke("shuffle_stop").catch(() => {});
  }
  const ev = inEventMatch();
  const sh = shuffleActive();
  document.body.classList.toggle("hidden", !(ev || sh));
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
  const slotsKey = active && shuffle.slots?.length
    ? shuffle.slots.map((s) => `${s.reward}:${s.ambig ? 1 : 0}@${Math.round(s.x * 1000)},${Math.round(s.y * 1000)}`).join(";")
    : "";
  const key = `${active}|${prefs.shuffle}|${shuffle.phase}|${shuffle.round}|${shuffle.total_rounds}|${shuffle.message}|${slotsKey}`;
  if (key === shuffleShown) return;
  shuffleShown = key;

  shuffleBar.hidden = !active;
  if (shuffleBtn) {
    shuffleBtn.hidden = !prefs.shuffle;
    shuffleBtn.classList.toggle("on", shuffle.phase !== "idle");
    shuffleBtn.textContent = shuffle.phase === "idle" ? "洗牌" : "洗牌中";
  }
  if (!active) {
    shuffleMarks.replaceChildren();
    return;
  }
  const done = shuffle.phase === "done";
  const totalRounds = Math.max(1, Number(shuffle.total_rounds) || 7);
  const litRounds = done ? totalRounds : Math.max(0, Math.min(totalRounds, Number(shuffle.round) || 0));

  shuffleBar.replaceChildren(
    el("span", { class: `sf-dot ${shuffle.phase}` }),
    el("span", { class: "sf-msg", text: shuffle.message || (done ? "洗牌完成" : "洗牌助手运行中") }),
    el(
      "span",
      { class: `sf-rounds${done ? " done" : ""}`, title: `进度 ${litRounds}/${totalRounds} 轮` },
      Array.from({ length: totalRounds }, (_, idx) => el("i", { class: idx < litRounds ? "on" : null })),
    ),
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

function renderMarks() {
  const picking = prefs.enabled && prefs.clears && visible() && last?.map?.game_state === "DOTA_GAMERULES_STATE_HERO_SELECTION" && !last.hero?.name;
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

function sideOf() {
  return state.side ?? (state.x + fab.offsetWidth / 2 < innerWidth / 2 ? "right" : "left");
}

function place() {
  const W = innerWidth;
  const H = innerHeight;
  const size = fab.offsetWidth;
  state.x ??= 12;
  state.y = clamp(state.y ?? Math.round(H * 0.24), 0, H - size);
  const open = !panel.hidden;
  const right = open && sideOf() === "right";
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

draggable(fab, {
  start: () => [state.x, state.y],
  move: (x, y) => {
    state.side = null;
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

const head = $("panel-head");
draggable(head, {
  canStart: (e) => !e.target.closest("button"),
  start: () => [state.x, state.y],
  move: (x, y) => {
    state.side ??= sideOf();
    state.x = x;
    state.y = Math.min(y, Math.max(0, innerHeight - panel.offsetHeight));
    place();
  },
  end: (moved) => {
    if (moved) save();
  },
});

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

function renderPanel(force = false) {
  const hero = last?.hero?.name;
  const h = data?.heroes[hero] || null;
  const key = `${hero}|${[...owned].map(([k, v]) => `${k}*${v}`).sort().join(",")}`;
  if (!force && key === shown) return;
  shown = key;
  const g = h && heroGrid(h, data);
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
  $("panel-who").replaceChildren(...[portrait ? el("img", { class: "portrait", src: portrait, alt: "" }) : null, el("span", { class: "hero-name", text: h.name })].filter(Boolean));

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
  fitChoices(side);
  place();
}

function shop(groups, { combo = [], offer = new Set(), only = new Set(), hero = null, plan = [] } = {}) {
  const ids = groups.flatMap((g) => g.ids);
  const targets = ids.filter((id) => !only.has(id));
  const sel = pick?.hero === hero && ids.includes(pick.id) ? pick.id : null;
  const planSet = new Set(plan);

  const cell = (id, isAnt) =>
    el(
      "button",
      {
        type: "button",
        class: `cell${isAnt ? " ant" : ""}${only.has(id) ? " only" : ""}${id === sel ? " sel" : ""}`,
        "data-tip-id": id,
        "data-tip-offer": only.has(id) ? "only" : offer.has(id) ? "also" : null,
        "data-tip-combo": combo.includes(id) ? "1" : null,
        onclick: () => {
          hideTip();
          drill = { root: id, path: [] };
          pick = { hero, id };
          renderPanel(true);
        },
      },
      icon(id, "ic-cell"),
      planSet.has(id) ? el("span", { class: "cell-pin", title: "已在出装清单中", text: "★" }) : null,
    );

  const blocks = groups.flatMap((g, i) => {
    const isAnt = g.title === "古董";
    return [
      g.title
        ? el(
            "div",
            { class: `section-title${i ? " sub" : ""}${isAnt ? " ant" : ""}` },
            g.title,
            g.note ? el("span", { class: "st-note", text: g.note }) : null,
          )
        : null,
      el("div", { class: "grid" }, g.ids.map((id) => cell(id, isAnt))),
    ];
  });
  return { blocks: blocks.filter(Boolean), card: sel ? detail(sel, { targets, combo, offer, only, hero, plan }) : null };
}

function detail(id, { targets = [], combo = [], offer = new Set(), only = new Set(), hero = null, plan = [] } = {}) {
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
    buttons: (cur) => [add(cur), close],
    onUse: (u) => {
      drill = { root: u, path: [] };
      pick = { hero, id: u };
      renderPanel(true);
      $("panel-body").querySelector(".cell.sel")?.scrollIntoView({ block: "nearest" });
    },
  });
}

// ---------------------------------------------------------------- 清单

function setPlan(hero, ids) {
  if (ids.length) state.plans[hero] = ids;
  else delete state.plans[hero];
  save();
  renderPanel(true);
}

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
    if (!tree.children) {
      top.push({ id, own: false });
      need += costOf(id);
    }
    return { id, top, scroll: tree.scroll || 0, groups, need };
  });
}

function renderPlan(hero, plan) {
  const rows = plan.length ? planRows(plan) : [];
  const pendingCount = rows.filter((r) => !r.done).length;
  if (fabBadge) {
    fabBadge.hidden = pendingCount === 0;
    fabBadge.textContent = String(pendingCount);
  }

  planFloat.hidden = !plan.length;
  if (!plan.length) {
    if (tipAnchor?.closest("#plan-float")) hideTip();
    planHead.replaceChildren();
    planBody.replaceChildren();
    placePlan();
    return;
  }
  const min = state.planMin;
  const totalNeed = rows.reduce((s, r) => s + (r.need || 0), 0);
  const totalCost = rows.reduce((s, r) => s + (item(r.id).cost || 0), 0);
  const pct = totalCost > 0 ? clamp(Math.round(((totalCost - totalNeed) / totalCost) * 100), 0, 100) : 100;

  planFloat.classList.toggle("min", min);
  planHead.replaceChildren(
    ...[
      el(
        "div",
        { class: "plan-head-row" },
        el("span", { class: "plan-title", text: "出装清单" }),
        el("span", { class: "plan-n", text: `${plan.length}/${PLAN_MAX}` }),
        el("span", { class: `plan-need${totalNeed ? "" : " done"}`, text: totalNeed ? `还差 ${totalNeed}` : "已齐 ✓" }),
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
      ),
      !min ? el("div", { class: "plan-prog", title: `已完成约 ${pct}%` }, el("i", { style: `width:${pct}%` })) : null,
    ].filter(Boolean),
  );
  planBody.replaceChildren(...(min ? [] : planCard(hero, plan, rows)));
  placePlan();
}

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
  return rows.map((r, i) =>
    el(
      "div",
      { class: `pb${r.done ? " is-done" : ""}` },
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
      el(
        "div",
        { class: "it-name-row" },
        el("span", { class: "it-name", text: it.name }),
        it.antique ? el("span", { class: "ic-badge-ant", text: "古董" }) : null,
      ),
      it.cost || extra
        ? el(
            "div",
            { class: "it-sub" },
            it.cost ? el("span", { class: "it-cost" }, el("span", { class: "coin-dot", "aria-hidden": "true" }), `${it.cost} 金`) : null,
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

  if (anchor.hasAttribute("title")) {
    anchor.dataset.savedTitle = anchor.getAttribute("title");
    anchor.removeAttribute("title");
  }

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

watchOverlayPrefs((p) => {
  prefs = p;
  update();
});

panel.hidden = !state.open;
fab.classList.toggle("open", state.open);
place();

setInterval(update, 1000);
