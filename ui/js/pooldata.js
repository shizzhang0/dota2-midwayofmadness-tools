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

/** target 的合成路径，标出身上已有的部分。
 *
 *  从 target 往下拆：身上有这件就直接用掉、标成已有，不再往下拆；没有就按它的配方继续拆，
 *  几条配方取已有部分最值钱的那条，别的配方里不一样的配件记在 alts（"可换 X / Y"）。
 *  同一件东西只能用一次：配方要两件同样的配件、身上只有一件时，只标一件。
 *  不同目标之间互不影响（两件古董都要同一件配件时，两边都标已有）。
 *
 *  → 节点 { id, owned, value: 这棵子树里已有部分的金币,
 *          children?: [子节点], scroll?: 卷轴金币, alts?: [可替换的配件] }
 *    身上有的、或者是基础物品（没有配方）的节点没有 children */
export function buildTree(target, items, owned) {
  return node(target, new Map(owned), items, 0, true);
}

function node(id, pool, items, depth, top = false) {
  if (!top && pool.get(id) > 0) {
    pool.set(id, pool.get(id) - 1);
    return { id, owned: true, value: items[id]?.cost || 0 };
  }
  const it = items[id];
  if (!it?.recipe || depth > 10) return { id, owned: false, value: 0 };
  let best = null;
  for (const route of it.recipe) {
    const trial = new Map(pool);
    const children = route.map((c) => node(c, trial, items, depth + 1));
    const value = children.reduce((s, c) => s + c.value, 0);
    if (!best || value > best.value) best = { route, children, value, trial };
  }
  for (const [k, v] of best.trial) pool.set(k, v);
  const alts = [...new Set(it.recipe.flat().filter((c) => !best.route.includes(c)))];
  return { id, owned: false, value: best.value, children: best.children, scroll: it.scroll || 0, alts };
}
