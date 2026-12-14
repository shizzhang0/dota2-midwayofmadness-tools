/** 游戏内覆盖层。窗口铺满主显示器、整窗鼠标穿透（main.rs），这里只管画什么、显不显示。
 *
 *  显示条件：Dota 在前台、并且最近收到过带 map 段的包（在对局里）。
 *  现在只画一个连接标记，证明 GSI → 覆盖层这条链路是通的；活动相关的面板之后加在这里。 */
import { invoke, listen, reportErrors, STALE_MS, formatClock } from "./source.js";

reportErrors();

let front = true;
let lastAt = 0;
let last = null;

function update() {
  const inMatch = !!last?.map && Date.now() - lastAt < STALE_MS;
  document.body.classList.toggle("hidden", !(front && inMatch));
  if (inMatch) {
    const clock = formatClock(last.map.clock_time);
    document.getElementById("badge-text").textContent = clock ? `Midway of Madness · ${clock}` : "Midway of Madness";
  }
}

listen("dota-front", (v) => { front = v === true; update(); });
invoke("dota_front").then((v) => { front = v !== false; update(); }, () => {});

listen("gsi", (p) => {
  lastAt = Date.now();
  last = p;
  update();
});

// 断流也要能藏起来：断了不会再有包来触发 update
setInterval(update, 1000);
