/** 浏览器里打开页面时用的假数据：一秒一包，时钟往前走。只用来调界面，正式版走不到这里。
 *  字段挑的是 GSI 里常见的那几个，不代表活动模式真实推什么——那要看实际录下来的包。 */

export function fakeInvoke(cmd) {
  switch (cmd) {
    case "gsi_status":
      return {
        port: 2123,
        listening: true,
        listenError: null,
        cfg: { ok: true, changed: false, path: "（浏览器预览，假数据）", message: "配置已是最新" },
      };
    case "record_status":
      return { dir: "（浏览器预览）", current: "raw_1797230000_m9135444714.jsonl.gz", packets: 120, files: 3, bytes: 12_345_678 };
    case "dota_front":
      return true;
    default:
      return null;
  }
}

export function fakeListen(event, cb) {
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
    player: { name: "fake", activity: "playing", kills: 0, deaths: 0, assists: 0, gold: 600 },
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
