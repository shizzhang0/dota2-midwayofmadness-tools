/** 覆盖层测试台。左边是假的游戏画面，覆盖层（/ui/overlay.html?lab）用 iframe 按选的分辨率铺在上面、和游戏里一样大，
 *  再整体缩小到放得下；右边模拟 GSI：Dota 在不在前台、是不是迷乱奇境、选的英雄、物品栏 / 背包 / 储藏处里有什么。
 *
 *  数据用 postMessage 发进 iframe，由 ui/js/fake.js 的测试台模式转成覆盖层平时收到的 `gsi`、`dota-front` 事件；
 *  覆盖层报给 Rust 的"吃鼠标的区域"（set_hit_rects）发回来，画成虚线框。
 *  由 tools/overlay_lab.py 起的本地服务打开：根目录是仓库，所以路径都从 /ui/ 开头。 */
import { itemIcon } from "/ui/js/pooldata.js";

const STORE_KEY = "overlay-lab.v1";
const OVERLAY_KEY = "overlay.v1"; // 覆盖层自己记位置的地方（同源，测试台能清掉）
const STALE_MS = 15000; // 和 ui/js/source.js 一致：多久没包算断开
const EVENT_MAP = "C:\\Program Files (x86)\\Steam\\steamapps\\common\\dota 2 beta\\game\\dota_addons\\dark_carnival";

const SLOT_GROUPS = [
  ["物品栏", ["slot0", "slot1", "slot2", "slot3", "slot4", "slot5"]],
  ["背包", ["slot6", "slot7", "slot8"]],
  ["储藏处", ["stash0", "stash1", "stash2", "stash3", "stash4", "stash5"]],
];
const ALL_SLOTS = SLOT_GROUPS.flatMap(([, s]) => s);

/** 覆盖层窗口铺满主显示器，大小是物理分辨率除以 Windows 缩放 */
const RESOLUTIONS = [
  { id: "1080", label: "1920×1080", w: 1920, h: 1080 },
  { id: "1600", label: "2560×1600，缩放 100%", w: 2560, h: 1600 },
  { id: "1440-150", label: "2560×1440，缩放 150%", w: 1707, h: 960 },
  { id: "1440", label: "2560×1440，缩放 100%", w: 2560, h: 1440 },
  { id: "2160-150", label: "3840×2160，缩放 150%", w: 2560, h: 1440 },
  { id: "768", label: "1366×768", w: 1366, h: 768 },
];
const BACKGROUNDS = [
  { id: "dark", label: "暗（夜晚、阴影里）" },
  { id: "bright", label: "亮（白天的草地）" },
  { id: "grey", label: "灰" },
  { id: "image", label: "自己的游戏截图…" },
];

const $ = (id) => document.getElementById(id);
const ov = $("ov");

const saved = load();
const state = {
  front: saved.front ?? true,
  event: saved.event ?? true,
  feed: saved.feed ?? true,
  picking: saved.picking === true, // 选人界面：game_state 是 HERO_SELECTION，hero 段只有 id: 0
  hero: typeof saved.hero === "string" ? saved.hero : "",
  items: saved.items && typeof saved.items === "object" ? saved.items : {}, // 格子 → 物品
  res: RESOLUTIONS.some((r) => r.id === saved.res) ? saved.res : "1080",
  bg: ["dark", "bright", "grey"].includes(saved.bg) ? saved.bg : "dark", // 截图不存，下次回到暗色
  actual: saved.actual === true, // 1:1 显示，画面滚动
  hud: saved.hud ?? true,
  hits: saved.hits ?? true,
};

let data = null;
let lastSent = 0; // 最后一次发 GSI 包的时间，算"断开多久"用
let rects = { list: [], dpr: 1 };
const listening = new Set(); // 覆盖层已经在听的事件，听了才发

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

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null) continue;
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c);
  return e;
}

const item = (id) => data?.items[id] || { name: id };
const iconSrc = (id) => {
  const p = data && itemIcon(data, id);
  return p ? `/ui/${p}` : null;
};

// ---------------------------------------------------------------- 发给覆盖层

