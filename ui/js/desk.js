/** 桌面端：百科，什么都能查，不跟着对局走（按当前英雄、身上装备筛选是覆盖层的事）。
 *
 *  标题栏上四页：装备、纪念品、强化词条、成就。前三页上面一排选英雄（默认全部英雄）、搜索。
 *  装备、纪念品：左边按组列格子，右边是点中那件的卡片：装备页和覆盖层同一张配方卡片（itemcard.js），
 *  下面再列哪些英雄刷得到；纪念品页是图标、名字、效果，下面列专属谁、哪些英雄的池子里有。
 *  强化词条：再分六类（augments.js），一个技能（一件纪念品）一张卡，四档数值排成四列。
 *  成就：木偶王通关的英雄、收集过的纪念品，自己打勾（achievements.js）。
 *  数据是 tools/export_pools.py 从本机游戏文件导出的 data/hero-pools.json、data/augments.json，跟着程序一起打包。 */
import { el } from "./dom.js";
import { loadPools, heroIcon, heroGrid, byCost } from "./pooldata.js";
import { recipeCard, fitChoices, itemImg } from "./itemcard.js";
import { TABS, loadAugments, augmentModels } from "./augments.js";
import { initAchievements, showAchievements } from "./achievements.js";
import { matchesItem } from "./aliases.js";

const STORE_KEY = "desk.v1";
const PAGES = ["items", "souvenirs", "augments", "achievements"];
const ATTR_LABEL = { str: "力量", agi: "敏捷", int: "智力", all: "全才" };
const ATTR_ORDER = ["str", "agi", "int", "all", ""];

const $ = (id) => document.getElementById(id);

let data = null;
/** [英雄 id, 英雄]，按主属性、再按名字排（选英雄的弹出框、卡片里列英雄都按这个顺序） */
let heroes = [];
/** 英雄 → heroGrid（和覆盖层的格子一样） */
let grids = {};
let all = null; // 全部英雄时的装备格子
let souv = null; // 纪念品：专属谁、在哪些英雄的主池 / 弹性池里
let aug = null; // 强化词条（data/augments.json），读不出来时是 Error

const RECENT_MAX = 8;

/** 记住的：在哪一页、选的哪个英雄（null 是全部英雄）、强化词条看的哪一类、最近看过的物品/纪念品 */
const state = { page: "items", hero: null, augTab: "hero", itemFilter: "all", souvFilter: "all", recentItems: [], recentSouvs: [] };
/** 每页各自的搜索词、点中的那件；不记 */
const query = { items: "", souvenirs: "", augments: "", achievements: "" };
const pick = { items: null, souvenirs: null };
/** 配方卡片往下点到哪了（itemcard.js 换了物品会自己回到第一层） */
const drill = { root: null, path: [] };

const item = (id) => data.items[id] || { name: id };
const name = (id) => item(id).name;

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

