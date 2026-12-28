/** 强化词条页：data/augments.json（tools/export_augments.py 从本机游戏文件导出）。
 *
 *  分三类，上面一排切换：英雄技能、纪念品、物品。英雄技能、纪念品跟着选的英雄走，
 *  别的几类不分英雄。一条强化一行一项数值，四档（普通、罕见、稀有、传说）排成四列；某档是 0 就是这档没有这项，画成"—"。
 *  一个技能（一件纪念品）一张小卡，卡片按窗口宽度排成几栏。 */
import { el } from "./dom.js";
import { heroIcon } from "./pooldata.js";
import { itemImg } from "./itemcard.js";
import { matchesHero, matchesItem } from "./aliases.js";

export const TABS = [
  ["hero", "英雄技能"],
  ["souvenir", "纪念品"],
  ["item", "物品"],
];

const POOL_TAG = {
  scepter: ["神杖", "改的是阿哈利姆神杖带来的技能或效果（游戏文件里归在神杖强化池）"],
  shard: ["魔晶", "改的是阿哈利姆魔晶带来的技能或效果（游戏文件里归在魔晶强化池）"],
};
const NO_DROP = ["不掉落", "游戏文件里标了 AffixDropDisabled：不会作为掉落出现"];

let loading = null;

/** 只取一次，之后都用同一份 */
export function loadAugments() {
  loading ||= fetch("data/augments.json").then((r) => {
    if (!r.ok) throw new Error(`data/augments.json ${r.status}`);
    return r.json();
  });
  return loading;
}

/** 每类筛完（英雄、搜索词）剩下的：{ 类: { count, view } }，count 只用来判断是不是空的，view() 画出来 */
export function augmentModels(ctx) {
  const term = ctx.term.trim().toLowerCase();
  const match = (...texts) => !term || texts.some((t) => t && t.toLowerCase().includes(term));
  // 一条强化能搜到的字：每项数值的名字、说明、神杖 / 魔晶 / 不掉落
  const augHit = (a) =>
    match(...a.lines.map((l) => l.label), a.note, a.pool && POOL_TAG[a.pool][0], a.noDrop && NO_DROP[0]);
  const models = {
    hero: heroModel(ctx, match, augHit),
    souvenir: souvenirModel(ctx, match, augHit),
    item: listModel(ctx.aug.items, (x) => matchesItem(term, x.id, x.name) || match(x.desc) || augHit(x), (list) => itemView(ctx, list)),
    eldritch: listModel(ctx.aug.eldritch.list, augHit, (list) => eldritchView(ctx, list)),
    event: listModel(ctx.aug.events, (x) => match(x.name, x.npc, ...x.lines), (list) => eventView(list)),
    tool: listModel(ctx.aug.tools, (x) => match(x.name, x.desc), (list) => toolView(list)),
  };
  return models;
}

function listModel(all, hit, view) {
  const list = all.filter(hit);
  return { count: list.length, view: () => view(list) };
}

// ---------------------------------------------------------------- 英雄技能

/** 选了英雄只列它的技能；全部英雄按英雄分段。英雄名、技能名搜中了整个技能都列，不然只列数值名搜中的那几条 */
function heroModel(ctx, match, augHit) {
  const ids = ctx.hero ? [ctx.hero] : ctx.heroes.map(([id]) => id);
  let count = 0;
  const sections = [];
  for (const hid of ids) {
    const heroHit = matchesHero(ctx.term, hid, ctx.data.heroes[hid]?.name);
    const abilities = [];
    for (const ab of ctx.aug.heroes[hid] || []) {
      const augs = heroHit || match(ab.name) ? ab.augments : ab.augments.filter(augHit);
      if (!augs.length) continue;
      abilities.push({ ab, augs });
      count += augs.length;
    }
    if (abilities.length) sections.push({ hid, abilities });
  }
  return { count, view: () => heroView(ctx, sections) };
}

function heroView(ctx, sections) {
  const cards = (abilities) =>
    el(
      "div",
      { class: "aug-cols" },
      abilities.map(({ ab, augs }) =>
        card(
          ctx,
          [ab.icon ? el("img", { class: "ac-ic", src: `img/${ab.icon}`, alt: "" }) : null, el("span", { class: "ac-n" }, markHit(ab.name, ctx.term))],
          augs.map((a) => augRows(a, true, ctx.term)),
        ),
      ),
    );
  if (ctx.hero) return [legend(ctx), ...sections.map((s) => cards(s.abilities)), heroHint()];
  return [
    legend(ctx),
    ...sections.map(({ hid, abilities }) =>
      el(
        "section",
        { class: "aug-sec" },
        el(
          "h3",
          {},
          el(
            "button",
            { type: "button", class: "sec-hero", title: `只看${ctx.data.heroes[hid].name}`, onclick: () => ctx.setHero(hid) },
            heroIcon(ctx.data, hid) ? el("img", { src: heroIcon(ctx.data, hid), alt: "" }) : null,
            el("span", { text: ctx.data.heroes[hid].name }),
          ),
        ),
        cards(abilities),
      ),
    ),
    heroHint(),
  ];
}

