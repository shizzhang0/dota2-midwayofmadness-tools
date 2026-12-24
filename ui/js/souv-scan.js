/** 纪念品截图识别：纯前端 <canvas> 处理，图片只在内存里跑，不上传、不落盘。
 *
 *  适配游戏内「收集所有纪念品」弹窗截图（整屏或裁切都行）：
 *  1. 自动定位深色弹窗与规则圆形网格（实测为 12 列 × 16 行，共 184 格）
 *  2. 按圆内像素平均饱和度区分已收集（彩色）与未收集（纯灰阶）
 *  3. 用官方 184 张原图做圆形区域内的 ZNCC 灰度 + Sobel 梯度 + 彩色融合匹配
 *  4. 自动合并字节/视觉相同的重图（如爆炸性军械/爆炸靴、德尊护符/暗影波），
 *     在确认弹窗里标黄提示用户勾选，避免悄悄误标。 */

const TS = 32; // 模板归一化尺寸
const MASK = new Uint8Array(TS * TS);
let MASK_COUNT = 0;
{
  const c = (TS - 1) / 2;
  const rad = TS * 0.42; // 避开外圈金属圆环边框
  for (let y = 0; y < TS; y++) {
    for (let x = 0; x < TS; x++) {
      if ((x - c) * (x - c) + (y - c) * (y - c) <= rad * rad) {
        MASK[y * TS + x] = 1;
        MASK_COUNT++;
      }
    }
  }
}

let cachedTplKey = "";
let cachedGroups = null; // [{ rep, ids: [id, ...], repId }]
let cachedTpls = null; // Map<id, Tpl>

function normalizeMasked(vec) {
  let mean = 0;
  for (let i = 0; i < vec.length; i++) if (MASK[i]) mean += vec[i];
  mean /= MASK_COUNT;
  const out = new Float32Array(vec.length);
  let norm = 0;
  for (let i = 0; i < vec.length; i++) {
    if (!MASK[i]) continue;
    const d = vec[i] - mean;
    out[i] = d;
    norm += d * d;
  }
  norm = Math.sqrt(norm);
  if (norm > 1e-6) {
    const inv = 1 / norm;
    for (let i = 0; i < vec.length; i++) out[i] *= inv;
  }
  return out;
}

function gradMag(lum) {
  const o = new Float32Array(TS * TS);
  for (let y = 1; y < TS - 1; y++) {
    for (let x = 1; x < TS - 1; x++) {
      const gx =
        -lum[(y - 1) * TS + x - 1] +
        lum[(y - 1) * TS + x + 1] -
        2 * lum[y * TS + x - 1] +
        2 * lum[y * TS + x + 1] -
        lum[(y + 1) * TS + x - 1] +
        lum[(y + 1) * TS + x + 1];
      const gy =
        -lum[(y - 1) * TS + x - 1] -
        2 * lum[(y - 1) * TS + x] -
        lum[(y - 1) * TS + x + 1] +
        lum[(y + 1) * TS + x - 1] +
        2 * lum[(y + 1) * TS + x] +
        lum[(y + 1) * TS + x + 1];
      o[y * TS + x] = Math.sqrt(gx * gx + gy * gy);
    }
  }
  return normalizeMasked(o);
}

