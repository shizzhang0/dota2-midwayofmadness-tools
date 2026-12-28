/** 强化词条页：规整响应式网格 + 全部英雄模式下的左侧英雄快跳轨 + 胶囊表头数据卡。 */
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

export function loadAugments() {
  loading ||= fetch("data/augments.json").then((r) => {
    if (!r.ok) throw new Error(`data/augments.json ${r.status}`);
    return r.json();
  });
  return loading;
}

export function augmentModels(ctx) {
  const term = ctx.term.trim().toLowerCase();
  const match = (...texts) => !term || texts.some((t) => t && t.toLowerCase().includes(term));
  const augHit = (a) =>
    match(...a.lines.map((l) => l.label), a.note, a.pool && POOL_TAG[a.pool][0], a.noDrop && NO_DROP[0]);
  return {
    hero: heroModel(ctx, match, augHit),
    souvenir: souvenirModel(ctx, match, augHit),
    item: listModel(ctx.aug.items, (x) => matchesItem(term, x.id, x.name) || match(x.desc) || augHit(x), (list) => itemView(ctx, list)),
    eldritch: listModel(ctx.aug.eldritch.list, augHit, (list) => eldritchView(ctx, list)),
    event: listModel(ctx.aug.events, (x) => match(x.name, x.npc, ...x.lines), (list) => eventView(list)),
    tool: listModel(ctx.aug.tools, (x) => match(x.name, x.desc), (list) => toolView(list)),
  };
}

function listModel(all, hit, view) {
  const list = all.filter(hit);
  return { count: list.length, view: () => view(list) };
}

// ---------------------------------------------------------------- 英雄技能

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
  if (ctx.hero) {
    return [el("div", { class: "aug-main" }, legend(ctx), ...sections.map((s) => cards(s.abilities)), heroHint())];
  }

  const secEls = new Map();
  const content = el(
    "div",
    { class: "aug-main" },
    legend(ctx),
    ...sections.map(({ hid, abilities }) => {
      const sec = el(
        "section",
        { class: "aug-sec", "data-hid": hid },
        el(
          "h3",
          {},
          el(
            "button",
            { type: "button", class: "sec-hero", title: `只看${ctx.data.heroes[hid].name}`, onclick: () => ctx.setHero(hid) },
            heroIcon(ctx.data, hid) ? el("img", { src: heroIcon(ctx.data, hid), alt: "" }) : null,
            el("span", { text: ctx.data.heroes[hid].name }),
            el("span", { class: "sec-hero-cnt", text: `${abilities.length} 技能` }),
          ),
        ),
        cards(abilities),
      );
      secEls.set(hid, sec);
      return sec;
    }),
    heroHint(),
  );

  // 多英雄浏览时，左侧展示快速定位轨
  if (sections.length <= 1) return [content];

  const jumpBtns = [];
  const jumpRail = el(
    "aside",
    { class: "aug-jump", "aria-label": "快速定位英雄" },
    el("div", { class: "aug-jump-title", text: `英雄定位 (${sections.length})` }),
    el(
      "div",
      { class: "aug-jump-list" },
      sections.map(({ hid, abilities }, idx) => {
        const b = el(
          "button",
          {
            type: "button",
            class: `aug-jump-btn${idx === 0 ? " active" : ""}`,
            "data-hid": hid,
            title: `跳到${ctx.data.heroes[hid].name}`,
            onclick: () => {
              for (const x of jumpBtns) x.classList.toggle("active", x === b);
              secEls.get(hid)?.scrollIntoView({ behavior: "smooth", block: "start" });
            },
          },
          heroIcon(ctx.data, hid) ? el("img", { src: heroIcon(ctx.data, hid), alt: "" }) : null,
          el("span", { class: "aj-name", text: ctx.data.heroes[hid].name }),
          el("span", { class: "aj-cnt", text: String(abilities.length) }),
        );
        jumpBtns.push(b);
        return b;
      }),
    ),
  );

  // 滚动时自动同步左侧英雄快跳轨高亮
  let raf = 0;
  content.addEventListener("scroll", () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const top = content.scrollTop + 48;
      let cur = sections[0]?.hid;
      for (const { hid } of sections) {
        const s = secEls.get(hid);
        if (s && s.offsetTop <= top) cur = hid;
        else break;
      }
      for (const b of jumpBtns) b.classList.toggle("active", b.dataset.hid === cur);
    });
  });

  return [el("div", { class: "aug-layout" }, jumpRail, content)];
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
    el(
      "div",
      { class: "aug-main" },
      legend(ctx),
      ...groups.map((g) =>
        el(
          "section",
          { class: "aug-sec" },
          el("h3", {}, el("span", { class: "aug-grp-bar" }), g.title, el("span", { class: "grp-cnt", text: String(g.rows.length) })),
          el(
            "div",
            { class: "aug-cols" },
            g.rows.map(({ id, s, augs }) => {
              const owner = !ctx.hero && ctx.owner[id];
              return card(
                ctx,
                [
                  el(
                    "span",
                    { class: "ac-ic-wrap" },
                    itemImg(ctx.data, id, "ac-ic"),
                    owner && heroIcon(ctx.data, owner) ? el("img", { class: "ac-hero", src: heroIcon(ctx.data, owner), alt: "", title: `${ctx.data.heroes[owner].name}专属` }) : null,
                  ),
                  el("span", { class: "ac-n" }, markHit(s.name, ctx.term)),
                ],
                augs.map((a) => augRows(a, true, ctx.term)),
              );
            }),
          ),
        ),
      ),
      el("p", { class: "hint", text: "纪念品强化大多只有稀有、传说两档。有几条顺带改英雄技能，数值名前面写了技能名。" }),
    ),
  ];
}

