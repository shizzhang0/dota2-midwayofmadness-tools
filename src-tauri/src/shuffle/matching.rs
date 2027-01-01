//! 连通分量分支定界精确最大权匹配与单轮匀速直线对换求解。

use std::collections::{HashMap, HashSet};

use super::vision::median_f32;

pub(super) type MatchEdge = (usize, usize, f32);

struct BnbCtx<'a> {
    nc: usize,
    comp: &'a [usize],
    eadj: &'a [Vec<(f32, usize)>],
    max_w: &'a [f32],
    best_w: f32,
    best_p: Vec<MatchEdge>,
    cur_p: Vec<MatchEdge>,
    visited: usize,
}

impl<'a> BnbCtx<'a> {
    fn dfs(&mut self, mask: u32, cur_w: f32) {
        self.visited += 1;
        if self.visited > 200_000 {
            return;
        }
        let mut ub = 0.0f32;
        let mut first_u = None;
        for u in 0..self.nc {
            if (mask & (1u32 << u)) == 0 {
                if first_u.is_none() {
                    first_u = Some(u);
                }
                ub += self.max_w[u];
            }
        }
        let Some(u) = first_u else {
            if cur_w > self.best_w {
                self.best_w = cur_w;
                self.best_p = self.cur_p.clone();
            }
            return;
        };
        if cur_w + 0.5 * ub <= self.best_w + 1e-6 {
            return;
        }
        let m1 = mask | (1u32 << u);
        for &(w, v) in &self.eadj[u] {
            if (m1 & (1u32 << v)) == 0 {
                self.cur_p.push((self.comp[u], self.comp[v], w));
                self.dfs(m1 | (1u32 << v), cur_w + w);
                self.cur_p.pop();
            }
        }
        self.dfs(m1, cur_w);
    }
}

/// 按连通分量用分支定界求精确最大权匹配（支持满 24 箱单连通分量，不再在 >14 节点时退化为贪心）
pub(super) fn solve_matching(edges: &[(f32, usize, usize)]) -> Vec<MatchEdge> {
    let mut pos: Vec<(f32, usize, usize)> = edges.iter().copied().filter(|e| e.0 > 0.0).collect();
    pos.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut adj: HashMap<usize, Vec<(f32, usize)>> = HashMap::new();
    for &(w, i, j) in &pos {
        adj.entry(i).or_default().push((w, j));
        adj.entry(j).or_default().push((w, i));
    }
    let mut nodes: Vec<usize> = adj.keys().copied().collect();
    nodes.sort_unstable();
    let mut seen: HashSet<usize> = HashSet::new();
    let mut res = Vec::new();

    for start in nodes {
        if !seen.insert(start) {
            continue;
        }
        let mut comp = Vec::new();
        let mut stk = vec![start];
        while let Some(u) = stk.pop() {
            comp.push(u);
            if let Some(ns) = adj.get(&u) {
                for &(_, v) in ns {
                    if seen.insert(v) {
                        stk.push(v);
                    }
                }
            }
        }
        comp.sort_unstable();
        let nc = comp.len();
        let id_m: HashMap<usize, usize> = comp.iter().enumerate().map(|(k, &v)| (v, k)).collect();

        let mut g_used = 0u32;
        let mut g_w = 0.0f32;
        let mut g_p = Vec::new();
        let mut eadj: Vec<Vec<(f32, usize)>> = vec![Vec::new(); nc];
        let mut max_w = vec![0.0f32; nc];
        for &(w, i, j) in &pos {
            if let (Some(&u), Some(&v)) = (id_m.get(&i), id_m.get(&j)) {
                eadj[u].push((w, v));
                eadj[v].push((w, u));
                max_w[u] = max_w[u].max(w);
                max_w[v] = max_w[v].max(w);
                if nc <= 32 && (g_used & ((1u32 << u) | (1u32 << v))) == 0 {
                    g_used |= (1u32 << u) | (1u32 << v);
                    g_w += w;
                    g_p.push((i, j, w));
                }
            }
        }
        if nc > 32 {
            let mut used = HashSet::new();
            for &(w, i, j) in &pos {
                if id_m.contains_key(&i) && id_m.contains_key(&j) && !used.contains(&i) && !used.contains(&j) {
                    used.insert(i);
                    used.insert(j);
                    res.push((i, j, w));
                }
            }
            continue;
        }
        for list in &mut eadj {
            list.sort_by(|a, b| b.0.total_cmp(&a.0));
        }
        let mut ctx = BnbCtx {
            nc,
            comp: &comp,
            eadj: &eadj,
            max_w: &max_w,
            best_w: g_w,
            best_p: g_p,
            cur_p: Vec::with_capacity(nc / 2),
            visited: 0,
        };
        ctx.dfs(0, 0.0);
        res.extend(ctx.best_p);
    }
    res
}