/** 和游戏推来的包一个样子，只有 GSI 配置里开着的几段（provider、map、hero、items） */
function packet() {
  const items = {};
  for (const s of ALL_SLOTS) items[s] = state.items[s] ? { name: state.items[s] } : { name: "empty" };
  return {
    provider: { name: "Dota 2", appid: 570, timestamp: Math.floor(Date.now() / 1000) },
    map: state.event
      ? { name: "camp", matchid: "0", game_state: state.picking ? "DOTA_GAMERULES_STATE_HERO_SELECTION" : "DOTA_GAMERULES_STATE_GAME_IN_PROGRESS", customgamename: EVENT_MAP }
      : { name: "start", matchid: "0", game_state: "DOTA_GAMERULES_STATE_GAME_IN_PROGRESS" },
    hero: state.hero && !state.picking ? { name: state.hero } : { id: 0 }, // 没选定英雄时 GSI 的 hero 段只有 id: 0
    items,
  };
}

function send(event) {
  if (!listening.has(event)) return;
  if (event === "gsi") {
    if (!state.feed) return;
    lastSent = Date.now();
    ov.contentWindow.postMessage({ type: "gsi", payload: packet() }, location.origin);
  } else if (event === "dota-front") {
    ov.contentWindow.postMessage({ type: "dota-front", payload: state.front }, location.origin);
  }
}

window.addEventListener("message", (e) => {
  if (e.origin !== location.origin || e.source !== ov.contentWindow) return;
  const m = e.data;
  if (m?.type === "listen") {
    listening.add(m.event);
    send(m.event);
  } else if (m?.type === "hit-rects") {
    rects = { list: m.rects, dpr: m.dpr || 1 };
    drawHits();
  }
});

/** 重新载入覆盖层：它会重新报一遍在听哪些事件 */
function reloadOverlay() {
  listening.clear();
  rects = { list: [], dpr: 1 };
  drawHits();
  ov.contentWindow.location.reload();
}

/** 改了任何东西：存下来、马上发一包（不等心跳）、刷新右边 */
function changed() {
  save();
  send("dota-front");
  send("gsi");
  renderSide();
}

// 心跳：游戏里状态不变时也一直有包来
setInterval(() => {
  send("gsi");
  renderStatus();
}, 1000);

// ---------------------------------------------------------------- 左边：画面

function fit() {
  const r = RESOLUTIONS.find((x) => x.id === state.res);
  const screen = $("screen");
  screen.style.width = `${r.w}px`;
  screen.style.height = `${r.h}px`;
  const stage = $("stage");
  stage.classList.toggle("actual", state.actual);
  const pad = 16;
  // 实际大小：不缩放，贴左上角，靠滚动看；否则整体缩小到放得下、居中
  const s = state.actual ? 1 : Math.min((stage.clientWidth - pad * 2) / r.w, (stage.clientHeight - pad * 2) / r.h);
  const x = state.actual ? 0 : (stage.clientWidth - r.w * s) / 2;
  const y = state.actual ? 0 : (stage.clientHeight - r.h * s) / 2;
  screen.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
  const size = `${r.w}×${r.h}`;
  $("scale").textContent = `覆盖层窗口 ${size}${r.label === size ? "" : `（${r.label}）`}，` + (state.actual ? "按实际大小显示" : `这里缩小到 ${Math.round(s * 100)}% 显示`);
}

/** 实际大小时把画面滚到覆盖层（小图标和面板）那儿，不然一打开看到的是左上角的空地 */
function scrollToOverlay() {
  if (!state.actual || !rects.list.length) return;
  const d = rects.dpr;
  const xs = rects.list.flatMap(([x, , w]) => [x / d, (x + w) / d]);
  const ys = rects.list.flatMap(([, y, , h]) => [y / d, (y + h) / d]);
  const stage = $("stage");
  stage.scrollTo({ left: Math.max(0, Math.min(...xs) - 24), top: Math.max(0, Math.min(...ys) - 24) });
}

function drawHits() {
  $("hits").hidden = !state.hits;
  $("hits").replaceChildren(
    ...rects.list.map(([x, y, w, h]) => {
      const d = rects.dpr;
      return el("div", { class: "hit", style: `left:${x / d}px;top:${y / d}px;width:${w / d}px;height:${h / d}px` });
    }),
  );
}

function applyView() {
  const bg = $("bg");
  if (state.bg !== "image") {
    bg.className = `bg ${state.bg}`;
    bg.style.backgroundImage = "";
  }
  $("hud").hidden = !state.hud;
  drawHits();
  fit();
}

// ---------------------------------------------------------------- 右边：控制

