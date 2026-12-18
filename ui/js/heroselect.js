/** 迷乱奇境选人界面下面那排英雄头像在屏幕上的位置。
 *
 *  按游戏文件里这个模式自己的选人界面算（dota_addons/dark_carnival 下
 *  panorama/layout/custom_game/dota_hud_dark_carnival_hero_select.vxml 和同名 .vcss），在 2560×1600 的截图上逐像素对过：
 *  - 整排水平居中、贴着屏幕底：力量、敏捷、智力、全才四栏，最右是"随机"按钮
 *  - 每栏里按英雄内部名字母排（npc_dota_hero_ 后面那段），锁着的也占位
 *  - 界面按屏幕高度缩放，1 单位 = 高 / 1080 像素，每段长度各自四舍五入到整像素（不然算出来每张差 1 像素，越往右偏越多）
 *  - 头像卡 48（16:10）/ 52（16:9）/ 60（21:9）宽、84 高，边框 2，头像图在边框里面；
 *    卡片左右外边距 16:10 是 1、其余 2；每栏左右外边距 8（21:9 是 16）；
 *    随机按钮左外边距 16、右外边距 4，宽度看按钮上的字，中文"随机"量出来约 49.3
 *  - 竖直：卡片顶到屏幕底 222 单位（截图上量的；下面是"锁定英雄"按钮和留白，都按单位缩放）
 *  4:3、5:4 这类窄屏一排放不下，游戏怎么挤没量过，不算。 */

const ATTRS = ["str", "agi", "int", "all"];
const RANDOM_W = 49.3;
const CARD_TOP = 222;

/** heroes：hero-pools.json 的 heroes；W、H：屏幕物理像素。
 *  → Map(英雄 → 头像图的矩形 { x, y, w, h }，物理像素)；窄屏返回 null */
export function heroCardRects(heroes, W, H) {
  const ratio = W / H;
  if (!(ratio >= 1.47)) return null;
  const narrow = ratio < 1.69; // 16:10
  const wide = ratio >= 2.05; // 21:9
  const s = H / 1080;
  const px = (u) => Math.round(u * s);
  const cardW = px(narrow ? 48 : wide ? 60 : 52);
  const cardH = px(84);
  const border = px(2);
  const mx = px(narrow ? 1 : 2);
  const colM = px(wide ? 16 : 8);
  const pitch = cardW + 2 * mx;
  const cols = ATTRS.map((a) => Object.keys(heroes).filter((id) => heroes[id].attr === a).sort());
  const total = cols.reduce((sum, c) => sum + 2 * colM + c.length * pitch, 0) + px(16) + px(RANDOM_W) + px(4);
  const y = H - px(CARD_TOP) + border;
  const out = new Map();
  let x = Math.round((W - total) / 2);
  for (const c of cols) {
    x += colM;
    c.forEach((id, i) => out.set(id, { x: x + i * pitch + mx + border, y, w: cardW - 2 * border, h: cardH - 2 * border }));
    x += c.length * pitch + colM;
  }
  return out;
}
