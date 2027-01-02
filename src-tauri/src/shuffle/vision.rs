//! HUD 屏蔽掩码、二值形态学、静止箱盖检测、4×6 透视补全与亮牌奖励分类。

use super::Reward;
use super::capture::Frame;
use crate::log::Level;
use crate::logf;

pub(super) fn make_hud_mask(w: usize, h: usize) -> Vec<u8> {
    let mut m = vec![1u8; w * h];
    let left_x = (w as f32 * 0.172) as usize;
    let left_y = (h as f32 * 0.43) as usize;
    for y in 0..left_y.min(h) {
        for x in 0..left_x.min(w) {
            m[y * w + x] = 0;
        }
    }
    // 左侧计分板下半边延伸到 ~52% 高度，仅屏蔽最左 14% 避开底排 (3,0)（位于 ~15.3%, 54.5%）
    let left_lo_x = (w as f32 * 0.14) as usize;
    let left_lo_y = (h as f32 * 0.53) as usize;
    for y in left_y.min(h)..left_lo_y.min(h) {
        for x in 0..left_lo_x.min(w) {
            m[y * w + x] = 0;
        }
    }
    let bot_y = (h as f32 * 0.70) as usize;
    for y in bot_y.min(h)..h {
        for x in 0..w {
            m[y * w + x] = 0;
        }
    }
    // 顶部细条（回放条 / 计分顶栏）
    let top_y = (h as f32 * 0.06) as usize;
    for y in 0..top_y.min(h) {
        for x in 0..w {
            m[y * w + x] = 0;
        }
    }
    m
}

fn morph_rect(src: &[u8], w: usize, h: usize, r: usize, dilate: bool) -> Vec<u8> {
    let mut tmp = vec![0u8; w * h];
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let x0 = x.saturating_sub(r);
            let x1 = (x + r).min(w - 1);
            let mut hit = if dilate { 0u8 } else { 1u8 };
            for xx in x0..=x1 {
                let v = src[row + xx];
                if dilate && v != 0 {
                    hit = 1;
                    break;
                }
                if !dilate && v == 0 {
                    hit = 0;
                    break;
                }
            }
            tmp[row + x] = hit;
        }
    }
    let mut out = vec![0u8; w * h];
    for y in 0..h {
        let y0 = y.saturating_sub(r);
        let y1 = (y + r).min(h - 1);
        for x in 0..w {
            let mut hit = if dilate { 0u8 } else { 1u8 };
            for yy in y0..=y1 {
                let v = tmp[yy * w + x];
                if dilate && v != 0 {
                    hit = 1;
                    break;
                }
                if !dilate && v == 0 {
                    hit = 0;
                    break;
                }
            }
            out[y * w + x] = hit;
        }
    }
    out
}

fn morph_close(src: &[u8], w: usize, h: usize, r: usize) -> Vec<u8> {
    let d = morph_rect(src, w, h, r, true);
    morph_rect(&d, w, h, r, false)
}

fn morph_open(src: &[u8], w: usize, h: usize, r: usize) -> Vec<u8> {
    let e = morph_rect(src, w, h, r, false);
    morph_rect(&e, w, h, r, true)
}

#[derive(Clone, Debug)]
struct Blob {
    cx: f32,
    cy: f32,
    bw: usize,
    bh: usize,
    area: usize,
}