function renderStatus() {
  let text;
  let cls = "off";
  if (!state.front) text = "覆盖层藏着：Dota 不在前台";
  else if (!state.event) text = "覆盖层藏着：不是迷乱奇境";
  else if (!state.feed) {
    const gone = Date.now() - lastSent;
    text = gone < STALE_MS ? `停止推数据 ${Math.round(gone / 1000)} 秒，到 15 秒覆盖层会藏起来` : "覆盖层藏着：收不到数据（断开了）";
    if (gone < STALE_MS) cls = "warn";
  } else {
    text = state.picking
      ? "覆盖层显示中：选人界面"
      : state.hero
        ? `覆盖层显示中：${data?.heroes[state.hero]?.name || state.hero}`
        : "覆盖层显示中（还没选英雄）";
    cls = "on";
  }
  $("status").textContent = text;
  $("status").className = `status ${cls}`;
  $("packet").textContent = JSON.stringify(packet(), null, 2);
}

function renderSlots() {
  $("slots").replaceChildren(
    ...SLOT_GROUPS.map(([label, slots]) =>
      el(
        "div",
        { class: "slot-group" },
        el("span", { class: "slot-label", text: label }),
        el(
          "div",
          { class: "slot-row" },
          slots.map((s) => {
            const id = state.items[s];
            const src = id && iconSrc(id);
            return el(
              "div",
              { class: `slot${id ? " filled" : ""}` },
              el(
                "button",
                {
                  type: "button",
                  class: "slot-btn",
                  title: id ? `${item(id).name}（${s}）` : `空（${s}），点一下放物品`,
                  onclick: () => openPicker(s),
                  oncontextmenu: (e) => {
                    e.preventDefault();
                    clearSlot(s);
                  },
                },
                id ? (src ? el("img", { src, alt: "" }) : el("span", { class: "noimg", text: item(id).name })) : el("span", { class: "plus", text: "+" }),
              ),
              id ? el("button", { type: "button", class: "slot-x", title: "拿掉", text: "×", onclick: () => clearSlot(s) }) : null,
            );
          }),
        ),
      ),
    ),
  );
}

function clearSlot(s) {
  delete state.items[s];
  changed();
}

function renderSide() {
  $("front").checked = state.front;
  $("event").checked = state.event;
  $("feed").checked = state.feed;
  $("picking").checked = state.picking;
  $("hero").value = state.hero;
  $("res").value = state.res;
  $("actual").checked = state.actual;
  $("showhud").checked = state.hud;
  $("showhits").checked = state.hits;
  renderSlots();
  renderStatus();
}

// ---------------------------------------------------------------- 选物品

let pickSlot = null;

/** 本英雄的古董、装备、中间件，以及往下拆出来的所有配件 */
function heroRelated() {
  const h = data.heroes[state.hero];
  const out = new Set();
  if (!h) return out;
  const walk = (id, depth = 0) => {
    if (out.has(id) || depth > 10) return;
    out.add(id);
    for (const route of data.items[id]?.recipe || []) for (const c of route) walk(c, depth + 1);
  };
  for (const id of [...h.antiques, ...h.items, ...h.intermediates]) walk(id);
  return out;
}

/** 能放进格子的：有价格的物品（纪念品不进物品栏） */
function buyable() {
  return Object.keys(data.items).filter((id) => data.items[id].cost && !id.startsWith("item_dark_carnival_relic_"));
}

function openPicker(slot) {
  pickSlot = slot;
  $("q").value = "";
  renderPicker();
  $("picker").showModal();
  $("q").focus();
}

function renderPicker() {
  const q = $("q").value.trim().toLowerCase();
  const related = heroRelated();
  const match = (id) => !q || item(id).name.toLowerCase().includes(q) || id.includes(q);
  const byCost = (a, b) => (item(a).cost || 0) - (item(b).cost || 0);
  const all = buyable().filter(match).sort(byCost);
  const groups = [
    [state.hero ? "本英雄用得上的（古董、装备、中间件和它们的配件）" : "先选英雄，这里会列出它用得上的", all.filter((id) => related.has(id))],
    ["其他物品", all.filter((id) => !related.has(id))],
  ];
  $("pick-list").replaceChildren(
    ...groups
      .filter(([, ids]) => ids.length)
      .map(([title, ids]) =>
        el(
          "section",
          {},
          el("h3", { text: `${title}　${ids.length}` }),
          el(
            "div",
            { class: "pick-grid" },
            ids.map((id) => {
              const src = iconSrc(id);
              return el(
                "button",
                {
                  type: "button",
                  class: "pick",
                  title: id,
                  onclick: () => {
                    state.items[pickSlot] = id;
                    $("picker").close();
                    changed();
                  },
                },
                src ? el("img", { src, alt: "" }) : el("span", { class: "noimg" }),
                el("span", { class: "pick-name", text: item(id).name }),
                el("span", { class: "pick-cost", text: String(item(id).cost) }),
              );
            }),
          ),
        ),
      ),
  );
}

