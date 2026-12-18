/** 桌面端「成就」页：自己打勾记两样，记录在 clears.js（存在本机文件里）。
 *  - 木偶王通关：在木偶王（N5）或更高难度下打通过的英雄，按主属性分行。打了勾的，覆盖层在游戏选人界面的头像上也画 ✓
 *  - 纪念品：收集过的，分专属（右下角是哪个英雄）、通用，和纪念品页一样
 *  点一下打勾、再点取消；没打勾的压暗。每块标题旁边是进度（这页例外地显示数量）。
 *  上面一排：搜名字（两块一起筛）、只看还没打勾的、导出 / 导入。
 *  游戏把这些进度存在 V 社服务器上，本机文件和 GSI 都读不到，所以只能手动标。 */
import { el } from "./dom.js";
import { heroIcon } from "./pooldata.js";
import { itemImg } from "./itemcard.js";
import { watchClears, toggleClear, mergeClears, exportClears } from "./clears.js";

const $ = (id) => document.getElementById(id);

/** desk.js 给的：{ data, heroes: [[id, 英雄]]（排好的）, souv: { exclusive, general, owner }, attrs: [[属性, 名字]] } */
let ctx = null;
let rec = { heroes: new Set(), souvenirs: new Set() };
let shown = false; // 现在在不在这页
let term = "";
let todo = false; // 只看还没打勾的
let msg = null; // 导出到哪了、导入了没有、出错：{ text, bad }

export function initAchievements(c) {
  ctx = c;
  const file = $("achv-file");
  $("achv-todo").addEventListener("click", () => {
    todo = !todo;
    render();
  });
  $("achv-export").addEventListener("click", () =>
    exportClears().then(
      (path) => say(`已导出到 ${path}`),
      (e) => say(`导出失败：${e}`, true),
    ),
  );
  $("achv-import").addEventListener("click", () => file.click());
  file.addEventListener("change", () => importFile(file));
  watchClears((r) => {
    rec = r;
    if (shown) render();
  });
}

/** 切到这页 / 离开这页、搜索词变了时调 */
export function showAchievements(on, q = "") {
  shown = on;
  term = q;
  if (!on) msg = null;
  if (on) render();
}

function say(text, bad = false) {
  msg = { text, bad };
  render();
}

function toggle(kind, id) {
  toggleClear(kind, id).catch((e) => say(`没存上：${e}`, true));
}

/** 导出的文件（{ heroes, souvenirs }），或者最早那种只有英雄的数组；只认得这份数据里有的，合并进来 */
function importFile(input) {
  const f = input.files[0];
  input.value = "";
  if (!f) return;
  const known = { heroes: (id) => !!ctx.data.heroes[id], souvenirs: (id) => ctx.souv.all.has(id) };
  f.text()
    .then((text) => {
      const raw = JSON.parse(text);
      const doc = Array.isArray(raw) ? { heroes: raw } : raw || {};
      const pick = (k) => (Array.isArray(doc[k]) ? doc[k] : []).filter((id) => typeof id === "string" && known[k](id));
      const add = { heroes: pick("heroes"), souvenirs: pick("souvenirs") };
      if (!add.heroes.length && !add.souvenirs.length) {
        say("文件里没有认得的英雄或纪念品", true);
        return;
      }
      const fresh = add.heroes.some((id) => !rec.heroes.has(id)) || add.souvenirs.some((id) => !rec.souvenirs.has(id));
      return mergeClears(add).then(() => say(fresh ? "已导入，合并进现有记录" : "文件里的都已经打过勾了"));
    })
    .catch((e) => say(`导入失败：${e instanceof SyntaxError ? "不是导出的那种文件" : e}`, true));
}