fn connected_components(mask: &[u8], w: usize, h: usize) -> Vec<Blob> {
    let mut vis = vec![0u8; w * h];
    let mut out = Vec::new();
    let mut stack = Vec::new();
    for sy in 0..h {
        for sx in 0..w {
            let sidx = sy * w + sx;
            if mask[sidx] == 0 || vis[sidx] != 0 {
                continue;
            }
            vis[sidx] = 1;
            stack.push((sx, sy));
            let (mut min_x, mut max_x, mut min_y, mut max_y) = (sx, sx, sy, sy);
            let (mut sum_x, mut sum_y, mut area) = (0f64, 0f64, 0usize);
            while let Some((x, y)) = stack.pop() {
                area += 1;
                sum_x += x as f64;
                sum_y += y as f64;
                if x < min_x {
                    min_x = x;
                }
                if x > max_x {
                    max_x = x;
                }
                if y < min_y {
                    min_y = y;
                }
                if y > max_y {
                    max_y = y;
                }
                if x > 0 {
                    let ni = y * w + (x - 1);
                    if mask[ni] != 0 && vis[ni] == 0 {
                        vis[ni] = 1;
                        stack.push((x - 1, y));
                    }
                }
                if x + 1 < w {
                    let ni = y * w + (x + 1);
                    if mask[ni] != 0 && vis[ni] == 0 {
                        vis[ni] = 1;
                        stack.push((x + 1, y));
                    }
                }
                if y > 0 {
                    let ni = (y - 1) * w + x;
                    if mask[ni] != 0 && vis[ni] == 0 {
                        vis[ni] = 1;
                        stack.push((x, y - 1));
                    }
                }
                if y + 1 < h {
                    let ni = (y + 1) * w + x;
                    if mask[ni] != 0 && vis[ni] == 0 {
                        vis[ni] = 1;
                        stack.push((x, y + 1));
                    }
                }
            }
            out.push(Blob {
                cx: (sum_x / area as f64) as f32,
                cy: (sum_y / area as f64) as f32,
                bw: max_x - min_x + 1,
                bh: max_y - min_y + 1,
                area,
            });
        }
    }
    out
}

pub(super) fn median_f32(vals: &mut [f32]) -> f32 {
    vals.sort_by(|a, b| a.total_cmp(b));
    vals[vals.len() / 2]
}

fn percentile_f32(vals: &mut [f32], num: usize, den: usize) -> f32 {
    vals.sort_by(|a, b| a.total_cmp(b));
    let idx = ((vals.len().saturating_sub(1)) * num) / den.max(1);
    vals[idx.min(vals.len() - 1)]
}

/// 属性书蓝像素时序聚合：`0.5 * (p50 + p65)`。
/// 相比单纯 `p80`，既能保留原地 360° 旋转蓝书及前半段受「要牢记……」横幅压暗的顶排蓝书信号，
/// 又能过滤中途走上小金币底座停留 1–2 秒（<=35% 帧）的蓝色英雄（如凯、冰女）产生的假蓝尖峰。
pub(super) fn book_reveal_score(vals: &mut [f32]) -> f32 {
    if vals.is_empty() {
        return 0.0;
    }
    vals.sort_by(|a, b| a.total_cmp(b));
    let p50 = vals[vals.len() / 2];
    let idx65 = ((vals.len().saturating_sub(1)) * 13) / 20;
    let p65 = vals[idx65.min(vals.len() - 1)];
    0.5 * (p50 + p65)
}

pub(super) fn detect_rest_slots(hsv: &[(u8, u8, u8)], w: usize, h: usize, hud: &[u8]) -> Vec<(f32, f32)> {
    // Dota 2 为 Hor+ 视场（垂直 FOV 固定），箱盖在屏幕上的线性/面积尺度均按高度 `h` 缩放，兼容 16:9 / 16:10 / 21:9
    let scale_len = h as f32 / 1080.0;
    let scale_area = scale_len * scale_len;
    let mut raw_mask = vec![0u8; w * h];
    for (idx, &(hh, s, v)) in hsv.iter().enumerate() {
        if hud[idx] == 0 {
            continue;
        }
        // 放宽 V >= 48 以便抓到被半透明「开始」横幅压暗的顶排箱盖
        if (13..=34).contains(&hh) && (28..=185).contains(&s) && (48..=235).contains(&v) {
            raw_mask[idx] = 1;
        }
    }
    let m1 = morph_close(&raw_mask, w, h, 1);
    let m2 = morph_open(&m1, w, h, 1);
    let mut blobs = connected_components(&m2, w, h);
    let min_a = 1000.0 * scale_area;
    let max_a = 24000.0 * scale_area;
    let max_bw = 200.0 * scale_len;
    let max_bh = 170.0 * scale_len;
    let right_cut = (w as f32 * 0.87) as usize;
    // 底排箱盖中心恒在 ~54.5% 高度，屏蔽 >63% 的底栏/施法条/装饰金块，防止冒出第 5 假行挤掉顶排缺口补全
    let bot_lid_cut = h as f32 * 0.63;
    blobs.retain(|b| {
        (b.area as f32) >= min_a
            && (b.area as f32) <= max_a
            && (b.bw as f32) < max_bw
            && (b.bh as f32) < max_bh
            && (b.cx as usize) < right_cut
            && b.cy < bot_lid_cut
    });
    blobs.sort_by_key(|a| std::cmp::Reverse(a.area));

    let dedup = 115.0 * scale_len;
    let mut kept: Vec<(f32, f32)> = Vec::new();
    for b in blobs {
        if kept.iter().all(|&(kx, ky)| (b.cx - kx).hypot(b.cy - ky) >= dedup) {
            kept.push((b.cx, b.cy));
        }
    }
    // 按 Y 分行，每行严格按 X 排序
    kept.sort_by(|a, b| a.1.total_cmp(&b.1));
    let row_tol = 95.0 * scale_len;
    let mut rows: Vec<Vec<(f32, f32)>> = Vec::new();
    for p in kept {
        if let Some(last) = rows.last_mut()
            && (p.1 - last[0].1).abs() <= row_tol
        {
            last.push(p);
        } else {
            rows.push(vec![p]);
        }
    }
    for r in &mut rows {
        r.sort_by(|a, b| a.0.total_cmp(&b.0));
    }
    complete_4x6_grid(rows)
}

