/** 浏览器里打开页面时用的假数据。只用来调界面，正式版走不到这里。两种用法：
 *  - 直接打开 overlay.html / index.html：自己造数据，一秒一包，时钟往前走
 *  - 被覆盖层测试台（tools/overlay-lab/）用 iframe 嵌着、地址带 `?lab`：数据由测试台发进来，
 *    覆盖层报给 Rust 的"吃鼠标的区域"改成发回测试台，在那边画出来
 *  只有 GSI 配置里开着的那几段：provider、map、hero、items（见 src-tauri/src/gsicfg.rs）。
 *  成就记录（clears.js）存在 localStorage，同源的页面（桌面端、测试台、测试台里的覆盖层）共用一份。 */

const lab = window.parent !== window && new URLSearchParams(location.search).has("lab");

/** 发给测试台。只发给同源的上层页面 */
function toLab(msg) {
  window.parent.postMessage(msg, location.origin);
}

const CLEARS_KEY = "clears.v1";
const clearsSubs = new Set();

/** { heroes, souvenirs }；最早只存英雄时是一个数组 */
function fakeClears() {
  let v = null;
  try {
    v = JSON.parse(localStorage.getItem(CLEARS_KEY));
  } catch {
    // 当空的
  }
  if (Array.isArray(v)) v = { heroes: v };
  const list = (x) => (Array.isArray(x) ? x : []);
  return { heroes: list(v?.heroes), souvenirs: list(v?.souvenirs) };
}

/** 浏览器里"导出"就是下载一个文件 */
function download(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function fakeInvoke(cmd, args) {
  switch (cmd) {
    case "gsi_status":
      return {
        port: 2123,
        listening: true,
        listenError: null,
        cfg: { ok: true, changed: false, path: "（浏览器预览，假数据）", message: "配置已是最新" },
      };
    case "dota_front":
      return true; // 测试台模式下真正的值随后由测试台发过来
    case "get_clears":
      return fakeClears();
    case "set_clears": {
      const c = fakeClears();
      for (const k of ["heroes", "souvenirs"]) if (Array.isArray(args?.[k])) c[k] = [...new Set(args[k])].sort();
      localStorage.setItem(CLEARS_KEY, JSON.stringify(c));
      for (const cb of clearsSubs) cb(c); // 别的页面收 storage 事件
      return c;
    }
    case "export_clears":
      download("迷乱奇境成就记录.json", JSON.stringify({ version: 1, ...fakeClears() }, null, 2));
      return "浏览器的下载文件夹";
    case "set_hit_rects":
      if (lab) toLab({ type: "hit-rects", rects: args?.rects || [], dpr: devicePixelRatio });
      return null;
    default:
      return null;
  }
}

export function fakeListen(event, cb) {
  if (event === "clears") {
    clearsSubs.add(cb);
    window.addEventListener("storage", (e) => {
      if (e.key === CLEARS_KEY) cb(fakeClears());
    });
    return;
  }
  if (lab) {
    window.addEventListener("message", (e) => {
      if (e.origin !== location.origin || e.source !== window.parent) return;
      if (e.data?.type === event) cb(e.data.payload);
    });
    toLab({ type: "listen", event }); // 测试台收到后马上把当前状态发过来
    return;
  }
  if (event === "dota-front") {
    cb(true);
    return;
  }
  if (event !== "gsi") return;
  let clock = -30;
  setInterval(() => cb(fakePacket(clock++)), 1000);
}

/** 假装在打迷乱奇境：斧王，身上有几件古董配件，开局 10 秒后再买一件（看覆盖层会不会跟着变） */
function fakePacket(clock) {
  const slot = (name) => ({ name, purchaser: 0, item_level: 1, passive: true });
  const empty = { name: "empty" };
  return {
    provider: { name: "Dota 2", appid: 570, timestamp: Math.floor(Date.now() / 1000) },
    map: {
      name: "camp",
      matchid: "0",
      game_time: clock + 90,
      clock_time: clock,
      daytime: true,
      game_state: clock < 0 ? "DOTA_GAMERULES_STATE_PRE_GAME" : "DOTA_GAMERULES_STATE_GAME_IN_PROGRESS",
      paused: false,
      customgamename: "C:\\Program Files (x86)\\Steam\\steamapps\\common\\dota 2 beta\\game\\dota_addons\\dark_carnival",
    },
    hero: { name: "npc_dota_hero_axe", level: 1, alive: true },
    items: {
      slot0: slot("item_power_treads"),
      slot1: slot("item_talisman_of_evasion"),
      slot2: slot("item_broadsword"),
      slot3: slot("item_ogre_axe"),
      slot4: clock >= 10 ? slot("item_belt_of_strength") : empty,
      slot5: empty,
      stash0: slot("item_wind_lace"),
      neutral0: slot("item_dark_carnival_souvenir_activator"),
    },
  };
}