function heroHint() {
  return el("p", {
    class: "hint",
    text:
      "冷却时间、魔法消耗、充能恢复时间这几项游戏文件里没写单位，按百分比减算的：" +
      "比如森海飞霞爆栗出击冷却 19/16/13/10 秒，传说档冷却强化是 20，按秒减就成 0 了。",
  });
}

// ---------------------------------------------------------------- 纪念品

/** 分组和纪念品页一样（选了英雄：主池、弹性池；全部英雄：专属、通用），只留有强化的 */
function souvenirModel(ctx, match, augHit) {
  let count = 0;
  const groups = [];
  for (const g of ctx.souvenirGroups()) {
    const rows = [];
    for (const id of g.ids) {
      const s = ctx.aug.souvenirs[id];
      if (!s) continue;
      const augs = matchesItem(ctx.term, id, s.name) ? s.augments : s.augments.filter(augHit);
      if (!augs.length) continue;
      rows.push({ id, s, augs });
      count += augs.length;
    }
    if (rows.length) groups.push({ title: g.title, rows });
  }
  return { count, view: () => souvenirView(ctx, groups) };
}

function souvenirView(ctx, groups) {
  return [
    legend(ctx),
    ...groups.map((g) =>
      el(
        "section",
        { class: "aug-sec" },
        el("h3", {}, g.title),
        el(
          "div",
          { class: "aug-cols" },
          g.rows.map(({ id, s, augs }) => {
            const owner = !ctx.hero && ctx.owner[id];
            return card(
              ctx,
              [
                el("span", { class: "ac-ic-wrap" }, itemImg(ctx.data, id, "ac-ic"),
                  owner && heroIcon(ctx.data, owner) ? el("img", { class: "ac-hero", src: heroIcon(ctx.data, owner), alt: "", title: `${ctx.data.heroes[owner].name}专属` }) : null),
                el("span", { class: "ac-n" }, markHit(s.name, ctx.term)),
              ],
              augs.map((a) => augRows(a, true, ctx.term)),
            );
          }),
        ),
      ),
    ),
    el("p", { class: "hint", text: "纪念品强化大多只有稀有、传说两档。有几条顺带改英雄技能，数值名前面写了技能名。" }),
  ];
}

// ---------------------------------------------------------------- 物品、邪异

function itemView(ctx, list) {
  return [
    legend(ctx),
    el(
      "div",
      { class: "aug-grid" },
      list.map((x) =>
        card(
          ctx,
          [x.icon ? el("img", { class: "ac-ic", src: `img/${x.icon}`, alt: "" }) : null, el("span", { class: "ac-n" }, markHit(x.name, ctx.term)), tags(x)],
          [
            augRows(x, false, ctx.term),
            x.desc ? el("p", { class: "ac-desc", text: x.desc }) : null,
            x.cost ? el("p", { class: "ac-note", text: `这条单独定了加价：${x.cost.join(" / ")}` }) : null,
          ],
        ),
      ),
    ),
    el("p", { class: "hint", text: "物品强化不分英雄，加强的是镶着它的那件物品（或者同一件物品上别的强化）。" }),
  ];
}

function eldritchView(ctx, list) {
  return [
    el(
      "p",
      { class: "aug-intro" },
      `${ctx.aug.eldritch.from}难度起出现。邪异强化是负面效果：装备镶着它的物品时削弱自己。` +
        "商店里的邪异有的叠在一条正常强化上，档位跟那条强化一样；有的单独出现，按普通档。" +
        "强化净化工具能把邪异去掉。",
    ),
    legend(ctx, false),
    list.length
      ? el("div", { class: "aug-cols" }, card(ctx, [el("span", { class: "ac-n", text: "邪异" })], list.map((a) => augRows(a))))
      : null,
  ];
}

// ---------------------------------------------------------------- 奇遇、镶孔工具

/** 奇遇：只有一档，照游戏里的说明一行一项；按哪个 NPC 给的分卡 */
function eventView(list) {
  // 按 NPC 分卡片；同一个 NPC 同名的几条（斯小拉的深潜：哪项属性加、哪项减，6 种）合成一条
  const byNpc = new Map();
  for (const x of list) {
    const k = x.npc || "其它";
    if (!byNpc.has(k)) byNpc.set(k, new Map());
    const byName = byNpc.get(k);
    if (!byName.has(x.name)) byName.set(x.name, []);
    byName.get(x.name).push(x);
  }
  return [
    el("p", { class: "aug-intro", text: "活动里的 NPC 给的强化，只有一档。" }),
    el(
      "div",
      { class: "aug-grid narrow" },
      [...byNpc].map(([npc, byName]) =>
        el(
          "div",
          { class: "acard" },
          el(
            "div",
            { class: "ac-h plain" },
            el("span", { class: "ac-t" }, el("span", { class: "ac-n", text: npc })),
          ),
          [...byName.values()].map(eventRow),
        ),
      ),
    ),
  ];
}

