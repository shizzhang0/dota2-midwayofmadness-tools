/** 英雄查询：选一个英雄，列出它在迷乱奇境里的商店池和纪念品池。
 *
 *  桌面端是百科，随便查，不跟着对局走；按玩家当前英雄、身上装备筛选是覆盖层的事。
 *  数据是 tools/export_pools.py 从本机游戏文件导出的 data/hero-pools.json，跟着程序一起打包。 */

const ATTR_LABEL = { str: "力量", agi: "敏捷", int: "智力", all: "全才" };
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
    const res = await fetch("data/hero-pools.json");
    data = await res.json();
  } catch (e) {
    $("pool-body").textContent = `池子数据读不出来：${e}`;
    throw e;
  }
  const saved = load();
  tab = saved.tab === "souvenirs" ? "souvenirs" : "shop";
  selected = data.heroes[saved.selected] ? saved.selected : null;

  const pick = $("hero-pick");
  const groups = {};
  for (const [id, h] of Object.entries(data.heroes)) (groups[h.attr] ||= []).push([id, h]);
  for (const attr of ["str", "agi", "int", "all", ""]) {
    if (!groups[attr]) continue;
    const og = el("optgroup", { label: ATTR_LABEL[attr] || "其他" });
    groups[attr].sort((a, b) => a[1].name.localeCompare(b[1].name, "zh"));
    for (const [id, h] of groups[attr]) og.append(el("option", { value: id, text: h.name }));
    pick.append(og);
  }
  selected ||= pick.options[0]?.value || null; // 第一次打开：列表里第一个
  pick.addEventListener("change", () => select(pick.value));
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

/** 英雄的中文名，数据还没加载或不是活动英雄时返回空 */
export function heroLabel(id) {
  return data?.heroes[id]?.name || "";
}

function select(id) {
  if (!data.heroes[id]) return;
  selected = id;
  save();
  render();
}

function render() {
  if (!data) return;
  const pick = $("hero-pick");
  if (selected) pick.value = selected;
  else pick.selectedIndex = -1;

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
  return el("span", { class: "chip", title: it.cost ? `${it.cost} 金` : "" }, it.name, ...tags);
}

/** 配方写成一行。几条路线只差一件配件时合起来写：臂甲 + 掠夺者之斧 / 神秘法杖 / 鹰歌弓 + 卷轴 */
function recipeText(id) {
  const it = item(id);
  if (!it.recipe) return null;
  const scroll = it.scroll ? " + 卷轴" : "";
  const routes = it.recipe;
  if (routes.length === 1) return routes[0].map(name).join(" + ") + scroll;
  const common = routes[0].filter((c) => routes.every((r) => r.includes(c)));
  const rest = routes.map((r) => r.filter((c) => !common.includes(c)));
  if (common.length && rest.every((r) => r.length === 1)) {
    return [...common.map(name), rest.map((r) => name(r[0])).join(" / ")].join(" + ") + scroll;
  }
  return routes.map((r) => r.map(name).join(" + ") + scroll).join("　或　");
}

/** 一件物品的卡片。sub 是标题下面那行（古董的配方），一直显示；
 *  属性和描述：collapsible 时点开才显示（古董），否则直接显示（纪念品） */
function itemCard(id, tags, { sub = null, collapsible = false } = {}) {
  const it = item(id);
  const head = [
    el(
      "div",
      { class: "head" },
      el("span", { class: "name", text: it.name }),
      ...tags,
      it.cost ? el("span", { class: "cost", title: "金币", text: String(it.cost) }) : null,
    ),
    sub && el("div", { class: "sub", text: sub }),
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
    itemCard(id, [allAntiques.has(id) ? tag("全英雄") : null], { sub: recipeText(id), collapsible: true }),
  );

  const offerChips = shared.offer.map((id) =>
    upgradeOf[id] ? chip(id, tag(`本英雄升级成 ${name(upgradeOf[id])}`, "hi")) : chip(id),
  );

  return [
    section("古董池", h.antiques.length, "下面一行是配方，点开看属性和效果", el("div", { class: "cards" }, antiques)),
    section(
      "本英雄装备池",
      h.items.length,
      null,
      el(
        "div",
        { class: "chips" },
        h.items.map((id) => chip(id, allItems.has(id) ? tag("全英雄") : null, offer.has(id) ? tag("特惠", "dim") : null)),
      ),
    ),
    section(
      "配方中间件",
      h.intermediates.length,
      "装备池和古董按配方展开出来的，推算",
      el("div", { class: "chips small" }, h.intermediates.map((id) => chip(id))),
    ),
    section(
      `公共 ${(100 - (shared.offerDiscount || 0)) / 10} 折特惠池`,
      shared.offer.length,
      `所有英雄共用，${shared.offerDiscount}% 折扣`,
      el("div", { class: "chips small" }, offerChips),
    ),
  ];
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