/** 从 RGBA 字节数组以 (cx, cy) 为中心、半边长 half 采样成 TS×TS 特征（含 2×2 超采样抗锯齿） */
function sampleFeatures(rgba, w, h, cx, cy, half) {
  const lum = new Float32Array(TS * TS);
  const r = new Float32Array(TS * TS);
  const g = new Float32Array(TS * TS);
  const b = new Float32Array(TS * TS);
  const step = (2 * half) / TS;
  const ss = step > 1.4 ? 2 : 1;
  const inv = 1 / (ss * ss);

  for (let y = 0; y < TS; y++) {
    for (let x = 0; x < TS; x++) {
      let sr = 0,
        sg = 0,
        sb = 0;
      for (let sy = 0; sy < ss; sy++) {
        const py = cy - half + (y + (sy + 0.5) / ss) * step;
        const iy = Math.max(0, Math.min(h - 1, Math.round(py)));
        for (let sx = 0; sx < ss; sx++) {
          const px = cx - half + (x + (sx + 0.5) / ss) * step;
          const ix = Math.max(0, Math.min(w - 1, Math.round(px)));
          const si = (iy * w + ix) * 4;
          sr += rgba[si];
          sg += rgba[si + 1];
          sb += rgba[si + 2];
        }
      }
      const di = y * TS + x;
      const rv = sr * inv,
        gv = sg * inv,
        bv = sb * inv;
      r[di] = rv;
      g[di] = gv;
      b[di] = bv;
      lum[di] = 0.299 * rv + 0.587 * gv + 0.114 * bv;
    }
  }
  return {
    gray: normalizeMasked(lum),
    grad: gradMag(lum),
    r: normalizeMasked(r),
    g: normalizeMasked(g),
    b: normalizeMasked(b),
  };
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function simScore(q, t, useColor) {
  const base = 0.55 * dot(q.gray, t.gray) + 0.45 * dot(q.grad, t.grad);
  if (!useColor) return base;
  const col = (dot(q.r, t.r) + dot(q.g, t.g) + dot(q.b, t.b)) / 3;
  return 0.45 * base + 0.55 * col;
}

function loadImgElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`加载图片失败：${src}`));
    img.src = src;
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ""));
    fr.onerror = () => reject(new Error("读取截图文件失败"));
    fr.readAsDataURL(file);
  });
}

async function decodeFileToCanvas(file) {
  // 优先用 createImageBitmap，不生成 blob: URL，彻底避开 Tauri CSP 对 img-src 的限制
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file);
      try {
        const cv = document.createElement("canvas");
        cv.width = bmp.width;
        cv.height = bmp.height;
        const ctx = cv.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(bmp, 0, 0);
        return cv;
      } finally {
        bmp.close();
      }
    } catch {
      // 回退到 DataURL 解码
    }
  }
  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImgElement(dataUrl);
  const cv = document.createElement("canvas");
  cv.width = img.naturalWidth || img.width;
  cv.height = img.naturalHeight || img.height;
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return cv;
}

/** 预加载所有纪念品原图并提取特征；自动归并完全/几乎相同的图标组 */
async function ensureTemplates(souvIds, onProgress) {
  const sorted = [...souvIds].sort();
  const key = sorted.join(",");
  if (cachedGroups && cachedTplKey === key) return { groups: cachedGroups, tpls: cachedTpls };

  const tpls = new Map();
  const cv = document.createElement("canvas");
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  let done = 0;

  // 并发加载，避免 184 张串行等待
  const pool = 16;
  for (let i = 0; i < sorted.length; i += pool) {
    const slice = sorted.slice(i, i + pool);
    await Promise.all(
      slice.map(async (id) => {
        try {
          const img = await loadImgElement(`img/items/${id}.png`);
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          // 游戏内非正方形图标（如 88×64 的霜燃颅骨、神秘商人的恩惠）按 contain 居中黑边塞进圆框，
          // 模板也按 max(w, h) 居中补黑再采样，匹配度可从 ~45% 提升到 82%~90%
          const side = Math.max(w, h);
          cv.width = Math.max(cv.width, side);
          cv.height = Math.max(cv.height, side);
          ctx.fillStyle = "#000";
          ctx.fillRect(0, 0, side, side);
          ctx.drawImage(img, Math.floor((side - w) / 2), Math.floor((side - h) / 2));
          const rgba = ctx.getImageData(0, 0, side, side).data;
          tpls.set(id, sampleFeatures(rgba, side, side, side / 2, side / 2, side / 2));
        } catch {
          // 缺失图标跳过，不让单张图拖垮整次扫描
        }
        done++;
      }),
    );
    onProgress?.(`加载模板 ${done}/${sorted.length}…`);
  }

  // 把视觉几乎完全相同的图标合并到同一组（如游戏里复用了同一张贴图的两件纪念品）
  const groups = [];
  for (const id of sorted) {
    const feat = tpls.get(id);
    if (!feat) continue;
    let found = null;
    for (const g of groups) {
      if (simScore(feat, g.rep, true) >= 0.96) {
        found = g;
        break;
      }
    }
    if (found) found.ids.push(id);
    else groups.push({ rep: feat, repId: id, ids: [id] });
  }

  cachedTplKey = key;
  cachedGroups = groups;
  cachedTpls = tpls;
  return { groups, tpls };
}