/// 若已检出完整 4 行且至少 1 行满 6 箱，用透视中轴与行间距线性拟合补全被英雄遮挡的缺口，
/// 保证稳定锁定 4×6 = 24 箱并触发全局守恒分配。
/// 若夹杂零星假行（如 `rows=[5,6,6,6,1]`）或某行多检出 1 个干扰块（`len=7`），先裁掉杂行再按 6 列格点吸附。
pub(super) fn complete_4x6_grid(mut rows: Vec<Vec<(f32, f32)>>) -> Vec<(f32, f32)> {
    if rows.len() > 4 {
        let mut idx: Vec<usize> = (0..rows.len()).collect();
        idx.sort_by(|&a, &b| rows[b].len().cmp(&rows[a].len()).then(a.cmp(&b)));
        idx.truncate(4);
        idx.sort_unstable();
        rows = idx.into_iter().map(|i| std::mem::take(&mut rows[i])).collect();
    }
    if rows.len() == 4 {
        let full: Vec<(f32, f32)> = rows
            .iter()
            .filter(|r| r.len() == 6)
            .map(|r| {
                let mut ys: Vec<f32> = r.iter().map(|p| p.1).collect();
                let ry = median_f32(&mut ys);
                let pitch = (r[5].0 - r[0].0) / 5.0;
                (ry, pitch)
            })
            .collect();
        let mut centers: Vec<f32> = rows
            .iter()
            .filter(|r| r.len() == 6)
            .map(|r| (r[0].0 + r[5].0) * 0.5)
            .collect();
        if !full.is_empty() {
            let x_center = median_f32(&mut centers);
            let (slope, intercept) = if full.len() >= 2 {
                let n = full.len() as f32;
                let my = full.iter().map(|&(y, _)| y).sum::<f32>() / n;
                let mp = full.iter().map(|&(_, p)| p).sum::<f32>() / n;
                let num: f32 = full.iter().map(|&(y, p)| (y - my) * (p - mp)).sum();
                let den: f32 = full.iter().map(|&(y, _)| (y - my) * (y - my)).sum();
                if den > 1e-3 {
                    let s = num / den;
                    (s, mp - s * my)
                } else {
                    (0.0, mp)
                }
            } else {
                (0.0, full[0].1)
            };
            let mut out = Vec::with_capacity(24);
            for r in rows {
                if r.len() == 6 {
                    out.extend(r);
                } else {
                    let mut ys: Vec<f32> = r.iter().map(|p| p.1).collect();
                    let ry = median_f32(&mut ys);
                    let pitch = (slope * ry + intercept).max(1.0);
                    for c in 0..6 {
                        let ex = x_center + (c as f32 - 2.5) * pitch;
                        if let Some(&hit) = r
                            .iter()
                            .filter(|p| (p.0 - ex).abs() <= 0.35 * pitch)
                            .min_by(|a, b| (a.0 - ex).abs().total_cmp(&(b.0 - ex).abs()))
                        {
                            out.push(hit);
                        } else {
                            out.push((ex, ry));
                        }
                    }
                }
            }
            return out;
        }
    }
    rows.into_iter().flatten().collect()
}

