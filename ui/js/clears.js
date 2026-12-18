/** 成就记录，桌面端「成就」页上手动打勾：
 *  - heroes：木偶王（N5）或更高难度通关过的英雄。覆盖层在游戏选人界面的头像上也画 ✓
 *  - souvenirs：收集过的纪念品，只在桌面端看
 *  记录在 Rust 侧（src-tauri/src/clears.rs，%APPDATA% 下的 clears.json），改了会发 `clears` 事件给两个窗口。
 *  游戏把这些进度存在 V 社服务器上，本机文件和 GSI 里都没有（GSI 不给难度、看不到纪念品），所以只能手动标。 */
import { invoke, listen } from "./source.js";

export const KINDS = ["heroes", "souvenirs"];

let rec = { heroes: new Set(), souvenirs: new Set() };
const subs = new Set();

/** 整份记录 { heroes: [...], souvenirs: [...] }；最早只存英雄时是一个数组 */
function set(v) {
  const doc = Array.isArray(v) ? { heroes: v } : v || {};
  rec = Object.fromEntries(KINDS.map((k) => [k, new Set(Array.isArray(doc[k]) ? doc[k] : [])]));
  for (const cb of subs) cb(rec);
}

/** 记录变了就调 cb({ heroes: Set, souvenirs: Set })，注册时先调一次 */
export function watchClears(cb) {
  subs.add(cb);
  cb(rec);
}

/** patch 里给了哪项就整项换掉 */
function save(patch) {
  const next = { heroes: [...rec.heroes], souvenirs: [...rec.souvenirs], ...patch };
  return invoke("set_clears", patch).then((v) => set(v ?? next));
}

/** kind：heroes / souvenirs */
export function toggleClear(kind, id) {
  const next = new Set(rec[kind]);
  if (!next.delete(id)) next.add(id);
  return save({ [kind]: [...next] });
}

/** 导入：{ heroes, souvenirs } 合并进现有记录，不删 */
export const mergeClears = (doc) => save(Object.fromEntries(KINDS.map((k) => [k, [...new Set([...rec[k], ...(doc[k] || [])])]])));

/** 导出一份到"下载"文件夹，返回文件路径 */
export const exportClears = () => invoke("export_clears");

listen("clears", set);
invoke("get_clears").then(set, () => {});