/** 找出连续区间 [start, end]，忽略过短噪点 */
function findBands(arr, thr, minLen) {
  const out = [];
  let st = -1;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] > thr) {
      if (st < 0) st = i;
    } else if (st >= 0) {
      if (i - st >= minLen) out.push([st, i - 1]);
      st = -1;
    }
  }
  if (st >= 0 && arr.length - st >= minLen) out.push([st, arr.length - 1]);
  return out;
}

function median(vals) {
  const s = [...vals].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** 把连在一起的多行/多列带按中位尺寸均匀拆分，避免粘连导致整排丢失 */
function splitMergedBands(bands, med) {
  const out = [];
  for (const [a, b] of bands) {
    const len = b - a + 1;
    if (Math.abs(len - med) <= med * 0.3) {
      out.push([a, b]);
    } else if (len > med * 1.55) {
      const k = Math.max(2, Math.round(len / (med * 1.15)));
      const step = len / k;
      for (let j = 0; j < k; j++) {
        out.push([Math.round(a + j * step), Math.round(a + (j + 1) * step - 1)]);
      }
    }
  }
  return out;
}

/** 扫描弹窗深色背景水平连续段，找出面积最规整的弹窗边界 */
function findPanelBox(bg, w, h, maxGap, tolRatio) {
  const minRun = Math.floor(Math.min(w, h) * 0.25);
  const runs = [];
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let curS = -1,
      gap = 0;
    for (let x = 0; x <= w; x++) {
      const ok = x < w && bg[row + x] === 1;
      if (ok) {
        if (curS < 0) curS = x;
        gap = 0;
      } else if (curS >= 0) {
        gap++;
        if (gap > maxGap || x === w) {
          const endX = x - gap;
          if (endX - curS + 1 >= minRun) runs.push([y, curS, endX]);
          curS = -1;
          gap = 0;
        }
      }
    }
  }
  if (runs.length < 16) return null;
  let bestScore = -1,
    seed = null;
  const step = Math.max(1, Math.floor(runs.length / 200));
  for (let i = 0; i < runs.length; i += step) {
    const a = runs[i];
    const aw = a[2] - a[1] + 1;
    const tol = aw * tolRatio;
    let cnt = 0;
    for (const b of runs) {
      if (Math.abs(b[1] - a[1]) <= tol && Math.abs(b[2] - a[2]) <= tol) cnt++;
    }
    const sc = cnt * aw;
    if (sc > bestScore) {
      bestScore = sc;
      seed = a;
    }
  }
  if (!seed) return null;
  const sw = seed[2] - seed[1] + 1;
  const tol = sw * tolRatio;
  const matched = runs.filter((b) => Math.abs(b[1] - seed[1]) <= tol && Math.abs(b[2] - seed[2]) <= tol);
  if (matched.length < 16) return null;
  return {
    px0: Math.floor(median(matched.map((r) => r[1]))),
    px1: Math.ceil(median(matched.map((r) => r[2]))),
    py0: matched[0][0],
    py1: matched[matched.length - 1][0],
  };
}