/// 统计暗红箱体像素（按 Hor+ 垂直高度平方归一化到 `h = 400` 基准，兼容 16:10 / 16:9 / 21:9）：
/// 实测亮牌期 690~1640（红英雄阵容可达 3500~5100），落箱与静止箱期 6400~15600。
pub(super) fn whole_board_red(hsv: &[(u8, u8, u8)], h: usize, hud: &[u8]) -> f32 {
    let mut red = 0u32;
    for (idx, &(hh, s, v)) in hsv.iter().enumerate() {
        if hud[idx] == 0 {
            continue;
        }
        if (hh <= 12 || hh >= 162) && s >= 65 && v >= 36 {
            red += 1;
        }
    }
    let scale_h = (h as f32 / 400.0).max(1e-2);
    red as f32 / (scale_h * scale_h)
}

/// 逐格校验每个候选箱盖正下方是否存在暗红箱体：
/// 亮牌期的木质底座与箱盖色相相近、容易被 `detect_rest_slots` 误检为 24 格，但底座下方是漆黑水面
/// （全 6 段实测中位数 `0.000..0.006`，命中率 `<= 10%`）；真实落箱后每个箱盖正下方都有暗红箱体
/// （全 6 段实测中位数 `0.052..0.158`，命中率 `57%..100%`）。即便是影魔/电炎绝手等全红阵容也只能
/// 盖住 1–3 格，中位数与半数格校验可彻底免疫红英雄导致的亮牌期误锁箱。
pub(super) fn has_chest_bodies(hsv: &[(u8, u8, u8)], w: usize, h: usize, hud: &[u8], slots: &[(f32, f32)]) -> (bool, f32, usize) {
    if slots.len() < 8 {
        return (false, 0.0, 0);
    }
    let scale_len = h as f32 / 1080.0;
    let dx = (22.0 * scale_len).round().max(4.0) as isize;
    let dy0 = (22.0 * scale_len).round().max(4.0) as isize;
    let dy1 = (88.0 * scale_len).round().max(10.0) as isize;
    let wi = w as isize;
    let hi = h as isize;
    let half_w = w as f32 * 0.5;

    let mut ratios = Vec::with_capacity(slots.len());
    let mut hits = 0usize;
    for &(cx, cy) in slots {
        let bx = cx + (half_w - cx) * 0.035;
        let ix = bx.round() as isize;
        let iy = cy.round() as isize;
        let x0 = (ix - dx).max(0) as usize;
        let x1 = (ix + dx).min(wi) as usize;
        let y0 = (iy + dy0).max(0).min(hi) as usize;
        let y1 = (iy + dy1).max(0).min(hi) as usize;
        if x1 <= x0 || y1 <= y0 {
            ratios.push(0.0);
            continue;
        }
        let mut red = 0u32;
        let mut total = 0u32;
        for y in y0..y1 {
            let row = y * w;
            for x in x0..x1 {
                total += 1;
                if hud[row + x] == 0 {
                    continue;
                }
                let (hh, ss, vv) = hsv[row + x];
                if (hh <= 12 || hh >= 162) && ss >= 65 && vv >= 36 {
                    red += 1;
                }
            }
        }
        let r = if total > 0 { red as f32 / total as f32 } else { 0.0 };
        if r >= 0.04 {
            hits += 1;
        }
        ratios.push(r);
    }
    let med = median_f32(&mut ratios);
    (med >= 0.025 && hits * 2 >= slots.len(), med, hits)
}

pub(super) fn assign_grid_rc(slots: &[(f32, f32)], h: usize) -> Vec<(usize, usize)> {
    let row_tol = 95.0 * (h as f32 / 1080.0);
    let mut rows: Vec<Vec<usize>> = Vec::new();
    for (i, &(_, y)) in slots.iter().enumerate() {
        if let Some(last) = rows.last_mut()
            && (y - slots[last[0]].1).abs() <= row_tol
        {
            last.push(i);
        } else {
            rows.push(vec![i]);
        }
    }
    let mut rc = vec![(0usize, 0usize); slots.len()];
    for (r, mut idxs) in rows.into_iter().enumerate() {
        idxs.sort_by(|&a, &b| slots[a].0.total_cmp(&slots[b].0));
        if idxs.len() >= 2 && idxs.len() < 6 {
            let xs: Vec<f32> = idxs.iter().map(|&i| slots[i].0).collect();
            let mut diffs: Vec<f32> = xs.windows(2).map(|w| w[1] - w[0]).collect();
            diffs.sort_by(|a, b| a.total_cmp(b));
            let pitch = diffs[diffs.len() / 2].max(1.0);
            let x0 = xs[0];
            for i in idxs {
                let c = ((slots[i].0 - x0) / pitch).round().max(0.0) as usize;
                rc[i] = (r, c);
            }
        } else {
            for (c, i) in idxs.into_iter().enumerate() {
                rc[i] = (r, c);
            }
        }
    }
    rc
}

