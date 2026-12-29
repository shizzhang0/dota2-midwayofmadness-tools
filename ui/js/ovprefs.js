/** 游戏内覆盖层偏好开关（桌面端与覆盖层共用）。
 *  单独存在 localStorage 的 overlay.prefs.v1，与覆盖层位置/清单（overlay.v1）分离，避免并发写冲突；
 *  同时通过 BroadcastChannel 和 storage 事件实时同步给覆盖层窗口与测试台 iframe。 */

const PREFS_KEY = "overlay.prefs.v1";
const DEFAULTS = { enabled: true, clears: true, shuffle: true };
const CHANNEL = typeof BroadcastChannel === "function" ? new BroadcastChannel("overlay-prefs") : null;

export function loadOverlayPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY)) || {};
    return {
      enabled: raw.enabled !== false,
      clears: raw.clears !== false,
      shuffle: raw.shuffle !== false,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveOverlayPrefs(patch) {
  const next = { ...loadOverlayPrefs(), ...patch };
  const clean = {
    enabled: next.enabled !== false,
    clears: next.clears !== false,
    shuffle: next.shuffle !== false,
  };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(clean));
  } catch {
    // 忽略受限环境写入失败
  }
  CHANNEL?.postMessage(clean);
  return clean;
}

/** 订阅覆盖层开关变化；注册时先以当前值调一次 cb */
export function watchOverlayPrefs(cb) {
  let lastKey = "";
  const emit = () => {
    const cur = loadOverlayPrefs();
    const key = `${cur.enabled}|${cur.clears}|${cur.shuffle}`;
    if (key === lastKey) return;
    lastKey = key;
    cb(cur);
  };
  window.addEventListener("storage", (e) => {
    if (!e.key || e.key === PREFS_KEY) emit();
  });
  CHANNEL?.addEventListener("message", emit);
  emit();
  return emit;
}
