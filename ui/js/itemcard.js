/** 物品的配方卡片：顶部典藏头图（桌面/覆盖层自适应）、合成路线蓝图（只画一层）、
 *  "能合成"和详情（强化槽、属性、主动 / 被动分色区块）。
 *  覆盖层（挂在格子旁边）和桌面端装备页共用，样式在 css/itemcard.css。 */
import { el } from "./dom.js";
import { buildTree, contains, itemIcon } from "./pooldata.js";

/** 物品图标；没有图标时占一个同样大小的空位 */
export function itemImg(data, id, cls) {
  const src = data && itemIcon(data, id);
  if (id.startsWith("item_dark_carnival_relic_")) cls += " sq"; // 纪念品图是方的
  return src ? el("img", { class: cls, src, alt: "" }) : el("span", { class: `${cls} noimg` });
}

/** 一张配方卡片（.detail）。
 *  drill：{ root, path }，往下点到哪了，换了 id 就回到第一层（会改这个对象）；rerender：路径变了以后重画。
 *  targets：格子里能算"能合成"的那些（按格子顺序）；combo：池子里没有、凑齐自动合成的；
 *  offer：限时特惠也可能刷出的；only：只能从限时特惠拿到的（不画配方）。
 *  onUse(id)：点"能合成"里的一件；buttons(cur)：卡片角上的按钮（cur 是正在看的那层），放在最前面；
 *  after(cur)：详情下面再接的东西（桌面端的"哪些英雄"）；onlyNote：只能从特惠拿到的那件配方位置写的一行 */