/// 粗判当前画面是不是「亮牌阶段」（规则底座 + 奖励亮斑 >= 12 个）
pub(super) fn looks_like_reveal(hsv: &[(u8, u8, u8)], w: usize, h: usize, hud: &[u8]) -> bool {
    let scale_len = h as f32 / 1080.0;
    let scale_area = scale_len * scale_len;
    let mut mask = vec![0u8; w * h];
    for (idx, &(_, s, v)) in hsv.iter().enumerate() {
        if hud[idx] == 0 {
            continue;
        }
        if v > 125 || (s > 120 && v > 80) {
            mask[idx] = 1;
        }
    }
    let m = morph_open(&morph_close(&mask, w, h, 2), w, h, 2);
    let blobs = connected_components(&m, w, h);
    let min_a = 1200.0 * scale_area;
    let max_a = 28000.0 * scale_area;
    let count = blobs
        .iter()
        .filter(|b| (b.area as f32) >= min_a && (b.area as f32) <= max_a && b.bw < w / 6 && b.bh < h / 4)
        .count();
    count >= 12
}

pub(super) fn classify_reveal(frames: &[Frame], slots: &[(f32, f32)], rc: &[(usize, usize)], col_pitch: f32) -> (Vec<Reward>, usize) {
    if frames.is_empty() || slots.is_empty() {
        return (vec![Reward::Gold150; slots.len()], 0);
    }
    let w = frames[0].w as f32;
    let h = frames[0].h as f32;
    let n_rows = rc.iter().map(|&(r, _)| r).max().unwrap_or(0) + 1;
    let ns = slots.len();

    let mut rois = Vec::with_capacity(ns);
    for (si, &(cx, cy)) in slots.iter().enumerate() {
        let r = rc[si].0;
        let rsc = if n_rows >= 4 {
            0.72 + 0.34 * (r as f32 / (n_rows - 1).max(1) as f32)
        } else {
            1.0
        };
        let p = col_pitch * rsc;
        let bx = cx + (w * 0.5 - cx) * 0.055;
        let x0 = (bx - 0.24 * p).max(0.0) as usize;
        let x1 = (bx + 0.24 * p).min(w) as usize;
        let ty0 = (cy - 0.02 * p).max(0.0) as usize;
        let ty1 = (cy + 0.30 * p).min(h * 0.82) as usize;
        let by0 = (cy + (0.26 - 0.04 * r as f32) * col_pitch).max(0.0) as usize;
        let by1 = (cy + (0.44 - 0.03 * r as f32) * col_pitch).min(h * 0.82) as usize;
        let tarea = ((x1.saturating_sub(x0)) * (ty1.saturating_sub(ty0))).max(1) as f32;
        let barea = ((x1.saturating_sub(x0)) * (by1.saturating_sub(by0))).max(1) as f32;
        rois.push((x0, x1, ty0, ty1, by0, by1, tarea, barea));
    }

    type RevealFeat = (f32, f32, f32);
    let mut per_frame: Vec<(usize, Vec<RevealFeat>)> = Vec::with_capacity(frames.len());
    for rf in frames {
        let mut f_feats = Vec::with_capacity(ns);
        let mut g_hits = 0usize;
        for &(x0, x1, ty0, ty1, by0, by1, tarea, barea) in &rois {
            let (mut heart, mut gold, mut book) = (0u32, 0u32, 0u32);
            for y in ty0..ty1 {
                for x in x0..x1 {
                    let (hh, ss, vv) = rf.hsv_at(x, y);
                    if (hh <= 10 || hh >= 165) && ss > 110 && vv > 115 {
                        heart += 1;
                    } else if (18..=34).contains(&hh) && ss > 160 && vv > 180 {
                        gold += 1;
                    }
                }
            }
            for y in by0..by1 {
                for x in x0..x1 {
                    let (hh, ss, vv) = rf.hsv_at(x, y);
                    if (98..=124).contains(&hh) && ss >= 75 && vv >= 65 {
                        book += 1;
                    }
                }
            }
            let hf = heart as f32 / tarea;
            let gf = gold as f32 / tarea;
            let bf = book as f32 / barea;
            if gf > 0.042 {
                g_hits += 1;
            }
            f_feats.push((hf, gf, bf));
        }
        per_frame.push((g_hits, f_feats));
    }

    let peak_hits = per_frame.iter().map(|&(g, _)| g).max().unwrap_or(0);
    let min_hits = (peak_hits / 2).max(1);
    let valid: Vec<&Vec<(f32, f32, f32)>> = if peak_hits > 0 {
        per_frame
            .iter()
            .filter(|&&(g, _)| g >= min_hits)
            .map(|(_, v)| v)
            .collect()
    } else {
        per_frame.iter().map(|(_, v)| v).collect()
    };
    logf!(
        Level::Info,
        "[shuffle] 亮牌有效帧: {}/{}（peak_gold={peak_hits}）",
        valid.len(),
        frames.len()
    );

    let mut feats: Vec<(f32, f32, f32)> = Vec::with_capacity(ns);
    let mut direct: Vec<Reward> = Vec::with_capacity(ns);
    for si in 0..ns {
        let mut hv: Vec<f32> = valid.iter().map(|v| v[si].0).collect();
        let mut gv: Vec<f32> = valid.iter().map(|v| v[si].1).collect();
        let mut bv: Vec<f32> = valid.iter().map(|v| v[si].2).collect();
        let hf = median_f32(&mut hv);
        let gf = percentile_f32(&mut gv, 3, 4);
        let bf = book_reveal_score(&mut bv);
        feats.push((hf, gf, bf));
        direct.push(if hf > 0.055 {
            Reward::Heart
        } else if bf > 0.028 && gf < 0.055 {
            Reward::Book
        } else if gf > 0.042 {
            Reward::Gold500
        } else {
            Reward::Gold150
        });
    }

    if slots.len() == 24 {
        return (assign_rewards_conserved(&feats), peak_hits);
    }
    (direct, peak_hits)
}

