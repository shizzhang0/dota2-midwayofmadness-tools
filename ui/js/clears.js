/** 木偶王（N5）或更高难度通关过的英雄。桌面端头像墙上手动标，覆盖层在游戏选人界面的头像上画 ✓。
 *  记录在 Rust 侧（src-tauri/src/clears.rs，%APPDATA% 下的 clears.json），改了会发 `clears` 事件给两个窗口。
 *  游戏把这项进度存在 V 社服务器上，本机文件和 GSI 里都没有（GSI 连难度都不给），所以只能手动标。 */
import { invoke, listen } from "./source.js";

let cleared = new Set();
const subs = new Set();

function set(list) {
  cleared = new Set(Array.isArray(list) ? list : []);
  for (const cb of subs) cb(cleared);
}

/** 记录变了就调 cb(Set)，注册时先调一次 */
export function watchClears(cb) {
  subs.add(cb);
  cb(cleared);
}

const save = (list) => invoke("set_clears", { heroes: list }).then((v) => set(v ?? list));

export function toggleClear(id) {
  const next = new Set(cleared);
  if (!next.delete(id)) next.add(id);
  return save([...next]);
}

/** 导入：合并进现有记录，不删 */
export const mergeClears = (ids) => save([...new Set([...cleared, ...ids])]);

/** 导出一份到"下载"文件夹，返回文件路径 */
export const exportClears = () => invoke("export_clears");

listen("clears", set);
invoke("get_clears").then(set, () => {});
