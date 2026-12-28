/** 桌面端「成就」页：收藏殿堂双进度仪表盘 + 截图一键识别导入 + 鎏金通关英雄墙与纪念品图鉴。 */
import { el } from "./dom.js";
import { heroIcon } from "./pooldata.js";
import { itemImg } from "./itemcard.js";
import { watchClears, toggleClear, mergeClears, exportClears } from "./clears.js";
import { scanSouvenirScreenshot } from "./souv-scan.js";
import { matchesHero, matchesItem } from "./aliases.js";

const $ = (id) => document.getElementById(id);

let ctx = null;
let rec = { heroes: new Set(), souvenirs: new Set() };
let shown = false;
let term = "";
let todo = false;
let msg = null;
let scanState = null;
let modalEl = null;

export function initAchievements(c) {
  ctx = c;
  const file = $("achv-file");
  const shotFile = $("achv-shot-file");
  file?.addEventListener("change", () => importFile(file));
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

export function showAchievements(on, q = "") {
  shown = on;
  term = q;
  if (!on) {
    msg = null;
    closeModal();
  }
  if (on) render();
}

function triggerExport() {
  exportClears().then(
    (path) => say(`已导出到 ${path}`),
    (e) => say(`导出失败：${e}`, true),
  );
}

function triggerImport() {
  $("achv-file")?.click();
}

function triggerShot() {
  $("achv-shot-file")?.click();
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
  const t = term.trim();
  const keep = (kind, id, name) => (kind === "heroes" ? matchesHero(t, id, name) : matchesItem(t, id, name)) && !(todo && rec[kind].has(id));

  const heroDone = rec.heroes.size;
  const heroTotal = heroes.length;
  const heroPct = heroTotal ? Math.round((heroDone / heroTotal) * 100) : 0;
  const souvDone = rec.souvenirs.size;
  const souvTotal = souv.all.size;
  const souvPct = souvTotal ? Math.round((souvDone / souvTotal) * 100) : 0;

  // 顶部三卡收藏殿堂仪表盘
  const dashboard = el(
    "div",
    { class: "achv-dash" },
    el(
      "div",
      { class: "achv-card" },
      el(
        "div",
        { class: "ac-top" },
        el("span", { class: "ac-lbl", text: "木偶王通关进度" }),
        el("span", { class: "ac-num gold", text: `${heroDone} / ${heroTotal}` }),
      ),
      el("div", { class: `achv-bar${heroDone >= heroTotal && heroTotal > 0 ? " full" : ""}` }, el("i", { style: `width:${heroPct}%` })),
      el(
        "div",
        { class: "ac-sub" },
        heroDone >= heroTotal && heroTotal > 0
          ? "全英雄木偶王已通关！"
          : `完成度 ${heroPct}% · 已打勾英雄将在游戏选人界面自动标出金色 ✓`,
      ),
    ),
    el(
      "div",
      { class: "achv-card" },
      el(
        "div",
        { class: "ac-top" },
        el("span", { class: "ac-lbl", text: "纪念品全收集" }),
        el("span", { class: "ac-num ok", text: `${souvDone} / ${souvTotal}` }),
      ),
      el("div", { class: "achv-bar souv" }, el("i", { style: `width:${souvPct}%` })),
      el(
        "div",
        { class: "ac-sub" },
        souvDone >= souvTotal && souvTotal > 0
          ? "全纪念品已收集！"
          : `完成度 ${souvPct}% · 距离全收集还差 ${souvTotal - souvDone} 件`,
      ),
    ),
    el(
      "div",
      { class: "achv-card action" },
      el(
        "div",
        {},
        el("div", { class: "ac-act-title", text: "✦ 截图一键识别导入" }),
        el("div", { class: "ac-sub", text: "支持直接 Ctrl+V 粘贴游戏「收集所有纪念品」截图，本机离线核对合并。" }),
      ),
      el(
        "div",
        { class: "ac-act-btns" },
        el("button", { type: "button", class: "tb-btn primary", id: "achv-shot", text: "选择 / 粘贴截图", onclick: triggerShot }),
        el("button", { type: "button", class: "tb-btn", id: "achv-export", title: "存一份到“下载”文件夹", text: "导出", onclick: triggerExport }),
        el("button", { type: "button", class: "tb-btn", id: "achv-import", title: "从导出的 JSON 合并进现有记录（不删）", text: "导入", onclick: triggerImport }),
      ),
    ),
  );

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
      el(
        "div",
        { class: "group", "data-grp": title === "专属" ? "exclusive" : "general" },
        el("h3", {}, title, el("span", { class: "grp-cnt", text: String(ids.length) }), note ? el("span", { class: "note", text: note }) : null),
        el("div", { class: "dgrid" }, ids.map(souvCell)),
      ),
    );

  const todoBtn = el("button", {
    type: "button",
    class: "tb-btn todo-toggle",
    id: "achv-todo",
    "aria-pressed": String(todo),
    text: todo ? "✓ 只看还没打勾的" : "只看还没打勾的",
    onclick: () => {
      todo = !todo;
      render();
    },
  });

  const empty = (what) => el("p", { class: "empty", text: t ? `没有名字里带"${term.trim()}"的${what}` : todo ? `${what}都打过勾了` : "没有" });
  $("achv").replaceChildren(
    ...[
      dashboard,
      msg ? el("p", { class: `achv-msg${msg.bad ? " bad" : ""}`, text: msg.text }) : null,
      section(
        "木偶王通关",
        heroDone,
        heroTotal,
        "在木偶王或更高难度下打通过的英雄，点一下打勾、再点取消。打了勾的，进游戏选人界面时头像右上角也有 ✓。",
        heroRows.length ? heroRows : [empty("英雄")],
        todoBtn,
      ),
      section(
        "纪念品",
        souvDone,
        souvTotal,
        "收集过的点一下打勾、再点取消。游戏的「收集所有纪念品」成就要带着它打过第一个首领才算。",
        souvGroups.length ? souvGroups : [empty("纪念品")],
      ),
    ].filter(Boolean),
  );
}

function section(title, done, total, note, body, rightEl = null) {
  return el(
    "section",
    { class: "achv-sec" },
    el(
      "div",
      { class: "achv-sec-head" },
      el("h2", {}, el("span", { class: "achv-sec-bar" }), title, el("span", { class: "achv-prog", text: `${done} / ${total}` })),
      rightEl,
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
