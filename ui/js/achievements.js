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
import { scanSouvenirScreenshot } from "./souv-scan.js";
import { matchesHero, matchesItem } from "./aliases.js";

const $ = (id) => document.getElementById(id);

/** desk.js 给的：{ data, heroes: [[id, 英雄]]（排好的）, souv: { exclusive, general, owner }, attrs: [[属性, 名字]] } */
let ctx = null;
let rec = { heroes: new Set(), souvenirs: new Set() };
let shown = false; // 现在在不在这页
let term = "";
let todo = false; // 只看还没打勾的
let msg = null; // 导出到哪了、导入了没有、出错：{ text, bad }
let scanState = null; // 截图识别确认弹窗：{ result, picked: Set<id>, busy }
let modalEl = null;

export function initAchievements(c) {
  ctx = c;
  const file = $("achv-file");
  const shotFile = $("achv-shot-file");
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
  $("achv-shot")?.addEventListener("click", () => shotFile.click());
  file.addEventListener("change", () => importFile(file));
  shotFile?.addEventListener("change", () => importShotFile(shotFile));
  // 在成就页按 Ctrl+V 直接粘贴截图导入（配合 Win+Shift+S）
  document.addEventListener("paste", (e) => {
    if (!shown) return;
    const item = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith("image/"));
    if (!item) return;
    const blob = item.getAsFile();
    if (blob) {
      e.preventDefault();
      handleShotBlob(blob);
    }
  });
  watchClears((r) => {
    rec = r;
    if (shown) render();
  });
}

/** 切到这页 / 离开这页、搜索词变了时调 */
export function showAchievements(on, q = "") {
  shown = on;
  term = q;
  if (!on) {
    msg = null;
    closeModal();
  }
  if (on) render();
}

function importShotFile(input) {
  const f = input.files[0];
  input.value = "";
  if (!f) return;
  handleShotBlob(f);
}

async function handleShotBlob(file) {
  if (!ctx || scanState?.busy) return;
  scanState = { busy: true };
  say("正在识别截图…");
  try {
    const result = await scanSouvenirScreenshot(file, ctx.souv.all, (tip) => say(tip));
    msg = null;
    openScanModal(result);
  } catch (e) {
    scanState = null;
    say(`截图识别失败：${e.message || e}`, true);
  }
  render();
}

function closeModal() {
  scanState = null;
  if (modalEl) {
    modalEl.remove();
    modalEl = null;
  }
}

function openScanModal(result) {
  const picked = new Set();
  // 默认只勾选「高置信度、无重图歧义、且本机还没打勾」的项；重图和低置信度让用户手动勾选确认
  for (const it of result.items) {
    if (it.kind === "single" && !it.lowConf && !rec.souvenirs.has(it.id)) {
      picked.add(it.id);
    }
  }
  scanState = { busy: false, result, picked };
  renderScanModal();
}