function render() {
  if (!ctx) return;
  const { data, heroes, souv, attrs } = ctx;
  $("achv-todo").setAttribute("aria-pressed", String(todo));
  const t = term.trim().toLowerCase();
  const keep = (kind, id, name) => (!t || name.toLowerCase().includes(t)) && !(todo && rec[kind].has(id));

  const heroRows = attrs
    .map(([a, label]) => [label, heroes.filter(([id, h]) => (h.attr || "") === a && keep("heroes", id, h.name))])
    .filter(([, list]) => list.length)
    .map(([label, list]) =>
      el("div", { class: "ach-row" }, el("span", { class: `ach-attr attr-${list[0][1].attr}`, text: label }), el("div", { class: "ach-heroes" }, list.map(heroTile))),
    );

  const nameOf = (id) => data.items[id]?.name || id;
  const souvGroups = [
    ["专属", "右下角是哪个英雄的", souv.exclusive],
    ["通用", null, souv.general],
  ]
    .map(([title, note, ids]) => [title, note, ids.filter((id) => keep("souvenirs", id, nameOf(id)))])
    .filter(([, , ids]) => ids.length)
    .map(([title, note, ids]) =>
      el("div", { class: "group" }, el("h3", {}, title, note ? el("span", { class: "note", text: note }) : null), el("div", { class: "dgrid" }, ids.map(souvCell))),
    );

  const empty = (what) => el("p", { class: "empty", text: t ? `没有名字里带"${term.trim()}"的${what}` : todo ? `${what}都打过勾了` : "没有" });
  $("achv").replaceChildren(
    ...[
      msg ? el("p", { class: `achv-msg${msg.bad ? " bad" : ""}`, text: msg.text }) : null,
      section(
        "木偶王通关",
        rec.heroes.size,
        heroes.length,
        "在木偶王或更高难度下打通过的英雄，点一下打勾、再点取消。打了勾的，进游戏选人界面时头像右上角也有 ✓。",
        heroRows.length ? heroRows : [empty("英雄")],
      ),
      section(
        "纪念品",
        rec.souvenirs.size,
        souv.all.size,
        "收集过的点一下打勾、再点取消。游戏的「收集所有纪念品」成就要带着它打过第一个首领才算。",
        souvGroups.length ? souvGroups : [empty("纪念品")],
      ),
    ].filter(Boolean),
  );
}

function section(title, done, total, note, body) {
  return el(
    "section",
    { class: "achv-sec" },
    el("h2", {}, title, el("span", { class: "achv-prog", text: `${done} / ${total}` })),
    el("p", { class: "achv-note", text: note }),
    body,
  );
}

function heroTile([id, h]) {
  const done = rec.heroes.has(id);
  return el(
    "button",
    {
      type: "button",
      class: `ach-hero${done ? " done" : ""}`,
      "aria-pressed": String(done),
      title: `${h.name}：点一下${done ? "取消" : "打勾"}`,
      onclick: () => toggle("heroes", id),
    },
    heroIcon(ctx.data, id) ? el("img", { class: "ach-portrait", src: heroIcon(ctx.data, id), alt: "" }) : null,
    el("span", { class: "ach-name", text: h.name }),
    el("img", { class: "ach-mark", src: "img/cleared.svg", alt: "" }),
  );
}

function souvCell(id) {
  const done = rec.souvenirs.has(id);
  const it = ctx.data.items[id] || { name: id };
  const owner = ctx.souv.owner[id];
  return el(
    "button",
    {
      type: "button",
      class: `dcell ach${done ? " done" : ""}`,
      "aria-pressed": String(done),
      title: `${it.name}：点一下${done ? "取消" : "打勾"}`,
      onclick: () => toggle("souvenirs", id),
    },
    el("span", { class: "dc-ic" }, itemImg(ctx.data, id, "ic-cell"), owner && heroIcon(ctx.data, owner) ? el("img", { class: "dc-hero", src: heroIcon(ctx.data, owner), alt: "" }) : null),
    el("span", { class: "dc-n", text: it.name }),
    el("img", { class: "ach-mark", src: "img/cleared.svg", alt: "" }),
  );
}