export async function initDesk() {
  const saved = load();
  state.page = PAGES.includes(saved.page) ? saved.page : "items";
  state.augTab = TABS.some(([k]) => k === saved.augTab) ? saved.augTab : "hero";
  state.itemFilter = ["all", "antique", "normal"].includes(saved.itemFilter) ? saved.itemFilter : "all";
  state.souvFilter = ["all", "first", "second"].includes(saved.souvFilter) ? saved.souvFilter : "all";
  state.recentItems = Array.isArray(saved.recentItems) ? saved.recentItems.filter((x) => typeof x === "string").slice(0, RECENT_MAX) : [];
  state.recentSouvs = Array.isArray(saved.recentSouvs) ? saved.recentSouvs.filter((x) => typeof x === "string").slice(0, RECENT_MAX) : [];
  // 强化词条和池子一起取，哪个先到都行；取不到只影响强化词条那页
  const augLoad = loadAugments().then(
    (a) => (aug = a),
    (e) => (aug = e),
  );
  for (const b of $("nav").querySelectorAll("button")) b.addEventListener("click", () => setPage(b.dataset.page));
  renderNav();

  try {
    data = await loadPools();
  } catch (e) {
    $("list").textContent = `池子数据读不出来：${e}`;
    throw e;
  }
  heroes = Object.entries(data.heroes).sort(
    ([, a], [, b]) => ATTR_ORDER.indexOf(a.attr) - ATTR_ORDER.indexOf(b.attr) || a.name.localeCompare(b.name, "zh"),
  );
  grids = Object.fromEntries(heroes.map(([id, h]) => [id, heroGrid(h, data)]));
  all = allGrid();
  souv = souvenirIndex();
  state.hero = data.heroes[saved.hero] ? saved.hero : null;

  buildPicker();
  initAchievements({ data, heroes, souv, attrs: ATTR_ORDER.map((a) => [a, ATTR_LABEL[a] || "其它"]) });
  const syncSearchWrap = () => $("search-wrap").classList.toggle("has-value", !!$("search").value);
  $("search").addEventListener("input", (e) => {
    query[state.page] = e.target.value;
    syncSearchWrap();
    if (state.page === "augments") renderAugs();
    else if (state.page === "achievements") showAchievements(true, e.target.value);
    else renderList();
  });
  $("search-clear").addEventListener("click", () => {
    $("search").value = "";
    query[state.page] = "";
    syncSearchWrap();
    if (state.page === "augments") renderAugs();
    else if (state.page === "achievements") showAchievements(true, "");
    else renderList();
    $("search").focus();
  });
  // 全局快捷键：Ctrl+K 或 / 聚焦搜索框；Esc 清空或失焦
  document.addEventListener("keydown", (e) => {
    const search = $("search");
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      search.focus();
      search.select();
      return;
    }
    if (e.key === "/" && document.activeElement !== search && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || "")) {
      e.preventDefault();
      search.focus();
      search.select();
      return;
    }
    if (e.key === "Escape" && document.activeElement === search) {
      if (search.value) {
        search.value = "";
        query[state.page] = "";
        syncSearchWrap();
        if (state.page === "augments") renderAugs();
        else if (state.page === "achievements") showAchievements(true, "");
        else renderList();
      } else {
        search.blur();
      }
    }
  });
  render();
  augLoad.then(() => state.page === "augments" && render());
}

function setPage(page) {
  if (!PAGES.includes(page) || page === state.page) return;
  state.page = page;
  save();
  closePicker();
  render();
}

function setHero(id) {
  state.hero = id && data.heroes[id] ? id : null;
  save();
  closePicker();
  render();
}

function render() {
  renderNav();
  if (!data) return;
  const augs = state.page === "augments";
  const achv = state.page === "achievements";
  $("browse").hidden = augs || achv;
  $("augs").hidden = !augs;
  $("aug-tabs").hidden = !augs;
  $("list-tabs").hidden = augs || achv;
  $("achv").hidden = !achv;
  $("achv-tools").hidden = !achv;
  // 成就不分英雄，选英雄藏起来
  $("hero-pick").hidden = achv;

  renderPicker();
  $("search").value = query[state.page];
  $("search-wrap").classList.toggle("has-value", !!query[state.page]);
  $("search-clear").hidden = !query[state.page];
  showAchievements(achv, query.achievements);
  if (achv) {
    $("search").placeholder = "搜英雄或纪念品名字、俗称或简称";
    return;
  }
  if (augs) {
    renderAugs();
    return;
  }
  $("hero-pick").classList.remove("idle");
  $("search").placeholder = state.page === "items" ? "搜装备名字、俗称或简称" : "搜纪念品名字或简称";
  renderListTabs();
  renderList();
  renderSide();
}

function renderNav() {
  for (const b of $("nav").querySelectorAll("button")) {
    const on = b.dataset.page === state.page;
    b.classList.toggle("active", on);
    b.setAttribute("aria-current", on ? "page" : "false");
  }
}

// ---------------------------------------------------------------- 选英雄