/// 满 24 箱时按游戏固定 1 红心 + 4 属性书分配，其余 19 箱按金色面积比直接切分 500 与 150。
/// 红心与属性书均优先排除 `gf > 0.055` 的大金币格，防止红/蓝英雄站在 500 金币格上抢占红心或属性书位。
pub(super) fn assign_rewards_conserved(feats: &[(f32, f32, f32)]) -> Vec<Reward> {
    let n = feats.len();
    let mut out = vec![None; n];
    let heart_idx = (0..n)
        .filter(|&i| feats[i].1 <= 0.055)
        .max_by(|&a, &b| feats[a].0.total_cmp(&feats[b].0))
        .or_else(|| (0..n).max_by(|&a, &b| feats[a].0.total_cmp(&feats[b].0)));
    if let Some(hi) = heart_idx {
        out[hi] = Some(Reward::Heart);
    }
    let mut rem_non_gold: Vec<usize> = (0..n)
        .filter(|&i| out[i].is_none() && feats[i].1 <= 0.055)
        .collect();
    let mut rem_gold: Vec<usize> = (0..n)
        .filter(|&i| out[i].is_none() && feats[i].1 > 0.055)
        .collect();
    rem_non_gold.sort_by(|&a, &b| feats[b].2.total_cmp(&feats[a].2));
    rem_gold.sort_by(|&a, &b| feats[b].2.total_cmp(&feats[a].2));
    for i in rem_non_gold.into_iter().chain(rem_gold).take(4) {
        out[i] = Some(Reward::Book);
    }
    for i in 0..n {
        if out[i].is_none() {
            out[i] = Some(if feats[i].1 > 0.042 {
                Reward::Gold500
            } else {
                Reward::Gold150
            });
        }
    }
    out.into_iter().map(|r| r.unwrap_or(Reward::Gold150)).collect()
}