$("q").addEventListener("input", renderPicker);

// ---------------------------------------------------------------- 接线

for (const [id, key] of [
  ["front", "front"],
  ["event", "event"],
  ["feed", "feed"],
  ["picking", "picking"],
]) {
  $(id).addEventListener("change", () => {
    state[key] = $(id).checked;
    changed();
  });
}

/** 成就记录在 localStorage 里（ui/js/fake.js），覆盖层收 storage 事件跟着变。只动英雄那项，纪念品不管 */
function setClears(ids) {
  let c = null;
  try {
    c = JSON.parse(localStorage.getItem("clears.v1"));
  } catch {
    // 当空的
  }
  if (!c || Array.isArray(c)) c = { heroes: [], souvenirs: [] };
  localStorage.setItem("clears.v1", JSON.stringify({ ...c, heroes: [...ids].sort() }));
}
$("clearsall").addEventListener("click", () => setClears(Object.keys(data.heroes)));
$("clearsnone").addEventListener("click", () => setClears([]));

$("hero").addEventListener("change", () => {
  state.hero = $("hero").value;
  changed();
});

$("random").addEventListener("click", () => {
  // 挑基础配件和中间件（不挑成品），身上有空位就放，最多放 4 件
  const h = data.heroes[state.hero];
  if (!h) return;
  const targets = new Set([...h.antiques, ...h.items]);
  const pool = [...heroRelated()].filter((id) => !targets.has(id) && data.items[id]?.cost);
  const empty = ALL_SLOTS.filter((s) => !state.items[s]).slice(0, 9); // 先放物品栏、背包
  for (const s of empty.slice(0, 4)) state.items[s] = pool[Math.floor(Math.random() * pool.length)];
  changed();
});

$("clear").addEventListener("click", () => {
  state.items = {};
  changed();
});

$("res").addEventListener("change", () => {
  state.res = $("res").value;
  save();
  fit();
});

$("actual").addEventListener("change", () => {
  state.actual = $("actual").checked;
  save();
  fit();
  scrollToOverlay();
});

let bgObjectUrl = null;

function revokeBgUrl() {
  if (bgObjectUrl) {
    URL.revokeObjectURL(bgObjectUrl);
    bgObjectUrl = null;
  }
}

$("bgsel").addEventListener("change", () => {
  const v = $("bgsel").value;
  if (v === "image") {
    $("bgfile").click();
    return;
  }
  revokeBgUrl();
  state.bg = v;
  save();
  applyView();
});

$("bgfile").addEventListener("change", () => {
  const f = $("bgfile").files[0];
  if (!f) {
    $("bgsel").value = state.bg;
    return;
  }
  revokeBgUrl();
  bgObjectUrl = URL.createObjectURL(f);
  const bg = $("bg");
  bg.className = "bg image";
  bg.style.backgroundImage = `url("${bgObjectUrl}")`;
});

$("showhud").addEventListener("change", () => {
  state.hud = $("showhud").checked;
  save();
  applyView();
});

$("showhits").addEventListener("change", () => {
  state.hits = $("showhits").checked;
  save();
  drawHits();
});

$("resetpos").addEventListener("click", () => {
  localStorage.removeItem(OVERLAY_KEY);
  reloadOverlay();
});

$("reload").addEventListener("click", reloadOverlay);

new ResizeObserver(fit).observe($("stage"));

// ---------------------------------------------------------------- 启动

for (const r of RESOLUTIONS) $("res").append(el("option", { value: r.id, text: r.label }));
for (const b of BACKGROUNDS) $("bgsel").append(el("option", { value: b.id, text: b.label }));

data = await (await fetch("/ui/data/hero-pools.json")).json();
const heroes = Object.keys(data.heroes).sort((a, b) => data.heroes[a].name.localeCompare(data.heroes[b].name, "zh-CN"));
$("hero").append(el("option", { value: "", text: "（还没选英雄）" }), ...heroes.map((id) => el("option", { value: id, text: data.heroes[id].name })));
if (state.hero && !data.heroes[state.hero]) state.hero = "";

$("bgsel").value = state.bg;
applyView();
renderSide();
send("dota-front");
send("gsi");