function buildPicker() {
  const pop = $("hero-pop");
  const tile = ([id, h]) =>
    el(
      "button",
      { type: "button", class: `hero-tile attr-${h.attr}`, "data-id": id, title: h.name, "aria-label": h.name, onclick: () => setHero(id) },
      heroIcon(data, id) ? el("img", { src: heroIcon(data, id), alt: "" }) : el("span", { text: h.name }),
    );
  const rows = ATTR_ORDER.map((a) => heroes.filter(([, h]) => (h.attr || "") === a))
    .filter((list) => list.length)
    .map((list) =>
      el(
        "div",
        { class: "hp-row" },
        el("span", { class: `hp-attr attr-${list[0][1].attr}`, text: ATTR_LABEL[list[0][1].attr] || "其它" }),
        el("div", { class: "hp-tiles" }, list.map(tile)),
      ),
    );
  pop.replaceChildren(el("button", { type: "button", class: "hp-all", "data-id": "", text: "全部英雄", onclick: () => setHero(null) }), ...rows);

  $("hero-btn").addEventListener("click", () => (pop.hidden ? openPicker() : closePicker()));
  $("hero-clear").addEventListener("click", () => setHero(null));
  // 点别处、按 Esc 收起来
  document.addEventListener("pointerdown", (e) => {
    if (!pop.hidden && !e.target.closest("#hero-pick")) closePicker();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePicker();
  });
}

function openPicker() {
  $("hero-pop").hidden = false;
  $("hero-btn").setAttribute("aria-expanded", "true");
}

function closePicker() {
  $("hero-pop").hidden = true;
  $("hero-btn").setAttribute("aria-expanded", "false");
}

function renderPicker() {
  const h = state.hero && data.heroes[state.hero];
  const portrait = h && heroIcon(data, state.hero);
  const btn = $("hero-btn");
  btn.className = `hero-btn${h?.attr ? ` attr-${h.attr}` : ""}`;
  btn.replaceChildren(
    portrait ? el("img", { class: "hb-portrait", src: portrait, alt: "" }) : el("span", { class: "hb-all", text: h ? "" : "全" }),
    el("span", { class: "hb-name", text: h ? h.name : "全部英雄" }),
    el("span", { class: "hb-caret", text: "▾" }),
  );
  btn.title = h ? `只看${h.name}能刷到的；点一下换英雄` : "所有英雄能刷到的都列出来；点一下选英雄";
  $("hero-clear").hidden = !h;
  for (const t of $("hero-pop").querySelectorAll("[data-id]")) t.classList.toggle("active", t.dataset.id === (state.hero || ""));
}

const GRP_KEY = { 古董: "antique", 装备: "normal", 限时特惠: "offer", 专属: "exclusive", 通用: "general", 主池: "main", 弹性池: "flex" };

function renderListTabs() {
  const box = $("list-tabs");
  const isItems = state.page === "items";
  const cur = isItems ? state.itemFilter : state.souvFilter;
  const opts = isItems
    ? [
        ["all", "全部"],
        ["antique", "古董"],
        ["normal", "装备"],
      ]
    : state.hero
      ? [
          ["all", "全部"],
          ["first", "主池"],
          ["second", "弹性池"],
        ]
      : [
          ["all", "全部"],
          ["first", "专属"],
          ["second", "通用"],
        ];
  box.replaceChildren(
    ...opts.map(([key, label]) =>
      el(
        "button",
        {
          type: "button",
          role: "tab",
          class: key === cur ? "active" : null,
          "aria-selected": String(key === cur),
          onclick: () => {
            if (isItems) state.itemFilter = key;
            else state.souvFilter = key;
            save();
            renderListTabs();
            renderList();
            $("list").scrollTop = 0;
          },
        },
        label,
      ),
    ),
  );
}

// ---------------------------------------------------------------- 左边的格子

/** 当前页按组列的东西：{ groups: [{ title, note, ids }], ...卡片要的 } */
function model() {
  return state.page === "items" ? itemsModel() : souvenirsModel();
}

/** 装备页：选了英雄就是覆盖层的那份格子（古董、装备、只能从限时特惠刷到的）；全部英雄是所有英雄的合起来 */
function itemsModel() {
  return state.hero ? grids[state.hero] : all;
}

/** 全部英雄：每个英雄的格子合起来。只能从特惠刷到的，只留哪个英雄都买不到、凑不出的 */
function allGrid() {
  const ids = new Set();
  const offer = new Set();
  const only = new Set();
  for (const g of Object.values(grids)) {
    for (const id of g.ids) ids.add(id);
    for (const id of g.offer) offer.add(id);
    for (const id of g.only) only.add(id);
  }
  for (const id of ids) only.delete(id);
  const groups = [
    { title: "古董", ids: byCost([...ids].filter((id) => item(id).antique), data.items) },
    { title: "装备", ids: byCost([...ids].filter((id) => !item(id).antique), data.items) },
    { title: "限时特惠", note: "哪个英雄都只能从特惠刷到，整件买", ids: byCost(only, data.items) },
  ].filter((x) => x.ids.length);
  return { groups, ids: groups.filter((x) => x.title !== "限时特惠").flatMap((x) => x.ids), combo: [], offer, only };
}