/** 一条奇遇；xs 是同名的几种，只有一种就照写，几种就按第一项分行："+30 力量  -20 敏捷 或 -20 智力" */
function eventRow(xs) {
  const x = xs[0];
  const line = (l) => el("span", { class: `ev-l${l.startsWith("-") ? " neg" : ""}`, text: l });
  let body;
  if (xs.length === 1) body = x.lines.map((l) => el("div", {}, line(l)));
  else {
    const byFirst = new Map();
    for (const v of xs) {
      if (!byFirst.has(v.lines[0])) byFirst.set(v.lines[0], []);
      byFirst.get(v.lines[0]).push(v.lines.slice(1));
    }
    body = el(
      "div",
      { class: "ev-grid" },
      [...byFirst].map(([first, rests]) => [
        line(first),
        el(
          "span",
          {},
          rests.map((rest, i) => [i ? el("span", { class: "ev-or", text: "或" }) : null, rest.map((l, j) => [j ? "，" : null, line(l)])]),
        ),
      ]),
    );
  }
  return el(
    "div",
    { class: "ev" },
    x.icon ? el("img", { class: "ev-ic", src: `img/${x.icon}`, alt: "" }) : el("span", { class: "ev-ic" }),
    el(
      "div",
      { class: "ev-b" },
      el("div", { class: "ev-n", text: x.name }),
      body,
    ),
  );
}

function toolView(list) {
  return [
    el("p", { class: "aug-intro", text: "对镶好的强化用的工具。标了限时特惠的会在限时特惠里刷出来。" }),
    el("div", { class: "aug-grid" },
      list.map((x) =>
        el(
          "div",
          { class: "acard" },
          el(
            "div",
            { class: "ac-h plain" },
            el("span", { class: "ac-t" },
              x.icon ? el("img", { class: "ac-ic wide", src: `img/${x.icon}`, alt: "" }) : null,
              el("span", { class: "ac-n", text: x.name }),
              x.offer ? el("span", { class: "tag offer", title: "限时特惠里会刷出来", text: "限时特惠" }) : null),
          ),
          x.desc ? el("p", { class: "ac-desc", text: x.desc }) : null,
        ),
      ),
    ),
  ];
}

// ---------------------------------------------------------------- 共用

function markHit(text, term) {
  const s = text || "";
  const t = (term || "").trim();
  if (!t) return s;
  const idx = s.toLowerCase().indexOf(t.toLowerCase());
  if (idx < 0) return s;
  return [s.slice(0, idx), el("mark", { class: "hl", text: s.slice(idx, idx + t.length) }), s.slice(idx + t.length)];
}

/** 一张卡：标题行右边是四档的名字，下面一条条强化 */
function card(ctx, title, body) {
  return el(
    "div",
    { class: "acard" },
    el("div", { class: "ac-h" }, el("span", { class: "ac-t" }, title), ctx.aug.rarities.map((r, i) => el("span", { class: `th t${i}`, text: r.name }))),
    body,
  );
}

/** 一条强化：一项数值一行，名字 + 四档；神杖 / 魔晶 / 不掉落标在第一行名字后面（withTags 为 false 时不标，物品卡标在标题上） */
function augRows(a, withTags = true, term = "") {
  return el(
    "div",
    { class: "aug" },
    a.lines.map((l, i) =>
      el(
        "div",
        { class: "aug-line" },
        el("span", { class: "al" }, markHit(l.label, term), i === 0 && withTags ? tags(a) : null),
        l.tiers.map((v, t) => el("span", { class: `tv t${t}${v === "0" ? " zero" : ""}`, text: v === "0" ? "—" : v + (l.pct ? "%" : "") })),
      ),
    ),
    a.note ? el("div", { class: "aug-note", text: a.note }) : null,
  );
}

function tags(a) {
  return [
    a.pool ? el("span", { class: `tag ${a.pool}`, title: POOL_TAG[a.pool][1], text: POOL_TAG[a.pool][0] }) : null,
    a.noDrop ? el("span", { class: "tag nodrop", title: NO_DROP[1], text: NO_DROP[0] }) : null,
  ];
}

/** 最上面一行：四档的颜色、加价（邪异没有加价，cost 为 false 不写），以及高于传说档的说明 */
function legend(ctx, cost = true) {
  return el(
    "div",
    { class: "aug-legend" },
    el("span", { text: "四档" }),
    ctx.aug.rarities.map((r, i) =>
      el("span", { class: `lg t${i}` }, el("span", { class: "lg-dot", "aria-hidden": "true" }), el("b", { text: r.name }), cost && r.cost ? el("span", { class: "lg-c", text: `加价 ${r.cost}` }) : null),
    ),
    cost ? el("span", { class: "lg-note", text: "加价：商店里配件带这档强化，价格多这么多。某档是“—”就是这档没有这项。" }) : null,
    cost
      ? el(
          "span",
          { class: "lg-more" },
          "升级可继续升至 ",
          el("b", { class: "t4", text: "远古 Lv.5" }),
          " → ",
          el("b", { class: "t5", text: "神圣 Lv.6" }),
          " → ",
          el("b", { class: "t6", text: "不朽 Lv.7+" }),
          "（本机文件仅含前 4 档静态数值）",
        )
      : null,
  );
}