pub(super) struct BoardCtx<'a> {
    pub w: usize,
    pub h: usize,
    pub pitch: f32,
    pub slots: &'a [(f32, f32)],
    pub rc: &'a [(usize, usize)],
    pub nbrs: &'a [(usize, usize)],
}

/// 用相邻同列距中位数估计箱子尺度，使检测/掩码窗口自动适配 16:9 / 16:10 / 21:9 与不同分辨率
pub(super) fn median_col_pitch(slots: &[(f32, f32)], rc: &[(usize, usize)], fallback_w: usize) -> f32 {
    let mut dxs = Vec::new();
    for i in 0..slots.len() {
        for j in (i + 1)..slots.len() {
            if rc[i].0 == rc[j].0 && rc[i].1.abs_diff(rc[j].1) == 1 {
                dxs.push((slots[i].0 - slots[j].0).abs());
            }
        }
    }
    if dxs.is_empty() {
        (fallback_w as f32 * 0.117).max(40.0)
    } else {
        median_f32(&mut dxs).max(30.0)
    }
}

pub(super) fn patch_mean_diff(a: &[f32], b: &[f32], dims: (usize, usize), center: (f32, f32), rad: (usize, usize)) -> f32 {
    let (w, h) = dims;
    let (cx, cy) = center;
    let (rx, ry) = rad;
    let px = cx.round() as isize;
    let py = cy.round() as isize;
    let x0 = (px - rx as isize).max(0) as usize;
    let x1 = (px + rx as isize).min(w as isize - 1).max(0) as usize;
    let y0 = (py - ry as isize).max(0) as usize;
    let y1 = (py + ry as isize).min(h as isize - 1).max(0) as usize;
    let mut sum = 0.0f32;
    let mut cnt = 0usize;
    for y in y0..=y1 {
        let row = y * w;
        for x in x0..=x1 {
            sum += (a[row + x] - b[row + x]).abs();
            cnt += 1;
        }
    }
    if cnt > 0 { sum / cnt as f32 } else { 0.0 }
}