/** 纪念品：专属谁（一件只专属一个英雄）、在哪些英雄的主池 / 弹性池里 */
function souvenirIndex() {
  const owner = {};
  const main = {};
  const flex = {};
  const exclusive = [];
  const seen = new Set();
  for (const [hid, h] of heroes) {
    for (const s of h.exclusiveSouvenirs) {
      owner[s] = hid;
      exclusive.push(s);
    }
    for (const s of h.souvenirs) (main[s] ||= []).push(hid);
    for (const s of h.flexSouvenirs) (flex[s] ||= []).push(hid);
    for (const s of [...h.souvenirs, ...h.flexSouvenirs]) seen.add(s);
  }
  const general = [...seen].filter((s) => !owner[s]).sort((a, b) => name(a).localeCompare(name(b), "zh"));
  return { owner, main, flex, exclusive, general, all: new Set([...exclusive, ...general]) };
}

/** 纪念品页：选了英雄就是它的主池（专属的排前面）、弹性池；全部英雄是专属（按英雄排）、通用 */
function souvenirsModel() {
  const h = state.hero && data.heroes[state.hero];
  if (!h) {
    return {
      groups: [
        { title: "专属", note: "只有一个英雄刷得到，右下角是哪个英雄", ids: souv.exclusive },
        { title: "通用", note: "不专属哪个英雄，点开看哪些英雄刷得到", ids: souv.general },
      ],
    };
  }
  const mine = new Set(h.exclusiveSouvenirs);
  const ordered = (list) => [...list.filter((s) => mine.has(s)), ...list.filter((s) => !mine.has(s))];
  return {
    groups: [
      { title: "主池", note: "专属的排在前面", ids: ordered(h.souvenirs) },
      { title: "弹性池", ids: h.flexSouvenirs },
    ],
  };
}

function markHit(text, term) {
  const s = text || "";
  const t = (term || "").trim();
  if (!t) return s;
  const idx = s.toLowerCase().indexOf(t.toLowerCase());
  if (idx < 0) return s;
  return [s.slice(0, idx), el("mark", { class: "hl", text: s.slice(idx, idx + t.length) }), s.slice(idx + t.length)];
}

function renderList() {
  const m = model();
  const term = query[state.page].trim();
  $("search-clear").hidden = !term;
  const match = (id) => matchesItem(term, id, name(id));
  const f = state.page === "items" ? state.itemFilter : state.souvFilter;
  const visibleGroups =
    f === "all"
      ? m.groups
      : m.groups.filter((g) => {
          if (state.page === "items") return GRP_KEY[g.title] === f;
          if (f === "first") return g.title === "专属" || g.title === "主池";
          return g.title === "通用" || g.title === "弹性池";
        });
  let any = false;
  const blocks = visibleGroups.map((g) => {
    const ids = g.ids.filter(match);
    if (ids.length) any = true;
    if (!ids.length) return null;
    return el(
      "section",
      { class: "group", "data-grp": GRP_KEY[g.title] || null },
      el("h3", {}, g.title, el("span", { class: "grp-cnt", text: String(ids.length) }), g.note ? el("span", { class: "note", text: g.note }) : null),
      el("div", { class: "dgrid" }, ids.map((id) => cell(id, term))),
    );
  });
  // replaceChildren 会把 null 当成文字"null"，先滤掉
  const nodes = [
    ...blocks,
    any ? null : el("p", { class: "empty", text: term ? `没有名字里带"${query[state.page].trim()}"的` : "没有" }),
    state.page === "items" ? el("p", { class: "hint", text: "配方里要的中间件、能凑出来的是按配方推算的，游戏文件里没有直接写。" }) : null,
  ];
  $("list").replaceChildren(...nodes.filter(Boolean));
}

