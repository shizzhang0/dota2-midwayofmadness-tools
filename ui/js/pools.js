/** 英雄查询：选一个英雄，列出它在迷乱奇境里的商店池和纪念品池。
 *
 *  桌面端是百科，随便查，不跟着对局走；按玩家当前英雄、身上装备筛选是覆盖层的事。
 *  数据是 tools/export_pools.py 从本机游戏文件导出的 data/hero-pools.json，跟着程序一起打包。 */

import { loadPools, itemIcon, heroIcon } from "./pooldata.js";

const ATTR_LABEL = { str: "力量", agi: "敏捷", int: "智力", all: "全才" };
const ATTR_ORDER = ["str", "agi", "int", "all", ""];
const STORE_KEY = "pools.v1";

let data = null;
let selected = null;
let tab = "shop";

const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c);
  return e;
}

const item = (id) => data.items[id] || { name: id };
const name = (id) => item(id).name;

/** 物品图标；没有图标时占一个同样大小的空位，排版不乱 */
function icon(id, cls = "ic") {
  const src = itemIcon(data, id);
  if (id.startsWith("item_dark_carnival_relic_")) cls += " sq"; // 纪念品图是方的
  return src ? el("img", { class: cls, src, alt: "" }) : el("span", { class: `${cls} noimg` });
}

function load() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY)) || {};
  } catch {
    return {};
  }
}

function save() {
  localStorage.setItem(STORE_KEY, JSON.stringify({ selected, tab }));
}

export async function initPools() {
  try {
    data = await loadPools();
  } catch (e) {
    $("pool-body").textContent = `池子数据读不出来：${e}`;
    throw e;
  }
  const saved = load();
  tab = saved.tab === "souvenirs" ? "souvenirs" : "shop";
  selected = data.heroes[saved.selected] ? saved.selected : null;

  // 英雄头像墙：按主属性、再按名字排
  const heroes = Object.entries(data.heroes).sort(
    ([, a], [, b]) => ATTR_ORDER.indexOf(a.attr) - ATTR_ORDER.indexOf(b.attr) || a.name.localeCompare(b.name, "zh"),
  );
  $("hero-grid").replaceChildren(
    ...heroes.map(([id, h]) =>
      el(
        "button",
        { type: "button", class: `hero-tile attr-${h.attr}`, title: h.name, "aria-label": h.name, "data-id": id, onclick: () => select(id) },
        heroIcon(data, id) ? el("img", { src: heroIcon(data, id), alt: "" }) : el("span", { text: h.name }),
      ),
    ),
  );
  selected ||= heroes[0]?.[0] || null; // 第一次打开：墙上第一个
  for (const b of document.querySelectorAll("#pool-tabs button")) {
    b.addEventListener("click", () => {
      tab = b.dataset.tab;
      save();
      render();
    });
  }

  const s = data.source;
  $("pool-source").textContent =
    `数据来自本机游戏文件：Dota 版本 ${s.dotaVersion}（${s.versionDate}），模式 ${s.mode}。` +
    `"配方中间件"是按配方推算的，游戏文件里没有直接写。`;
  render();
}

function select(id) {
  if (!data.heroes[id]) return;
  selected = id;
  save();
  render();
}

function render() {
  if (!data) return;
  for (const b of document.querySelectorAll("#hero-grid .hero-tile")) {
    b.classList.toggle("active", b.dataset.id === selected);
  }
  renderBanner();

  for (const b of document.querySelectorAll("#pool-tabs button")) {
    b.classList.toggle("active", b.dataset.tab === tab);
  }

  const body = $("pool-body");
  body.replaceChildren();
  if (!selected) {
    body.append(el("p", { class: "empty", text: "选一个英雄。" }));
    return;
  }
  const h = data.heroes[selected];
  body.append(...(tab === "shop" ? shop(h) : souvenirs(h)));
}

function renderBanner() {
  const banner = $("hero-banner");
  const h = selected && data.heroes[selected];
  if (!h) {
    banner.replaceChildren();
    return;
  }
  const portrait = heroIcon(data, selected);
  banner.replaceChildren(
    portrait ? el("img", { class: "portrait", src: portrait, alt: "" }) : null,
    el(
      "div",
      { class: "who" },
      el("div", { class: "hero-name", text: h.name }),
      el(
        "div",
        { class: "hero-meta" },
        el("span", { class: `attr attr-${h.attr}`, text: ATTR_LABEL[h.attr] || "" }),
        `古董 ${h.antiques.length} · 装备 ${h.items.length} · 纪念品 ${h.souvenirs.length + h.flexSouvenirs.length}（专属 ${h.exclusiveSouvenirs.length}）`,
      ),
    ),
  );
}

function section(title, count, note, ...content) {
  return el(
    "section",
    { class: "pool" },
    el("h3", {}, title, el("span", { class: "count", text: String(count) }), note && el("span", { class: "note", text: note })),
    ...content,
  );
}

function tag(text, cls = "") {
  return el("span", { class: `tag ${cls}`, text });
}

function chip(id, ...tags) {
  const it = item(id);
  return el("span", { class: "chip", title: it.cost ? `${it.cost} 金` : "" }, icon(id), el("span", { text: it.name }), ...tags);
}