// ---------------------------------------------------------------- 物品、邪异

function itemView(ctx, list) {
  return [
    el(
      "div",
      { class: "aug-main" },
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
    ),
  ];
}

function eldritchView(ctx, list) {
  return [
    el(
      "div",
      { class: "aug-main" },
      el(
        "p",
        { class: "aug-intro" },
        `${ctx.aug.eldritch.from}难度起出现。邪异强化是负面效果：装备镶着它的物品时削弱自己。` +
          "商店里的邪异有的叠在一条正常强化上，档位跟那条强化一样；有的单独出现，按普通档。" +
          "强化净化工具能把邪异去掉。",
      ),
      legend(ctx, false),
      list.length ? el("div", { class: "aug-cols" }, card(ctx, [el("span", { class: "ac-n", text: "邪异" })], list.map((a) => augRows(a)))) : null,
    ),
  ];
}

// ---------------------------------------------------------------- 奇遇、镶孔工具

function eventView(list) {
  const byNpc = new Map();
  for (const x of list) {
    const k = x.npc || "其它";
    if (!byNpc.has(k)) byNpc.set(k, new Map());
    const byName = byNpc.get(k);
    if (!byName.has(x.name)) byName.set(x.name, []);
    byName.get(x.name).push(x);
  }
  return [
    el(
      "div",
      { class: "aug-main" },
      el("p", { class: "aug-intro", text: "活动里的 NPC 给的强化，只有一档。" }),
      el(
        "div",
        { class: "aug-grid narrow" },
        [...byNpc].map(([npc, byName]) =>
          el(
            "div",
            { class: "acard" },
            el("div", { class: "ac-h plain" }, el("span", { class: "ac-t" }, el("span", { class: "ac-n", text: npc }))),
            [...byName.values()].map(eventRow),
          ),
        ),
      ),
    ),
  ];
}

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
    el("div", { class: "ev-b" }, el("div", { class: "ev-n", text: x.name }), body),
  );
}

function toolView(list) {
  return [
    el(
      "div",
      { class: "aug-main" },
      el("p", { class: "aug-intro", text: "对镶好的强化用的工具。标了限时特惠的会在限时特惠里刷出来。" }),
      el(
        "div",
        { class: "aug-grid" },
        list.map((x) =>
          el(
            "div",
            { class: "acard" },
            el(
              "div",
              { class: "ac-h plain" },
              el(
                "span",
                { class: "ac-t" },
                x.icon ? el("img", { class: "ac-ic wide", src: `img/${x.icon}`, alt: "" }) : null,
                el("span", { class: "ac-n", text: x.name }),
                x.offer ? el("span", { class: "tag offer", title: "限时特惠里会刷出来", text: "限时特惠" }) : null,
              ),
            ),
            x.desc ? el("p", { class: "ac-desc", text: x.desc }) : null,
          ),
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

function card(ctx, title, body) {
  return el(
    "div",
    { class: "acard" },
    el(
      "div",
      { class: "ac-h" },
      el("span", { class: "ac-t" }, title),
      ctx.aug.rarities.map((r, i) => el("span", { class: `th t${i}`, text: r.name })),
    ),
    body,
  );
}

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

function legend(ctx, cost = true) {
  return el(
    "div",
    { class: "aug-legend" },
    el("span", { class: "lg-head", text: "四档" }),
    ctx.aug.rarities.map((r, i) =>
      el(
        "span",
        { class: `lg t${i}` },
        el("span", { class: "lg-dot", "aria-hidden": "true" }),
        el("b", { text: r.name }),
        cost && r.cost ? el("span", { class: "lg-c", text: `+${r.cost}` }) : null,
      ),
    ),
    cost ? el("span", { class: "lg-note", text: "商店配件带强化时对应加价 · “—”表示该档无此项" }) : null,
    cost
      ? el(
          "span",
          { class: "lg-more" },
          "局内升级可达 ",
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