function cell(id, term = "") {
  const it = item(id);
  const owner = state.page === "souvenirs" && !state.hero ? souv.owner[id] : null;
  return el(
    "button",
    {
      type: "button",
      class: `dcell${id === pick[state.page] ? " sel" : ""}`,
      "data-id": id,
      title: it.cost ? `${it.name} · ${it.cost} 金` : it.name,
      onclick: () => choose(id),
    },
    el("span", { class: "dc-ic" }, itemImg(data, id, "ic-cell"), owner && heroIcon(data, owner) ? el("img", { class: "dc-hero", src: heroIcon(data, owner), alt: "" }) : null),
    el("span", { class: "dc-n" }, markHit(it.name, term)),
    it.cost ? el("span", { class: "dc-c", text: String(it.cost) }) : null,
  );
}

/** 点中一件：右边换成它的卡片，从第一层看起，并记进最近查看 */
function choose(id) {
  pick[state.page] = id;
  drill.root = null;
  const rk = state.page === "items" ? "recentItems" : "recentSouvs";
  if (data?.items[id]) {
    state[rk] = [id, ...state[rk].filter((x) => x !== id)].slice(0, RECENT_MAX);
    save();
  }
  for (const c of $("list").querySelectorAll(".dcell")) c.classList.toggle("sel", c.dataset.id === id);
  renderSide();
}

// ---------------------------------------------------------------- 右边的卡片

function renderSide() {
  const side = $("side");
  const m = model();
  const id = pick[state.page];
  // 换了英雄以后这件不在列表里了，就不显示
  if (!id || !m.groups.some((g) => g.ids.includes(id))) {
    pick[state.page] = null;
    const rk = state.page === "items" ? "recentItems" : "recentSouvs";
    const recent = state[rk].filter((rid) => m.groups.some((g) => g.ids.includes(rid)));
    side.replaceChildren(
      el(
        "div",
        { class: "side-empty" },
        el("img", { class: "se-ico", src: "img/app-icon.png", alt: "" }),
        el("div", { class: "se-title", text: state.page === "items" ? "选择一件装备查看详情" : "选择一件纪念品查看详情" }),
        state.page === "items"
          ? "点左边格子看配方、强化槽、属性和效果，以及哪些英雄刷得到。配方里的配件还能继续往下点。"
          : "点左边格子看纪念品效果，以及专属英雄和哪些英雄池子里有。",
        el("div", { class: "se-tip" }, "按 ", el("kbd", { text: "Ctrl+K" }), " 或 ", el("kbd", { text: "/" }), " 快速搜索，支持俗称 / 简称（如 LC、火女、大炮、BKB、A杖）"),
        recent.length
          ? el(
              "div",
              { class: "se-recent" },
              el("div", { class: "se-recent-title", text: "最近查看" }),
              el(
                "div",
                { class: "se-recent-list" },
                recent.map((rid) =>
                  el(
                    "button",
                    {
                      type: "button",
                      class: "se-rec-btn",
                      onclick: () => {
                        choose(rid);
                        $("list").querySelector(".dcell.sel")?.scrollIntoView({ block: "nearest" });
                      },
                    },
                    itemImg(data, rid, "se-rec-img"),
                    el("span", { text: name(rid) }),
                  ),
                ),
              ),
            )
          : null,
      ),
    );
    return;
  }
  side.replaceChildren(
    state.page === "items"
      ? recipeCard(id, {
          data,
          drill,
          rerender: renderSide,
          targets: m.ids,
          combo: m.combo,
          offer: m.offer,
          only: m.only,
          onlyNote: "只能从限时特惠刷到：整件买、打折，配件凑不齐，所以不画配方",
          onUse: (u) => {
            choose(u);
            $("list").querySelector(".dcell.sel")?.scrollIntoView({ block: "nearest" });
          },
          after: (cur) => whoHasItem(cur.id),
        })
      : recipeCard(id, { data, drill, rerender: renderSide, after: () => whoHasSouvenir(id) }),
  );
  fitChoices(side);
}

