/** 池子数据（data/hero-pools.json）和在它上面做的筛选。桌面端和覆盖层共用。 */

let loading = null;

/** 只取一次，之后都用同一份 */
export function loadPools() {
  loading ||= fetch("data/hero-pools.json").then((r) => {
    if (!r.ok) throw new Error(`data/hero-pools.json ${r.status}`);
    return r.json();
  });
  return loading;
}

/** 图标地址（tools/export_pools.py 一起导出的 PNG），没有图标时是 null */
export function itemIcon(data, id) {
  return data.items[id]?.icon ? `img/items/${id}.png` : null;
}

export function heroIcon(data, id) {
  return data.heroes[id]?.icon ? `img/heroes/${id}.png` : null;
}

/** 当前对局是不是迷乱奇境：customgamename 是活动目录的完整路径，结尾是 dark_carnival */
export function isEventMap(map) {
  return typeof map?.customgamename === "string" && /[\\/]dark_carnival$/i.test(map.customgamename);
}

/** GSI 的 items 段 → 物品 → 件数。算身上（slot0~8，含背包）和储藏处，不算中立槽、TP 槽 */
export function ownedItems(gsiItems) {
  const owned = new Map();
  for (const [slot, it] of Object.entries(gsiItems || {})) {
    if (!/^(slot|stash)\d+$/.test(slot)) continue;
    const name = it?.name;
    if (!name || name === "empty") continue;
    owned.set(name, (owned.get(name) || 0) + 1);
  }
  return owned;
}

/** 用身上已有的东西去凑 target 的配方，算凑了多少。
 *
 *  从 target 往下拆：身上有这件就直接用掉；没有就按它的配方再往下拆（几条配方取凑得最多的那条）。
 *  一整棵子树一件都没有时，缺的记成这棵子树的根（"还差以太透镜"，而不是把以太透镜的配件全列出来）。
 *  同一件配件只能用一次（两件古董都要同一件时，分别算各自的进度，互不影响）。
 *
 *  → { have: 已经凑到的金币, total: 总价, missing: [还差的物品], scroll: 还差的卷轴钱 } */
export function recipeProgress(target, items, owned) {
  const pool = new Map(owned);
  const total = items[target]?.cost || 0;
  const r = need(target, pool, items, 0, true);
  return { have: r.have, total, missing: r.missing, scroll: r.scroll };
}

function need(id, pool, items, depth, top = false) {
  if (!top && pool.get(id) > 0) {
    pool.set(id, pool.get(id) - 1);
    return { have: items[id]?.cost || 0, missing: [], scroll: 0 };
  }
  const it = items[id];
  if (!it?.recipe || depth > 10) return { have: 0, missing: [id], scroll: 0 };
  let best = null;
  for (const route of it.recipe) {
    const trial = new Map(pool);
    const res = { have: 0, missing: [], scroll: it.scroll || 0 };
    for (const c of route) {
      const sub = need(c, trial, items, depth + 1);
      res.have += sub.have;
      res.missing.push(...sub.missing);
      res.scroll += sub.scroll;
    }
    if (!best || res.have > best.res.have) best = { res, trial };
  }
  if (!top && best.res.have === 0) return { have: 0, missing: [id], scroll: 0 };
  for (const [k, v] of best.trial) pool.set(k, v);
  return best.res;
}

/** 一组目标里已经开始凑的（have > 0、还没合成），按完成度从高到低 */
export function inProgress(targets, items, owned) {
  return targets
    .filter((id) => !owned.has(id))
    .map((id) => ({ id, ...recipeProgress(id, items, owned) }))
    .filter((p) => p.have > 0 && p.total > 0)
    .sort((a, b) => b.have / b.total - a.have / a.total || a.total - b.total);
}
