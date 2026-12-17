/** 造 DOM 的小工具，桌面端和覆盖层共用。 */

/** el("div", { class, text, onclick, 其它属性 }, ...子节点)：值是 null / undefined 的属性不设，
 *  子节点可以是数组（套几层都行），null / false 跳过 */
export function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null) continue;
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) e.append(c);
  return e;
}