/** 自动定位纪念品弹窗矩形和圆形网格坐标 */
function detectGrid(rgba, w, h) {
  // 严格中性灰蓝底色掩码（网格底色实测 RGB≈[25,30,33]，标题栏 RGB≈[42,49,56]）：
  // 用 mx <= 44 精准扣出图标网格区，同时避开顶部标题栏和左侧深紫色英雄/成就侧栏
  const bgStrict = new Uint8Array(w * h);
  const bgLoose = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = rgba[i * 4],
      g = rgba[i * 4 + 1],
      b = rgba[i * 4 + 2];
    const mn = Math.min(r, g, b);
    const mx = Math.max(r, g, b);
    if (mn >= 10 && mx <= 44 && mx - mn <= 16 && g - r >= -2 && b - g <= 12) bgStrict[i] = 1;
    if (mn >= 5 && mx <= 68 && mx - mn <= 26) bgLoose[i] = 1;
  }

  let box = findPanelBox(bgStrict, w, h, 0, 0.04);
  const bg = box ? bgStrict : bgLoose;
  if (!box) box = findPanelBox(bgLoose, w, h, 2, 0.05);
  const px0 = box ? box.px0 : 0;
  const px1 = box ? box.px1 : w - 1;
  const py0 = box ? box.py0 : 0;
  const py1 = box ? box.py1 : h - 1;

  // 估算弹窗底色亮度（中位数）
  const hist = new Uint32Array(256);
  let totBg = 0;
  for (let y = py0; y <= py1; y += 3) {
    for (let x = px0; x <= px1; x += 3) {
      const i = y * w + x;
      if (bg[i]) {
        const si = i * 4;
        const lum = Math.min(255, Math.round(0.299 * rgba[si] + 0.587 * rgba[si + 1] + 0.114 * rgba[si + 2]));
        hist[lum]++;
        totBg++;
      }
    }
  }
  let bgLum = 28;
  if (totBg > 0) {
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= totBg / 2) {
        bgLum = i;
        break;
      }
    }
  }

  // 行前景投影（低阈值 0.10 以便抓住最后一行只有 4 个圆的情况）
  const pw = px1 - px0 + 1;
  const ph = py1 - py0 + 1;
  const rowFg = new Float32Array(ph);
  let maxRF = 0;
  for (let y = py0; y <= py1; y++) {
    let c = 0;
    for (let x = px0; x <= px1; x++) {
      const si = (y * w + x) * 4;
      const r = rgba[si],
        g = rgba[si + 1],
        b = rgba[si + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const mn = Math.min(r, g, b),
        mx = Math.max(r, g, b);
      if (Math.abs(lum - bgLum) > 15 || mx - mn > 18) c++;
    }
    rowFg[y - py0] = c;
    if (c > maxRF) maxRF = c;
  }

  const minBand = Math.max(8, Math.floor(Math.min(pw, ph) * 0.025));
  // 过滤掉整行几乎全亮/全灰的标题栏带（真实图标行在 12 个圆之间有暗色间隙，前景占比不超过 88%）
  const rawRBands = findBands(rowFg, maxRF * 0.1, minBand)
    .filter(([a, b]) => {
      let sum = 0;
      for (let y = a; y <= b; y++) sum += rowFg[y];
      return sum / ((b - a + 1) * pw) < 0.88;
    })
    .map(([a, b]) => [py0 + a, py0 + b]);
  if (rawRBands.length < 4) return null;
  const medH = median(rawRBands.map(([a, b]) => b - a + 1));
  const cRows = splitMergedBands(rawRBands, medH);
  if (cRows.length < 4) return null;

  // 列前景投影
  const cy0 = cRows[0][0],
    cy1 = cRows[cRows.length - 1][1];
  const colFg = new Float32Array(pw);
  let maxCF = 0;
  for (let x = px0; x <= px1; x++) {
    let c = 0;
    for (let y = cy0; y <= cy1; y++) {
      const si = (y * w + x) * 4;
      const r = rgba[si],
        g = rgba[si + 1],
        b = rgba[si + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const mn = Math.min(r, g, b),
        mx = Math.max(r, g, b);
      if (Math.abs(lum - bgLum) > 15 || mx - mn > 18) c++;
    }
    colFg[x - px0] = c;
    if (c > maxCF) maxCF = c;
  }
  const cBands = findBands(colFg, maxCF * 0.12, minBand).map(([a, b]) => [px0 + a, px0 + b]);
  if (cBands.length < 4) return null;
  const medW = median(cBands.map(([a, b]) => b - a + 1));
  const cCols = splitMergedBands(cBands, medW);
  if (cCols.length < 4) return null;

  const rCents = cRows.map(([a, b]) => (a + b) / 2);
  const cCents = cCols.map(([a, b]) => (a + b) / 2);
  const pitchY = median(rCents.slice(1).map((v, i) => v - rCents[i]));
  const pitchX = median(cCents.slice(1).map((v, i) => v - cCents[i]));
  const pitch = (pitchX + pitchY) / 2;

  // 列出有内容的格子（跳过末尾空白槽位与纯色标题/背景块：真实图标圆内像素标准差远大于纯色底）
  const radCheck = ((medW + medH) / 4) * 0.8;
  const cells = [];
  for (let r = 0; r < rCents.length; r++) {
    for (let c = 0; c < cCents.length; c++) {
      const cx = cCents[c],
        cy = rCents[r];
      let fg = 0,
        tot = 0,
        sumL = 0,
        sumL2 = 0;
      const rr = Math.floor(radCheck);
      for (let dy = -rr; dy <= rr; dy += 2) {
        for (let dx = -rr; dx <= rr; dx += 2) {
          if (dx * dx + dy * dy > rr * rr) continue;
          const x = Math.round(cx + dx),
            y = Math.round(cy + dy);
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          const si = (y * w + x) * 4;
          const lum = 0.299 * rgba[si] + 0.587 * rgba[si + 1] + 0.114 * rgba[si + 2];
          tot++;
          sumL += lum;
          sumL2 += lum * lum;
          if (Math.abs(lum - bgLum) > 14) fg++;
        }
      }
      if (tot > 0 && fg / tot > 0.25) {
        const meanL = sumL / tot;
        const stdL = Math.sqrt(Math.max(0, sumL2 / tot - meanL * meanL));
        if (stdL >= 10) cells.push({ row: r, col: c, cx, cy });
      }
    }
  }

  return {
    rows: cRows.length,
    cols: cCols.length,
    pitchX,
    pitchY,
    pitch,
    medW,
    medH,
    cells,
  };
}

/** 测量单个圆内的平均饱和度（已收集彩色 >= 0.14，未收集纯灰 <= 0.01） */
function measureInnerSat(rgba, w, h, cx, cy, rad) {
  let sum = 0,
    cnt = 0;
  const rr = Math.floor(rad);
  for (let dy = -rr; dy <= rr; dy++) {
    for (let dx = -rr; dx <= rr; dx++) {
      if (dx * dx + dy * dy > rr * rr) continue;
      const x = Math.round(cx + dx),
        y = Math.round(cy + dy);
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const si = (y * w + x) * 4;
      const r = rgba[si],
        g = rgba[si + 1],
        b = rgba[si + 2];
      const mn = Math.min(r, g, b),
        mx = Math.max(r, g, b);
      if (mx > 30) {
        sum += (mx - mn) / mx;
        cnt++;
      }
    }
  }
  return cnt > 0 ? sum / cnt : 0;
}

/** 计算图内自适应饱和度阈值 */
function pickSatThreshold(sats) {
  const low = sats.some((s) => s < 0.04);
  const high = sats.some((s) => s > 0.1);
  if (!low || !high) return 0.06;
  const sorted = [...sats].sort((a, b) => a - b);
  let bestGap = 0,
    thr = 0.06;
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1],
      b = sorted[i];
    if (a < 0.01 || a > 0.16) continue;
    const gap = b - a;
    if (gap > bestGap) {
      bestGap = gap;
      thr = (a + b) / 2;
    }
  }
  return bestGap > 0.03 ? Math.max(0.03, Math.min(0.12, thr)) : 0.06;
}