function renderScanModal() {
  if (!scanState || scanState.busy) return;
  const { result, picked } = scanState;
  const nameOf = (id) => ctx.data.items[id]?.name || id;

  const ambItems = result.items.filter((it) => it.kind === "ambiguous");
  const newSingles = result.items.filter((it) => it.kind === "single" && !rec.souvenirs.has(it.id));
  const existSingles = result.items.filter((it) => it.kind === "single" && rec.souvenirs.has(it.id));

  // 低置信度的放前面提醒用户核对
  newSingles.sort((a, b) => Number(b.lowConf) - Number(a.lowConf) || a.score - b.score);

  const togglePick = (id, checked) => {
    if (checked) picked.add(id);
    else picked.delete(id);
    const btn = modalEl?.querySelector("[data-confirm]");
    if (btn) {
      btn.textContent = picked.size ? `确认合并 ${picked.size} 件` : "没有可合并的新项";
      btn.disabled = picked.size === 0;
    }
  };

  const singleRow = (it) => {
    const cb = el("input", {
      type: "checkbox",
      checked: picked.has(it.id) ? "" : null,
      onchange: (e) => togglePick(it.id, e.target.checked),
    });
    const pct = `${Math.round(it.score * 100)}%`;
    return el(
      "label",
      { class: `shot-row${it.lowConf ? " warn" : ""}` },
      cb,
      el("img", { class: "shot-thumb", src: it.thumb, alt: "截图" }),
      el("span", { class: "shot-arrow", text: "→" }),
      itemImg(ctx.data, it.id, "shot-ref"),
      el(
        "span",
        { class: "shot-info" },
        el("span", { class: "shot-name", text: nameOf(it.id) }),
        el("span", { class: "shot-meta", text: `相似度 ${pct}${it.lowConf ? " · 置信度偏低，请核对" : ""}` }),
      ),
    );
  };

  const ambBlock = (it) => {
    const pct = `${Math.round(it.score * 100)}%`;
    return el(
      "div",
      { class: "shot-amb" },
      el(
        "div",
        { class: "shot-amb-head" },
        el("img", { class: "shot-thumb", src: it.thumb, alt: "截图" }),
        el("span", { class: "shot-meta", text: `游戏内以下 ${it.ids.length} 件纪念品共用同一张图标（相似度 ${pct}），请勾选实际已收集的：` }),
      ),
      el(
        "div",
        { class: "shot-amb-opts" },
        it.ids.map((id) => {
          const already = rec.souvenirs.has(id);
          const cb = el("input", {
            type: "checkbox",
            disabled: already ? "" : null,
            checked: already || picked.has(id) ? "" : null,
            onchange: (e) => togglePick(id, e.target.checked),
          });
          return el(
            "label",
            { class: `shot-opt${already ? " already" : ""}` },
            cb,
            itemImg(ctx.data, id, "shot-ref"),
            el("span", { class: "shot-name", text: already ? `${nameOf(id)}（已有）` : nameOf(id) }),
          );
        }),
      ),
    );
  };

  const body = [];
  if (ambItems.length) {
    body.push(el("h4", { class: "shot-sec warn", text: `重图待选（${ambItems.length} 组）` }), ...ambItems.map(ambBlock));
  }
  if (newSingles.length) {
    body.push(
      el(
        "div",
        { class: "shot-sec-bar" },
        el("h4", { class: "shot-sec", text: `新增识别（${newSingles.length} 件）` }),
        el("button", {
          type: "button",
          class: "shot-link",
          text: "全选新增",
          onclick: () => {
            for (const it of newSingles) picked.add(it.id);
            renderScanModal();
          },
        }),
        el("button", {
          type: "button",
          class: "shot-link",
          text: "全不选",
          onclick: () => {
            for (const it of newSingles) picked.delete(it.id);
            renderScanModal();
          },
        }),
      ),
      el("div", { class: "shot-grid" }, newSingles.map(singleRow)),
    );
  }
  if (!ambItems.length && !newSingles.length) {
    body.push(el("p", { class: "shot-empty", text: result.collectedCount ? "截图里识别到的已收集纪念品，本机都已经打过勾了。" : "截图里没有识别到彩色（已收集）的纪念品。" }));
  }
  if (existSingles.length) {
    body.push(el("p", { class: "shot-exist", text: `另有 ${existSingles.length} 件已在本机打勾，合并时不会重复变动。` }));
  }

  const confirmBtn = el("button", {
    type: "button",
    class: "tb-btn shot-confirm",
    "data-confirm": "1",
    disabled: picked.size === 0 ? "" : null,
    text: picked.size ? `确认合并 ${picked.size} 件` : "没有可合并的新项",
    onclick: () => {
      const add = [...picked];
      if (!add.length) return;
      closeModal();
      mergeClears({ souvenirs: add }).then(
        () => say(`已从截图合并 ${add.length} 件纪念品`),
        (e) => say(`合并失败：${e}`, true),
      );
    },
  });

  const panel = el(
    "div",
    { class: "shot-modal", role: "dialog", "aria-modal": "true", "aria-label": "确认纪念品截图识别结果", onclick: (e) => e.stopPropagation() },
    el(
      "div",
      { class: "shot-head" },
      el(
        "div",
        {},
        el("h3", { text: "确认截图识别结果" }),
        el("p", {
          class: "shot-sub",
          text: `识别到网格 ${result.gridInfo.cols}×${result.gridInfo.rows}（共 ${result.totalCells} 格）：已收集 ${result.collectedCount} 件 / 未收集 ${result.uncollectedCount} 件。请核对后合并，仅在本机处理。`,
        }),
      ),
      el("button", { type: "button", class: "shot-x", text: "×", "aria-label": "关闭", onclick: closeModal }),
    ),
    el("div", { class: "shot-body" }, body),
    el(
      "div",
      { class: "shot-foot" },
      el("button", { type: "button", class: "tb-btn", text: "取消", onclick: closeModal }),
      confirmBtn,
    ),
  );

  const mask = el("div", { class: "shot-mask", onclick: closeModal }, panel);
  if (modalEl) modalEl.remove();
  modalEl = mask;
  document.body.append(mask);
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
  const t = term.trim();
  const keep = (kind, id, name) => (kind === "heroes" ? matchesHero(t, id, name) : matchesItem(t, id, name)) && !(todo && rec[kind].has(id));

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
      el("div", { class: "group", "data-grp": title === "专属" ? "exclusive" : "general" }, el("h3", {}, title, el("span", { class: "grp-cnt", text: String(ids.length) }), note ? el("span", { class: "note", text: note }) : null), el("div", { class: "dgrid" }, ids.map(souvCell))),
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
  const pct = total ? Math.round((done / total) * 100) : 0;
  return el(
    "section",
    { class: "achv-sec" },
    el(
      "h2",
      {},
      title,
      el("span", { class: "achv-prog", text: `${done} / ${total}` }),
      el("span", { class: `achv-bar${done >= total && total > 0 ? " full" : ""}`, "aria-hidden": "true" }, el("i", { style: `width:${pct}%` })),
    ),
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
      class: `ach-hero attr-${h.attr || ""}${done ? " done" : ""}`,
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