/** 配方里的一件配件：小图标 + 名字 */
function part(id) {
  return el("span", { class: "part", title: item(id).cost ? `${item(id).cost} 金` : "" }, icon(id, "ic-sm"), name(id));
}

const sep = (text) => el("span", { class: "sep", text });

function joinParts(ids, by) {
  return ids.flatMap((id, i) => (i ? [sep(by), part(id)] : [part(id)]));
}

/** 配方写成一行。几条路线只差一件配件时合起来写：臂甲 + 掠夺者之斧 / 神秘法杖 / 鹰歌弓 + 卷轴 */
function recipeLine(id) {
  const it = item(id);
  if (!it.recipe) return null;
  const scroll = it.scroll ? [sep("+"), el("span", { class: "part scroll", text: "卷轴" })] : [];
  const routes = it.recipe;
  let nodes;
  if (routes.length === 1) {
    nodes = [...joinParts(routes[0], "+"), ...scroll];
  } else {
    const common = routes[0].filter((c) => routes.every((r) => r.includes(c)));
    const rest = routes.map((r) => r.filter((c) => !common.includes(c)));
    if (common.length && rest.every((r) => r.length === 1)) {
      nodes = [...joinParts(common, "+"), sep("+"), ...joinParts(rest.map((r) => r[0]), "/"), ...scroll];
    } else {
      nodes = routes.flatMap((r, i) => [...(i ? [sep("或")] : []), ...joinParts(r, "+"), ...scroll]);
    }
  }
  return el("div", { class: "recipe" }, nodes);
}

/** 一件物品的卡片。sub 是标题下面那行（古董的配方），一直显示；
 *  属性和描述：collapsible 时点开才显示（古董），否则直接显示（纪念品） */
function itemCard(id, tags, { sub = null, collapsible = false } = {}) {
  const it = item(id);
  const head = [
    el(
      "div",
      { class: "head" },
      icon(id, "ic-lg"),
      el(
        "div",
        { class: "title" },
        el(
          "div",
          { class: "title-row" },
          el("span", { class: "name", text: it.name }),
          ...tags,
          it.cost ? el("span", { class: "cost", title: "金币", text: String(it.cost) }) : null,
        ),
        sub,
      ),
    ),
  ];
  const stats = it.stats || [];
  const more = [
    stats.length ? el("ul", { class: "stats" }, stats.map((l) => el("li", { text: l }))) : null,
    it.desc ? el("p", { class: "desc", text: it.desc }) : null,
  ].filter(Boolean);
  if (!collapsible || !more.length) return el("div", { class: "card-item" }, ...head, ...more);
  return el("details", { class: "card-item" }, el("summary", {}, ...head), ...more);
}

function shop(h) {
  const shared = data.shared;
  const allItems = new Set(shared.allHeroItems);
  const allAntiques = new Set(shared.allHeroAntiques);
  const offer = new Set(shared.offer);
  const upgradeOf = h.offerUpgrades || {};

  const antiques = h.antiques.map((id) =>
    itemCard(id, [allAntiques.has(id) ? tag("全英雄") : null], { sub: recipeLine(id), collapsible: true }),
  );

  const offerChips = shared.offer.map((id) =>
    upgradeOf[id]
      ? chip(id, el("span", { class: "upgrade" }, sep("→"), icon(upgradeOf[id]), tag(`本英雄是 ${name(upgradeOf[id])}`, "hi")))
      : chip(id),
  );

  return [
    section("古董池", h.antiques.length, "点开看属性和效果", el("div", { class: "cards" }, antiques)),
    section(
      "本英雄装备池",
      h.items.length,
      null,
      el(
        "div",
        { class: "chips" },
        h.items.map((id) => chip(id, allItems.has(id) ? tag("全英雄") : null, offer.has(id) ? tag("限时特惠", "dim") : null)),
      ),
    ),
    section(
      "配方中间件",
      h.intermediates.length,
      "装备池和古董按配方展开出来的，推算",
      el("div", { class: "chips small" }, h.intermediates.map((id) => chip(id))),
    ),
    (h.combinable || []).length
      ? section(
          "能凑出来的",
          h.combinable.length,
          "池子里没有，但不要卷轴、配件都买得到，凑齐自动合成，推算",
          el("div", { class: "chips" }, h.combinable.map((id) => chip(id))),
        )
      : null,
    section(
      "限时特惠可能刷出的物品",
      shared.offer.length,
      "商店每次只有一个限时特惠格子，从这里面抽，所有英雄共用",
      el("div", { class: "chips small" }, offerChips),
    ),
  ].filter(Boolean);
}

function souvenirs(h) {
  const mine = new Set(h.exclusiveSouvenirs);
  const card = (id) => itemCard(id, [mine.has(id) ? tag("专属", "hi") : null]);
  const ordered = (list) => [...list.filter((id) => mine.has(id)), ...list.filter((id) => !mine.has(id))];
  return [
    section("主池", h.souvenirs.length, "专属的排在前面", el("div", { class: "cards" }, ordered(h.souvenirs).map(card))),
    section("弹性池", h.flexSouvenirs.length, null, el("div", { class: "cards" }, ordered(h.flexSouvenirs).map(card))),
  ];
}