pub(super) fn solve_round(
    fgs: &[Vec<u8>],
    grays: &[Vec<f32>],
    dt_s: f32,
    board: &BoardCtx<'_>,
    owner: &mut [usize],
    ambig: &mut [bool],
) -> (usize, usize) {
    let BoardCtx { w, h, pitch, slots, rc, nbrs } = *board;
    let n = slots.len();
    let len = grays.len();
    if len < 4 || n == 0 {
        return (0, 0);
    }
    let full_board = n == 24;
    let rx = (pitch * 0.12).round().max(6.0) as usize;
    let ry = (pitch * 0.095).round().max(5.0) as usize;
    let move_thr = if full_board { 16.0 } else { 22.0 };
    let arr_thr = if full_board { 11.0 } else { 14.0 };
    let g_start = &grays[0];
    let g_end = &grays[len - 1];

    let mut dep = vec![0usize; n];
    let mut arr = vec![0usize; n];
    let mut moving = Vec::new();
    let mut mov_set = HashSet::new();
    let mut slot_stats: Vec<(usize, f32, Vec<f32>, Vec<f32>)> = Vec::with_capacity(n);

    for (s, &(cx, cy)) in slots.iter().enumerate() {
        // 若某格在倒数第 2/3 帧已完全静止，却在最后 1 帧静默尾帧被鼠标指针或英雄踩入扰动，
        // 则该格改用倒数第 2 帧作为轮末参考帧并忽略最后 1 帧扰动，避免误判到位时刻或把静止格误判为移动格。
        let tail_disturbed = len >= 3
            && patch_mean_diff(g_end, &grays[len - 2], (w, h), (cx, cy), (rx, ry)) > arr_thr
            && patch_mean_diff(&grays[len - 2], &grays[len - 3], (w, h), (cx, cy), (rx, ry)) < 4.0;
        let g_end_s = if tail_disturbed { &grays[len - 2] } else { g_end };
        let mut mx = 0.0f32;
        let mut first_d = None;
        let mut last_a = None;
        let mut ser_start = Vec::with_capacity(len);
        let mut ser_end = Vec::with_capacity(len);
        for (k, gk) in grays.iter().enumerate() {
            // 离位时刻相对轮初 `g_start` 度量，到位时刻相对轮末 `g_end_s` 度量：
            // 交换后落入的新箱子朝向/受光可能与原箱不同，若用 `g_start` 判到位会导致差值持续 > arr_thr，
            // 产生 ~0.4s 的假 arr_gap 与大量误标 `?`。
            let skip_tail = tail_disturbed && k + 1 == len;
            let ds = if skip_tail { 0.0 } else { patch_mean_diff(gk, g_start, (w, h), (cx, cy), (rx, ry)) };
            let de = if skip_tail { 0.0 } else { patch_mean_diff(gk, g_end_s, (w, h), (cx, cy), (rx, ry)) };
            ser_start.push(ds);
            ser_end.push(de);
            mx = mx.max(ds).max(de);
            if first_d.is_none() && ds > 7.0 {
                first_d = Some(k);
            }
            if de > arr_thr {
                last_a = Some(k);
            }
        }
        if mx > move_thr {
            moving.push(s);
            mov_set.insert(s);
            dep[s] = first_d.unwrap_or(0);
            arr[s] = (last_a.unwrap_or(len - 1) + 1).min(len - 1);
        } else {
            slot_stats.push((s, mx, ser_start, ser_end));
        }
    }

    if full_board && moving.len() < 20 {
        slot_stats.sort_by(|a, b| b.1.total_cmp(&a.1));
        for (s, mx, ser_start, ser_end) in slot_stats {
            if moving.len() >= 20 || mx <= 9.0 {
                break;
            }
            let d_thr = (mx * 0.45).min(7.0);
            let a_thr = (mx * 0.60).min(arr_thr);
            let first_d = ser_start.iter().position(|&d| d > d_thr).unwrap_or(0);
            let last_a = ser_end.iter().rposition(|&d| d > a_thr).unwrap_or(len - 1);
            moving.push(s);
            mov_set.insert(s);
            dep[s] = first_d;
            arr[s] = (last_a + 1).min(len - 1);
        }
    }

    let mut still = vec![1u8; w * h];
    let srx = (pitch * 0.25).round().max(12.0) as isize;
    let sry = (pitch * 0.27).round().max(12.0) as isize;
    for (s, &(cx, cy)) in slots.iter().enumerate() {
        if mov_set.contains(&s) {
            continue;
        }
        let px = cx.round() as isize;
        let py = (cy + pitch * 0.11).round() as isize;
        let x0 = (px - srx).max(0) as usize;
        let x1 = (px + srx).min(w as isize - 1).max(0) as usize;
        let y0 = (py - sry).max(0) as usize;
        let y1 = (py + sry).min(h as isize - 1).max(0) as usize;
        for y in y0..=y1 {
            let row = y * w;
            for x in x0..=x1 {
                still[row + x] = 0;
            }
        }
    }

    let prx = (pitch * 0.11).round().max(6.0) as isize;
    let pry = (pitch * 0.105).round().max(6.0) as isize;
    let min_occ = if full_board { 0.25 } else { 0.48 };
    let bias = if full_board { 0.20 } else { -0.45 };

    let mut cand = Vec::new();
    let mut info: HashMap<(usize, usize), (f32, f32)> = HashMap::new();

    for &(i, j) in nbrs {
        if !mov_set.contains(&i) || !mov_set.contains(&j) {
            continue;
        }
        let td = dep[i].min(dep[j]);
        let ta = arr[i].max(arr[j]);
        let arr_gap = arr[i].abs_diff(arr[j]) as f32 * dt_s;
        if ta < td + 4 {
            continue;
        }
        let ax = slots[i].0;
        let ay = slots[i].1 + (0.06 + 0.025 * rc[i].0 as f32) * pitch;
        let bx = slots[j].0;
        let by = slots[j].1 + (0.06 + 0.025 * rc[j].0 as f32) * pitch;

        let mut best_sc = 0.0f32;
        let da_list: [isize; 3] = if ta - td <= 18 { [-1, 0, 1] } else { [-2, 0, 2] };
        for da in da_list {
            let ta2 = ta as isize + da;
            if ta2 <= td as isize + 3 || ta2 > len as isize + 1 {
                continue;
            }
            let span = (ta2 - td as isize) as f32;
            let k_end = (ta2 as usize).min(len - 1);
            let mut sum = 0.0f32;
            let mut cnt = 0usize;
            for (k, fgk) in fgs.iter().enumerate().take(k_end + 1).skip(td) {
                let u = (k - td) as f32 / span;
                if !(0.14..=0.86).contains(&u) {
                    continue;
                }
                for (px_f, py_f) in [
                    (ax + (bx - ax) * u, ay + (by - ay) * u),
                    (bx + (ax - bx) * u, by + (ay - by) * u),
                ] {
                    let ix = px_f.round() as isize;
                    let iy = py_f.round() as isize;
                    if ix >= 0 && iy >= 0 && (ix as usize) < w && (iy as usize) < h && still[iy as usize * w + ix as usize] == 0 {
                        continue;
                    }
                    let x0 = (ix - prx).max(0) as usize;
                    let x1 = (ix + prx).min(w as isize - 1).max(0) as usize;
                    let y0 = (iy - pry).max(0) as usize;
                    let y1 = (iy + pry).min(h as isize - 1).max(0) as usize;
                    let mut psum = 0u32;
                    let mut pcnt = 0u32;
                    for y in y0..=y1 {
                        let row = y * w;
                        for x in x0..=x1 {
                            psum += fgk[row + x] as u32;
                            pcnt += 1;
                        }
                    }
                    if pcnt > 0 {
                        sum += psum as f32 / pcnt as f32;
                        cnt += 1;
                    }
                }
            }
            if cnt > 0 {
                best_sc = best_sc.max(sum / cnt as f32);
            }
        }
        let adj = best_sc - 0.55 * arr_gap;
        if best_sc >= min_occ {
            cand.push((adj + bias, i, j));
            info.insert((i, j), (best_sc, arr_gap));
            info.insert((j, i), (best_sc, arr_gap));
        }
    }

    let chosen = solve_matching(&cand);
    let n_pairs = chosen.len();
    let mut used = HashSet::new();
    let low_occ = if full_board { 0.30 } else { 0.35 };
    for (i, j, _) in chosen {
        used.insert(i);
        used.insert(j);
        owner.swap(i, j);
        if let Some(&(sc, ag)) = info.get(&(i, j))
            && (sc < low_occ || (ag > 0.15 && sc < 0.45) || ag > 0.22)
        {
            ambig[owner[i]] = true;
            ambig[owner[j]] = true;
        }
    }
    let n_mov = moving.len();
    for s in moving {
        // 满 24 箱每轮严格只有 10 对（20 箱）移动；若已配齐 10 对，多出的 1–2 格通常是被英雄擦过的静止箱，不必误标 `?`
        if !used.contains(&s) && (!full_board || n_pairs < 10) {
            ambig[owner[s]] = true;
        }
    }
    (n_mov, n_pairs)
}