export function recipeCard(
  id,
  {
    data,
    drill,
    rerender,
    targets = [],
    combo = [],
    offer = new Set(),
    only = new Set(),
    onUse = null,
    buttons = null,
    after = null,
    onlyNote = "只能从限时特惠刷到：整件买、打折，刷不刷得到看运气，所以不画配方、不能加入清单",
  },
) {
  const item = (x) => data.items[x] || { name: x };
  const name = (x) => item(x).name;
  const icon = (x, cls) => itemImg(data, x, cls);

  if (drill.root !== id) {
    drill.root = id;
    drill.path = [];
  }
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
    rerender();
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
  const isSouv = cur.id.startsWith("item_dark_carnival_relic_");
  const offerState = only.has(cur.id) ? "only" : offer.has(cur.id) ? "also" : null;

  // 顶部典藏头卡（物品图、名称、古董/纪念品/特惠徽标、金币与强化槽）
  const offerBadge = offerState
    ? el("span", {
        class: "offer-tag",
        title: offerState === "only" ? "只能从限时特惠刷到：整件买、打折" : "限时特惠也可能刷出这件（打折），平时也能买、能合成",
        text: "限时特惠",
      })
    : null;
  const showcase = el(
    "div",
    { class: `ic-showcase${it.antique ? " antique" : ""}${isSouv ? " souv" : ""}` },
    el(
      "div",
      { class: "ic-sh-top" },
      el("span", { class: "ic-sh-art" }, icon(cur.id, "ic-root")),
      el(
        "div",
        { class: "ic-sh-meta" },
        el(
          "div",
          { class: "ic-sh-title" },
          el("span", { class: "ic-sh-name", text: it.name }),
          it.antique ? el("span", { class: "ic-badge-ant", text: "古董" }) : null,
          isSouv ? el("span", { class: "ic-badge-souv", text: "纪念品" }) : null,
        ),
        it.cost || offerBadge
          ? el(
              "div",
              { class: "ic-sh-sub" },
              it.cost ? el("span", { class: "ic-sh-cost" }, el("span", { class: "coin-dot", "aria-hidden": "true" }), `${it.cost} 金`) : null,
              offerBadge,
            )
          : null,
      ),
    ),
    it.slots
      ? el(
          "div",
          { class: "ic-sh-slots", title: `强化槽 ${it.slots} 个：配方拆到底有几件基础物品就有几个，基础物品 1 个` },
          el("span", { class: "slots-l", text: "强化槽位" }),
          el(
            "span",
            { class: "slots-in" },
            el("span", { class: "pips" }, Array.from({ length: it.slots }, () => el("i"))),
            el("span", { class: "slots-n", text: String(it.slots) }),
          ),
        )
      : null,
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
        "data-tip-id": pid,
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

  // 只能从特惠拿到的整件买，配方不画（配件也凑不齐）
  let kids = [];
  let hasDrillable = false;
  if (cur.routes && !only.has(cur.id)) {
    const routes = cur.routes; // 不看身上有什么，按游戏文件里的顺序
    const common = commonIds(routes.map((r) => r.ids));
    const sharedNodes = splitOff(routes[0].children, common)[0];
    kids = parts(sharedNodes);
    hasDrillable = routes.some((r) => r.children.some((c) => !!item(c.id).recipe));
    if (routes.length > 1) {
      const rest = routes.map((r) => splitOff(r.children, common)[1]);
      kids.push(
        el(
          "div",
          { class: "choice", title: "这几种配法任选一种" },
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

  const treeRootPill = el(
    "div",
    { class: "troot-pill", title: it.cost ? `${it.name} · ${it.cost} 金` : it.name },
    icon(cur.id, "ic-sm"),
    el("span", { class: "trp-n", text: it.name }),
    it.cost ? el("span", { class: "trp-c", text: String(it.cost) }) : null,
  );

  const treeBox = kids.length
    ? el(
        "div",
        { class: "tree-box" },
        el(
          "div",
          { class: "tree-bar" },
          el("span", { text: "合成路线" }),
          hasDrillable ? el("span", { class: "tree-hint", text: "点金框配件可下钻 ↳" }) : null,
        ),
        el(
          "div",
          { class: "tree" },
          el("div", { class: "troot" }, treeRootPill, el("div", { class: "kids" }, kids.map((k) => el("div", { class: "tnode" }, k)))),
        ),
      )
    : null;

  const all = targets.filter((tg) => tg !== cur.id && contains(tg, cur.id, data.items));
  const direct = (tg) => data.items[tg]?.recipe?.some((route) => route.includes(cur.id));
  const uses = [...all.filter(direct), ...all.filter((tg) => !direct(tg))];
  const btnNodes = buttons ? buttons(cur).filter(Boolean) : [];

  return el(
    "div",
    { class: "detail" },
    btnNodes.length ? el("div", { class: "detail-bar" }, btnNodes) : null,
    crumbs,
    showcase,
    treeBox,
    combo.includes(cur.id) ? el("p", { class: "combo-note", text: "不在本英雄池子里：配件都买得到、不要卷轴，凑齐自动合成" }) : null,
    only.has(cur.id) ? el("p", { class: "combo-note offer-only", text: onlyNote }) : null,
    uses.length
      ? el(
          "div",
          { class: "uses" },
          el("span", { class: "uses-label", text: "能合成" }),
          el(
            "div",
            { class: "uses-list" },
            uses.map((u) =>
              el(
                "button",
                { type: "button", class: "use", "data-tip-id": u, title: `看${name(u)}的配方`, onclick: onUse ? () => onUse(u) : null },
                icon(u, "ic-sm"),
                el("span", { text: name(u) }),
              ),
            ),
          ),
        )
      : null,
    facts(data, cur.id, null, { hideHeader: true }),
    after ? after(cur) : null,
  );
}

/** 详情：强化槽（ItemTip 独立使用时保留）、属性标签格、主动 / 被动分块说明。
 *  offer："also" / "only" 时在强化槽旁挂"限时特惠"标签；hideHeader: true 时（已在 showcase 画过强化槽）只画属性与说明 */
export function facts(data, id, offer = null, { hideHeader = false } = {}) {
  const it = data.items[id] || { name: id };
  const stats = it.stats || [];
  const rawLines = (it.desc || "").split("\n").filter((l) => l.trim());
  const showHead = !hideHeader && (it.slots || offer);
  if (!showHead && !stats.length && !rawLines.length) return null;

  // 把主动/被动/开关/使用/切换拆成独立信息块，普通说明归组
  const sections = [];
  for (const line of rawLines) {
    const m = line.match(/^(主动|被动|开关|使用|切换)：(.*)$/);
    if (m) {
      sections.push({ kind: m[1], head: line, lines: [] });
    } else if (sections.length) {
      sections.at(-1).lines.push(line);
    } else {
      sections.push({ kind: "plain", head: null, lines: [line] });
    }
  }

  const tag =
    !hideHeader && offer
      ? el("span", {
          class: "offer-tag",
          title: offer === "only" ? "只能从限时特惠刷到：整件买、打折" : "限时特惠也可能刷出这件（打折），平时也能买、能合成",
          text: "限时特惠",
        })
      : null;

  const statNode = (s) => {
    const m = s.match(/^([+-]?\d[\d.,]*%?)\s+(.+)$/);
    return m
      ? el("li", {}, el("b", { text: m[1] }), " ", el("span", { text: m[2] }))
      : el("li", { text: s });
  };

  return el(
    "div",
    { class: `facts${hideHeader ? " compact-top" : ""}` },
    showHead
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
    stats.length ? el("ul", { class: "stats" }, stats.map(statNode)) : null,
    sections.length
      ? el(
          "div",
          { class: "desc" },
          sections.map((sec) =>
            sec.head
              ? el(
                  "div",
                  { class: `desc-blk kind-${sec.kind === "主动" || sec.kind === "使用" ? "act" : "pas"}` },
                  el("div", { class: "dh", text: sec.head }),
                  sec.lines.map((l) => el("div", { class: "dl", text: l })),
                )
              : el("div", { class: "desc-plain" }, sec.lines.map((l) => el("div", { class: "dl", text: l }))),
          ),
        )
      : null,
  );
}

/** "或"框：一行放得下就一行，放不下就一种配法一行，不要前两种一行、第三种掉到下一行。卡片放进页面以后调 */
export function fitChoices(root) {
  for (const c of root.querySelectorAll(".choice")) {
    c.classList.remove("stack");
    c.classList.toggle("stack", new Set([...c.children].map((x) => x.offsetTop)).size > 1);
  }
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