/** 装备：哪些英雄刷得到，分几种：池子里直接有、配方里要（中间件）、能凑出来、只能从特惠刷到 */
function whoHasItem(id) {
  const rows = { direct: [], part: [], combo: [], only: [] };
  for (const [hid, h] of heroes) {
    const g = grids[hid];
    if (h.items.includes(id) || h.antiques.includes(id)) rows.direct.push(hid);
    else if (g.combo.includes(id)) rows.combo.push(hid);
    else if (g.ids.includes(id)) rows.part.push(hid);
    else if (g.only.has(id)) rows.only.push(hid);
  }
  return who([
    ["池子里有", rows.direct, "商店会直接刷出这件"],
    ["配方里要", rows.part, "池子里没有这件，池子里的东西往下拆要用到它"],
    ["能凑出来", rows.combo, "池子里没有：配件都买得到、不要卷轴，凑齐自动合成"],
    ["只能特惠", rows.only, "这些英雄只能从限时特惠刷到，整件买"],
  ]);
}

function whoHasSouvenir(id) {
  const owner = souv.owner[id];
  if (owner) return who([["专属", [owner], "只有这个英雄刷得到"]]);
  return who([
    ["主池里有", souv.main[id] || [], null],
    ["弹性池里有", souv.flex[id] || [], null],
  ]);
}

/** 一行一种：左边说明，右边英雄头像（点了换成只看这个英雄）；所有英雄都有时只写"全部英雄" */
function who(rows) {
  const shown = rows.filter(([, list]) => list.length);
  if (!shown.length) return null;
  return el(
    "div",
    { class: "who-has" },
    el("div", { class: "wh-title", text: "哪些英雄刷得到" }),
    shown.map(([label, list, tip]) =>
      el(
        "div",
        { class: "wh-row" },
        el("span", { class: "wh-l", title: tip, text: label }),
        list.length === heroes.length
          ? el("span", { class: "wh-all", text: `全部 ${heroes.length} 个英雄` })
          : el(
              "div",
              { class: "wh-list" },
              list.map((hid) =>
                el(
                  "button",
                  {
                    type: "button",
                    class: `wh-hero${hid === state.hero ? " active" : ""}`,
                    title: `${data.heroes[hid].name}：点一下只看这个英雄`,
                    onclick: () => setHero(hid),
                  },
                  heroIcon(data, hid) ? el("img", { src: heroIcon(data, hid), alt: "" }) : el("span", { text: data.heroes[hid].name }),
                ),
              ),
            ),
      ),
    ),
  );
}

// ---------------------------------------------------------------- 强化词条

const AUG_SEARCH = {
  hero: "搜英雄（含俗称/简称）、技能或数值名",
  souvenir: "搜纪念品、简称或数值名",
  item: "搜物品（含俗称/简称）或效果",
  eldritch: "搜数值名",
};

function setAugTab(tab) {
  if (tab === state.augTab) return;
  state.augTab = tab;
  save();
  renderAugs();
  $("augs").scrollTop = 0;
}

/** 上面一排分类，下面画当前这类；这页不写条数 */
function renderAugs() {
  const box = $("augs");
  if (!aug || aug instanceof Error) {
    $("aug-tabs").replaceChildren();
    box.replaceChildren(el("p", { class: "empty", text: aug ? `强化数据读不出来：${aug}` : "读取中…" }));
    return;
  }
  const models = augmentModels({
    aug,
    data,
    heroes,
    hero: state.hero,
    term: query.augments,
    setHero,
    owner: souv.owner,
    souvenirGroups: () => souvenirsModel().groups,
  });
  const tab = state.augTab;
  $("aug-tabs").replaceChildren(
    ...TABS.map(([key, label]) =>
      el(
        "button",
        {
          type: "button",
          role: "tab",
          class: key === tab ? "active" : null,
          "aria-selected": String(key === tab),
          onclick: () => setAugTab(key),
        },
        label,
      ),
    ),
  );
  // 只有英雄技能、纪念品两类跟着选的英雄走
  const byHero = tab === "hero" || tab === "souvenir";
  $("hero-pick").classList.toggle("idle", !byHero);
  $("hero-pick").title = byHero ? "" : "这一类不分英雄";
  $("search").placeholder = AUG_SEARCH[tab] || "搜名字或效果";

  const term = query.augments.trim();
  box.replaceChildren(
    ...(models[tab].count
      ? models[tab].view()
      : [el("p", { class: "empty", text: term ? `没有带"${term}"的` : "没有" })]
    ).filter(Boolean),
  );
}