/** 裁出一张圆形小图作为确认弹窗里的对比预览 */
function makePatchThumb(srcCanvas, cx, cy, half) {
  const sz = 44;
  const c = document.createElement("canvas");
  c.width = sz;
  c.height = sz;
  const ctx = c.getContext("2d");
  ctx.beginPath();
  ctx.arc(sz / 2, sz / 2, sz / 2 - 1, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(srcCanvas, cx - half, cy - half, half * 2, half * 2, 0, 0, sz, sz);
  return c.toDataURL("image/png");
}

function nextFrame() {
  return new Promise((r) => requestAnimationFrame(() => r()));
}

/** 主入口：扫描一张纪念品截图，返回识别出的已收集清单与统计信息 */
export async function scanSouvenirScreenshot(file, souvIds, onProgress) {
  onProgress?.("读取截图…");
  const fullCanvas = await decodeFileToCanvas(file);
  const fw = fullCanvas.width,
    fh = fullCanvas.height;

  // 网格检测在长边 <= 1400 的缩小图上做，既快又抗噪点；特征提取回原图采
  const maxDim = Math.max(fw, fh);
  const scale = maxDim > 1400 ? 1400 / maxDim : 1;
  let detCanvas = fullCanvas;
  if (scale < 1) {
    detCanvas = document.createElement("canvas");
    detCanvas.width = Math.round(fw * scale);
    detCanvas.height = Math.round(fh * scale);
    detCanvas.getContext("2d", { willReadFrequently: true }).drawImage(fullCanvas, 0, 0, detCanvas.width, detCanvas.height);
  }

  onProgress?.("定位纪念品网格…");
  await nextFrame();
  const detData = detCanvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, detCanvas.width, detCanvas.height).data;
  const grid = detectGrid(detData, detCanvas.width, detCanvas.height);
  if (!grid || grid.cells.length < 16) {
    throw new Error("没在这张图里找到纪念品弹窗网格。请截取「收集所有纪念品」那个完整弹窗（整屏或裁切都可以）。");
  }

  const inv = 1 / scale;
  const pitch = grid.pitch * inv;
  const cells = grid.cells.map((c, idx) => ({
    idx,
    row: c.row,
    col: c.col,
    cx: c.cx * inv,
    cy: c.cy * inv,
    sat: 0,
    collected: false,
  }));

  const { groups } = await ensureTemplates(souvIds, onProgress);
  onProgress?.(`识别 ${cells.length} 个槽位…`);
  await nextFrame();

  const fullRgba = fullCanvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, fw, fh).data;

  // 先判已收集/未收集（饱和度鸿沟约 15 倍）
  const baseRad = pitch * 0.305;
  for (const c of cells) c.sat = measureInnerSat(fullRgba, fw, fh, c.cx, c.cy, baseRad * 0.85);
  const satThr = pickSatThreshold(cells.map((c) => c.sat));
  for (const c of cells) c.collected = c.sat >= satThr;

  const collectedCells = cells.filter((c) => c.collected);
  // 选饱和度最高的 8 个已收集格做校准（避免误选边缘或低对比格子带偏全局偏移）
  const sampleCells = (collectedCells.length ? [...collectedCells].sort((a, b) => b.sat - a.sat) : cells).slice(0, 8);
  let bestR = baseRad,
    bestDx = 0,
    bestDy = 0,
    bestCalScore = -9;
  for (const rf of [0.285, 0.305, 0.325]) {
    const r = pitch * rf;
    for (const dyf of [-0.06, -0.03, 0, 0.03, 0.06]) {
      const dy = dyf * pitch;
      for (const dxf of [-0.05, -0.025, 0, 0.025, 0.05]) {
        const dx = dxf * pitch;
        let sum = 0;
        for (const c of sampleCells) {
          const qt = sampleFeatures(fullRgba, fw, fh, c.cx + dx, c.cy + dy, r);
          let b1 = -9;
          for (const g of groups) {
            const s = simScore(qt, g.rep, c.collected);
            if (s > b1) b1 = s;
          }
          sum += b1;
        }
        const avg = sum / sampleCells.length;
        if (avg > bestCalScore) {
          bestCalScore = avg;
          bestR = r;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }
  }

  // 只对已收集（彩色）格子做一对一匹配，彻底避免未收集灰阶格子误抢彩色格子的真实模板
  const nCol = collectedCells.length;
  const nGroups = groups.length;
  const matrix = new Array(nCol);
  const perCellRank = new Array(nCol);

  for (let i = 0; i < nCol; i++) {
    const c = collectedCells[i];
    c.cx += bestDx;
    c.cy += bestDy;
    const qt = sampleFeatures(fullRgba, fw, fh, c.cx, c.cy, bestR);
    const row = new Float32Array(nGroups);
    let b1 = -9,
      b2 = -9,
      g1 = 0;
    for (let gi = 0; gi < nGroups; gi++) {
      const s = simScore(qt, groups[gi].rep, true);
      row[gi] = s;
      if (s > b1) {
        b2 = b1;
        b1 = s;
        g1 = gi;
      } else if (s > b2) b2 = s;
    }
    matrix[i] = row;
    perCellRank[i] = { i, g1, s1: b1, margin: b1 - b2 };
  }

  // 置信度优先的一对一匹配（按 group.ids.length 为容量上限，避免两件重图互相挤掉）
  const remCap = groups.map((g) => g.ids.length);
  const assigned = new Array(nCol).fill(null);

  const order = perCellRank.slice().sort((a, b) => b.margin - a.margin || b.s1 - a.s1);
  const pending = [];
  for (const item of order) {
    if (remCap[item.g1] > 0) {
      remCap[item.g1]--;
      assigned[item.i] = { gi: item.g1, score: item.s1, margin: item.margin };
    } else {
      pending.push(item.i);
    }
  }
  // 冲突格子二次分配
  for (const ci of pending) {
    const row = matrix[ci];
    let b1 = -9,
      b2 = -9,
      g1 = -1;
    for (let gi = 0; gi < nGroups; gi++) {
      if (remCap[gi] <= 0) continue;
      const s = row[gi];
      if (s > b1) {
        b2 = b1;
        b1 = s;
        g1 = gi;
      } else if (s > b2) b2 = s;
    }
    if (g1 >= 0) {
      remCap[g1]--;
      assigned[ci] = { gi: g1, score: b1, margin: b1 - b2 };
    }
  }

  // 收集已收集项（以及同组内重复出现次数统计）
  const groupHitCount = new Map();
  const collectedRaw = [];
  for (let i = 0; i < nCol; i++) {
    const c = collectedCells[i];
    if (!assigned[i]) continue;
    const { gi, score, margin } = assigned[i];
    groupHitCount.set(gi, (groupHitCount.get(gi) || 0) + 1);
    collectedRaw.push({ cell: c, gi, group: groups[gi], score, margin });
  }

  // 整理输出项：如果某个重图组里有 2 件纪念品且这次只命了 1 个格，标记 ambiguous 交给用户确认；
  // 如果 2 个格都命了同一组（说明两件都收集了），那两件都确定收集到了！
  const emittedDupGroup = new Set();
  const items = [];
  for (const hit of collectedRaw) {
    const { cell, gi, group, score, margin } = hit;
    const hitCnt = groupHitCount.get(gi) || 1;
    const lowConf = score < 0.52 || margin < 0.04;
    const thumb = makePatchThumb(fullCanvas, cell.cx, cell.cy, bestR * 1.15);

    if (group.ids.length > 1 && hitCnt < group.ids.length) {
      if (emittedDupGroup.has(gi)) continue;
      emittedDupGroup.add(gi);
      items.push({
        kind: "ambiguous",
        ids: [...group.ids],
        score,
        margin,
        lowConf,
        thumb,
        cellIdx: cell.idx,
      });
    } else if (group.ids.length > 1 && hitCnt >= group.ids.length) {
      if (emittedDupGroup.has(gi)) continue;
      emittedDupGroup.add(gi);
      for (const id of group.ids) {
        items.push({ kind: "single", id, score, margin, lowConf, thumb, cellIdx: cell.idx });
      }
    } else {
      items.push({
        kind: "single",
        id: group.ids[0],
        score,
        margin,
        lowConf,
        thumb,
        cellIdx: cell.idx,
      });
    }
  }

  const nCells = cells.length;
  const collectedCount = collectedCells.length;
  return {
    totalCells: nCells,
    collectedCount,
    uncollectedCount: nCells - collectedCount,
    gridInfo: { rows: grid.rows, cols: grid.cols, pitch: Math.round(pitch * 10) / 10, satThr: Number(satThr.toFixed(3)) },
    items,
  };
}
