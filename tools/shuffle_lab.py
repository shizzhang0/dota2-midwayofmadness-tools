"""神秘洗牌（杂耍表演 2）离线验证脚本。

用一段真实录像验证：
1. 静止帧自动定位可见的魔术箱顶盖（支持 24/24 全图及部分裁切，适配 1080p / 2K / 16:10）
2. 亮牌多帧投票 + 透视缩放特征分类 4 类奖励：HEART / BOOK / 500 / 150；
   满 24 箱时自动施加 1 / 4 / 12 / 7 数量守恒全局分配
3. 按箱盖区域帧差 p75 自动切分 7 轮洗牌（3 慢 + 4 快）
4. 用「匀速直线对换 + 到位时间同步 + 分量精确最大权匹配」还原每轮置换；
   未配对或低置信度（如与画面外交换、严重遮挡、横幅遮暗）的格子标 `?`

运行（无需污染本机 Python 环境）：
    uv run --with opencv-python-headless --with numpy python tools/shuffle_lab.py <video.mp4> [--out dir]
"""

from __future__ import annotations

import argparse
from collections import Counter
from pathlib import Path
import sys

import cv2
import numpy as np

COLOR_MAP = {
    "HEART": (120, 80, 255),
    "BOOK": (255, 190, 60),
    "500": (0, 215, 255),
    "150": (195, 195, 195),
}


def make_hud_mask(h: int, w: int) -> np.ndarray:
    """粗略屏蔽 Dota 2 左上计分板、底部技能栏和顶部窄回放条（按比例适配 1080p / 2K / 4K）。"""
    m = np.ones((h, w), dtype=np.uint8)
    m[: int(h * 0.43), : int(w * 0.172)] = 0
    m[int(h * 0.82) :, :] = 0
    if h >= 1200:
        m[: int(h * 0.06), :] = 0
    return m


def detect_rest_slots(bgr: np.ndarray, hud_mask: np.ndarray) -> list[tuple[float, float]]:
    """在静止帧上检出所有可见箱盖中心点，按透视行聚类、每行严格按 X 排序。"""
    h, w = bgr.shape[:2]
    scale_len = h / 1080.0
    scale_area = (w * h) / (1920 * 1080)
    hf = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    H, S, V = hf[:, :, 0], hf[:, :, 1], hf[:, :, 2]
    # 放宽 V>=50 以便抓到被半透明「开始」横幅压暗的顶排箱盖
    lid = ((H >= 14) & (H <= 34) & (S >= 30) & (S <= 185) & (V >= 50) & (V <= 235) & (hud_mask > 0)).astype(np.uint8) * 255
    k1 = max(5, int(round(11 * scale_len))) | 1
    k2 = max(7, int(round(15 * scale_len))) | 1
    lid = cv2.morphologyEx(lid, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (k1, k1)))
    lid = cv2.morphologyEx(lid, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (k2, k2)))
    n, _, st, ct = cv2.connectedComponentsWithStats(lid)
    raw = []
    min_a = 1400 * scale_area
    max_a = 22000 * scale_area
    max_bw = int(200 * (w / 1920.0))
    max_bh = int(170 * scale_len)
    for i in range(1, n):
        x, y, bw, bh, area = st[i]
        if min_a <= area <= max_a and bw < max_bw and bh < max_bh:
            # 过滤掉 16:10 全图右侧石阶边缘的反光块（仅在满图宽度下生效）
            if h >= 1200 and x > int(w * 0.90):
                continue
            raw.append((float(ct[i][0]), float(ct[i][1]), int(area)))
    raw.sort(key=lambda t: -t[2])
    dedup = 115.0 * scale_len
    kept: list[tuple[float, float]] = []
    for x, y, _ in raw:
        if all(np.hypot(x - kx, y - ky) >= dedup for kx, ky in kept):
            kept.append((x, y))
    # 先按 Y 排序再聚类分行，最后每行内严格按 X 排序
    kept.sort(key=lambda p: p[1])
    row_tol = 110.0 * scale_len
    rows: list[list[tuple[float, float]]] = []
    for p in kept:
        if not rows or abs(p[1] - rows[-1][0][1]) > row_tol:
            rows.append([p])
        else:
            rows[-1].append(p)
    ordered: list[tuple[float, float]] = []
    for r in rows:
        r.sort(key=lambda p: p[0])
        ordered.extend(r)
    return ordered


def assign_grid_rc(slots: list[tuple[float, float]], h: int) -> list[tuple[int, int]]:
    """按 Y 聚类分行、每行按 X 顺序赋列号（兼容 4×6 全图或部分裁切）。"""
    row_tol = 110.0 * (h / 1080.0)
    rows: list[list[int]] = []
    for idx, (_, y) in enumerate(slots):
        if not rows or abs(y - slots[rows[-1][0]][1]) > row_tol:
            rows.append([idx])
        else:
            rows[-1].append(idx)
    rc: list[tuple[int, int]] = [(0, 0)] * len(slots)
    for r, idxs in enumerate(rows):
        idxs.sort(key=lambda i: slots[i][0])
        if len(idxs) >= 2 and len(idxs) < 6:
            xs = [slots[i][0] for i in idxs]
            pitch = float(np.median([xs[k + 1] - xs[k] for k in range(len(xs) - 1)]))
            for i in idxs:
                rc[i] = (r, int(round((slots[i][0] - xs[0]) / pitch)))
        else:
            for c, i in enumerate(idxs):
                rc[i] = (r, c)
    return rc


def chest_fg(bgr_s: np.ndarray, hud_s: np.ndarray) -> np.ndarray:
    """暖色前景（金棕箱盖 + 暗红箱体），过滤掉沼泽黑底与光之守卫等冷蓝尾迹。"""
    hf = cv2.cvtColor(bgr_s, cv2.COLOR_BGR2HSV)
    H, S, V = hf[:, :, 0], hf[:, :, 1], hf[:, :, 2]
    warm_lid = (H >= 10) & (H <= 36) & (S >= 26) & (V >= 48)
    warm_red = ((H <= 12) | (H >= 162)) & (S >= 65) & (V >= 36)
    return ((warm_lid | warm_red) & (hud_s > 0)).astype(np.float32)


def classify_reveal(
    cap: cv2.VideoCapture,
    fps: float,
    slots: list[tuple[float, float]],
    rc: list[tuple[int, int]],
    w: int,
    h: int,
    t_list: list[float],
) -> list[str]:
    """在亮牌帧上做透视归一化特征提取；满 24 箱时施加 1/4/12/7 全局守恒分配。"""
    sx, sy = w / 1920.0, h / 1080.0
    n_rows = max(r for r, _ in rc) + 1
    frames = []
    for t in t_list:
        cap.set(cv2.CAP_PROP_POS_FRAMES, int(round(t * fps)))
        ok, f = cap.read()
        if ok:
            frames.append(f)
    if not frames:
        raise RuntimeError("无法读取亮牌帧")

    feats = []
    votes_list = []
    for si, (cx, cy) in enumerate(slots):
        r = rc[si][0]
        # 透视缩放：顶排奖励面积约为底排的 45%
        rsc = 0.68 + 0.37 * (r / max(1, n_rows - 1)) if n_rows >= 4 else 1.0
        y0, y1 = max(0, int(cy - 12 * sy * rsc)), min(int(h * 0.82), int(cy + 145 * sy * rsc))
        x0, x1 = max(0, int(cx - 75 * sx * rsc)), min(w, int(cx + 75 * sx * rsc))
        norm = sx * sy * rsc * rsc
        votes: Counter[str] = Counter()
        h_vals, g_vals, b_vals = [], [], []
        for rf in frames:
            hsv = cv2.cvtColor(rf[y0:y1, x0:x1], cv2.COLOR_BGR2HSV)
            H, S, V = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
            heart = int((((H <= 10) | (H >= 165)) & (S > 110) & (V > 115)).sum()) / norm
            gold = int(((H >= 18) & (H <= 34) & (S > 160) & (V > 180)).sum()) / norm
            book = int(((H >= 96) & (H <= 125) & (S > 65) & (V > 80)).sum()) / norm
            h_vals.append(heart)
            g_vals.append(gold)
            b_vals.append(book)
            if heart > 500:
                votes["HEART"] += 1
            elif book > 250 and gold < 1000:
                votes["BOOK"] += 1
            elif gold > 450:
                votes["500"] += 1
            else:
                votes["150"] += 1
        # 用中位数避免单帧英雄走过污染
        feats.append((float(np.median(h_vals)), float(np.median(g_vals)), float(np.median(b_vals))))
        votes_list.append(votes)

    if len(slots) == 24:
        labels = [""] * 24
        hi = max(range(24), key=lambda i: feats[i][0])
        labels[hi] = "HEART"
        rem = [i for i in range(24) if not labels[i]]
        for i in sorted(rem, key=lambda i: feats[i][2], reverse=True)[:4]:
            labels[i] = "BOOK"
        rem = [i for i in range(24) if not labels[i]]
        rem.sort(key=lambda i: feats[i][1], reverse=True)
        for i in rem[:12]:
            labels[i] = "500"
        for i in rem[12:]:
            labels[i] = "150"
        return labels

    return [v.most_common(1)[0][0] for v in votes_list]


def solve_matching(edges: list[tuple[float, int, int]]) -> list[tuple[int, int, float]]:
    """按连通分量做精确最大权匹配（单分量 > 14 节点时退化为贪心）。"""
    edges = sorted([e for e in edges if e[0] > 0], reverse=True)
    adj: dict[int, list[tuple[float, int]]] = {}
    for w, i, j in edges:
        adj.setdefault(i, []).append((w, j))
        adj.setdefault(j, []).append((w, i))
    seen: set[int] = set()
    res: list[tuple[int, int, float]] = []
    for node in sorted(adj):
        if node in seen:
            continue
        comp = []
        stk = [node]
        seen.add(node)
        while stk:
            u = stk.pop()
            comp.append(u)
            for _, v in adj[u]:
                if v not in seen:
                    seen.add(v)
                    stk.append(v)
        cset = set(comp)
        if len(comp) <= 14:
            comp.sort()
            id_m = {v: k for k, v in enumerate(comp)}
            nc = len(comp)
            eadj: list[list[tuple[int, float]]] = [[] for _ in range(nc)]
            for w, i, j in edges:
                if i in cset and j in cset:
                    u, v = id_m[i], id_m[j]
                    if u < v:
                        eadj[u].append((v, w))
                    else:
                        eadj[v].append((u, w))
            memo: dict[int, tuple[float, tuple[tuple[int, int, float], ...]]] = {}

            def dp(mask: int) -> tuple[float, tuple[tuple[int, int, float], ...]]:
                if mask in memo:
                    return memo[mask]
                u = 0
                while u < nc and (mask & (1 << u)):
                    u += 1
                if u == nc:
                    return (0.0, ())
                bw, bp = dp(mask | (1 << u))
                for v, w in eadj[u]:
                    if not (mask & (1 << v)):
                        sw, sp = dp(mask | (1 << u) | (1 << v))
                        if w + sw > bw:
                            bw = w + sw
                            bp = ((comp[u], comp[v], w),) + sp
                memo[mask] = (bw, bp)
                return memo[mask]

            res.extend(dp(0)[1])
        else:
            used: set[int] = set()
            for w, i, j in edges:
                if i in cset and j in cset and i not in used and j not in used:
                    used.add(i)
                    used.add(j)
                    res.append((i, j, w))
    return res


def draw_board(
    f: np.ndarray,
    slots: list[tuple[float, float]],
    owner: list[int],
    rewards: list[str],
    ambig: list[bool],
    label: str,
) -> np.ndarray:
    ann = f.copy()
    h, w = f.shape[:2]
    s_k = w / 1920.0
    for s, (cx_f, cy_f) in enumerate(slots):
        cx, cy = int(round(cx_f)), int(round(cy_f))
        orig = owner[s]
        rew = rewards[orig]
        is_a = ambig[orig]
        col = COLOR_MAP[rew]
        cy_b = max(int(46 * s_k), cy)
        bw, bh1, bh2 = int(52 * s_k), int(22 * s_k), int(10 * s_k)
        cv2.rectangle(ann, (cx - bw, cy_b - bh1), (cx + bw, cy_b + bh2), (18, 14, 24), -1)
        cv2.rectangle(ann, (cx - bw, cy_b - bh1), (cx + bw, cy_b + bh2), (40, 180, 255) if is_a else col, 2)
        tag = f"{rew}#{orig}" + ("?" if is_a else "")
        cv2.putText(ann, tag, (cx - bw + 6, cy_b + 1), cv2.FONT_HERSHEY_SIMPLEX, 0.56 * s_k, col, max(1, int(2 * s_k)))
    cv2.putText(ann, label, (int(w * 0.19), int(h * 0.80)), cv2.FONT_HERSHEY_SIMPLEX, 1.0 * s_k, (0, 255, 255), max(1, int(3 * s_k)))
    return ann


def main() -> int:
    ap = argparse.ArgumentParser(description="神秘洗牌录像离线验证脚本")
    ap.add_argument("video", help="MP4/WEBM 录像路径")
    ap.add_argument("--out", default="", help="输出标注图目录（可选）")
    ap.add_argument("--start", type=float, default=5.60, help="洗牌前静止起始秒数")
    ap.add_argument("--end", type=float, default=16.50, help="洗牌结束扫描秒数")
    ap.add_argument("--ref", type=float, default=17.50, help="定位静止箱盖参考帧秒数")
    ap.add_argument("--reveal", default="0.5,1.2,2.0,2.8,3.5", help="亮牌采样秒数（逗号分隔）")
    args = ap.parse_args()

    cap = cv2.VideoCapture(args.video)
    if not cap.isOpened():
        print(f"打开视频失败: {args.video}", file=sys.stderr)
        return 1
    fps = cap.get(cv2.CAP_PROP_FPS) or 60.0
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    n_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    print(f"视频: {w}x{h} @ {fps:.2f}fps, {n_frames / fps:.2f}s")

    hud_mask = make_hud_mask(h, w)
    ref_idx = min(n_frames - 1, int(round(args.ref * fps)))
    cap.set(cv2.CAP_PROP_POS_FRAMES, ref_idx)
    ok, f_ref = cap.read()
    if not ok:
        print("读取参考静止帧失败", file=sys.stderr)
        return 1
    slots = detect_rest_slots(f_ref, hud_mask)
    rc = assign_grid_rc(slots, h)
    n_slots = len(slots)
    print(f"检测到静止箱位: {n_slots}（满图应为 24）")
    if n_slots < 24:
        print("  提示：画面未包含全部 24 个箱子，与画面外交换的边界格会被标记 `?`。")

    t_rev = [float(x) for x in args.reveal.split(",") if x.strip()]
    rewards = classify_reveal(cap, fps, slots, rc, w, h, t_rev)
    print("亮牌识别:", [f"S{i}{rc[i]}={rewards[i]}" for i in range(n_slots)])

    nbrs = []
    for i in range(n_slots):
        for j in range(i + 1, n_slots):
            dr = abs(rc[i][0] - rc[j][0])
            dc = abs(rc[i][1] - rc[j][1])
            if max(dr, dc) == 1:
                nbrs.append((i, j, dr + dc == 2))

    # 降采样到 640 宽（2K 下顶排更稳）、约 30fps 进行轮次切分与对换评分
    sw = 640 if w >= 2200 else 480
    sh = int(round(h * (sw / w)))
    sc = sw / w
    hud_s = cv2.resize(hud_mask, (sw, sh), interpolation=cv2.INTER_NEAREST)
    step = max(1, int(round(fps / 30.0)))
    i0 = int(round(args.start * fps))
    i1 = min(n_frames - 1, int(round(args.end * fps)))

    cap.set(cv2.CAP_PROP_POS_FRAMES, i0)
    fgs, grays, ts = [], [], []
    for fi in range(i0, i1 + 1):
        ok, f = cap.read()
        if not ok:
            break
        if (fi - i0) % step == 0:
            sm = cv2.resize(f, (sw, sh))
            fgs.append(chest_fg(sm, hud_s))
            grays.append(cv2.cvtColor(sm, cv2.COLOR_BGR2GRAY).astype(np.float32))
            ts.append(fi / fps)
    dt = step / fps

    # 仅在箱盖窗口内算帧差 p75，免疫英雄蓝烟干扰
    rx = max(6, int(round(36 * sc)))
    ry = max(5, int(round(28 * sc)))
    slot_diffs = np.zeros((len(grays), n_slots), dtype=np.float32)
    for k in range(1, len(grays)):
        gd = np.abs(grays[k] - grays[k - 1])
        for s, (cx, cy) in enumerate(slots):
            px, py = int(round(cx * sc)), int(round(cy * sc))
            slot_diffs[k, s] = float(gd[max(0, py - ry) : min(sh, py + ry + 1), max(0, px - rx) : min(sw, px + rx + 1)].mean())

    p75 = np.percentile(slot_diffs, 75, axis=1)
    act = p75 > 1.5
    rounds = []
    st, gap = None, 0
    max_gap = max(2, int(round(0.17 / dt)))
    min_len = max(4, int(round(0.25 / dt)))
    for k, v in enumerate(act):
        if v:
            if st is None:
                st = k
            gap = 0
        elif st is not None:
            gap += 1
            if gap > max_gap:
                end_k = k - gap
                if end_k - st >= min_len:
                    rounds.append((max(0, st - 1), min(len(grays) - 1, end_k + 1)))
                st, gap = None, 0
    if st is not None:
        end_k = len(act) - 1 - gap
        if end_k - st >= min_len:
            rounds.append((max(0, st - 1), min(len(grays) - 1, end_k + 1)))

    print(f"\n自动切分轮数: {len(rounds)}")
    owner = list(range(n_slots))
    ambig = [False] * n_slots
    full_board = n_slots == 24
    min_occ = 0.25 if full_board else 0.48
    bias = 0.20 if full_board else -0.45

    for ri, (a, b) in enumerate(rounds):
        g_start = grays[a]
        dep: list[int | None] = [None] * n_slots
        arr: list[int | None] = [None] * n_slots
        moving = []
        move_thr = 16.0 if full_board else 22.0
        for s, (cx, cy) in enumerate(slots):
            px, py = int(round(cx * sc)), int(round(cy * sc))
            base = g_start[max(0, py - ry) : min(sh, py + ry + 1), max(0, px - rx) : min(sw, px + rx + 1)]
            series = np.array(
                [float(np.abs(grays[k][max(0, py - ry) : min(sh, py + ry + 1), max(0, px - rx) : min(sw, px + rx + 1)] - base).mean()) for k in range(a, b + 1)]
            )
            if series.max() > move_thr:
                moving.append(s)
                d_k = int(np.argmax(series > 7.0))
                hi = np.where(series > 11.0 if full_board else series > 14.0)[0]
                a_k = int(hi[-1]) + 1 if len(hi) else len(series) - 1
                dep[s] = a + d_k
                arr[s] = min(b, a + a_k)
        mov_set = set(moving)

        still_mask = np.ones((sh, sw), dtype=np.float32)
        srx, sry = max(12, int(round(75 * sc))), max(12, int(round(82 * sc)))
        for s, (cx, cy) in enumerate(slots):
            if s not in mov_set:
                px, py = int(round(cx * sc)), int(round((cy + 22 * h / 1080.0) * sc))
                still_mask[max(0, py - sry) : min(sh, py + sry + 1), max(0, px - srx) : min(sw, px + srx + 1)] = 0.0

        prx, pry = max(6, int(round(34 * sc))), max(6, int(round(30 * sc)))
        cand = []
        info = {}
        for i, j, is_diag in nbrs:
            if i not in mov_set or j not in mov_set:
                continue
            t_d = min(dep[i], dep[j])
            t_a = max(arr[i], arr[j])
            arr_gap = abs(arr[i] - arr[j]) * dt
            if t_a - t_d < 4:
                continue
            ax, ay = slots[i][0], slots[i][1] + (12 + 5 * rc[i][0]) * (h / 1080.0)
            bx, by = slots[j][0], slots[j][1] + (12 + 5 * rc[j][0]) * (h / 1080.0)
            best_sc = 0.0
            for da in (-2, 0, 2):
                ta2 = t_a + da
                if ta2 <= t_d + 3 or ta2 > b + 2:
                    continue
                vals = []
                for k in range(max(a, t_d), min(b, ta2) + 1):
                    u = (k - t_d) / (ta2 - t_d)
                    if u < 0.14 or u > 0.86:
                        continue
                    fgk = fgs[k]
                    for px_f, py_f in ((ax + (bx - ax) * u, ay + (by - ay) * u), (bx + (ax - bx) * u, by + (ay - by) * u)):
                        ix, iy = int(round(px_f * sc)), int(round(py_f * sc))
                        if 0 <= ix < sw and 0 <= iy < sh and still_mask[iy, ix] == 0.0:
                            continue
                        x0, x1 = max(0, ix - prx), min(sw, ix + prx + 1)
                        y0, y1 = max(0, iy - pry), min(sh, iy + pry + 1)
                        if x1 > x0 and y1 > y0:
                            vals.append(float(fgk[y0:y1, x0:x1].mean()))
                if vals:
                    best_sc = max(best_sc, float(np.mean(vals)))
            adj = best_sc - 0.55 * arr_gap
            if best_sc >= min_occ:
                cand.append((adj + bias, i, j))
                info[(i, j)] = (best_sc, arr_gap, is_diag)
                info[(j, i)] = info[(i, j)]

        chosen = solve_matching(cand)
        used = set()
        print(f"[R{ri + 1} {ts[a]:5.2f}–{ts[b]:5.2f}s] moving={len(moving)}/{n_slots} matched_pairs={len(chosen)}")
        for i, j, _ in sorted(chosen):
            used.add(i)
            used.add(j)
            sc_v, ag, is_d = info[(i, j)]
            owner[i], owner[j] = owner[j], owner[i]
            print(f"  S{i:2d}{rc[i]} <-> S{j:2d}{rc[j]} {'DIAG' if is_d else 'ORTH'} occ={sc_v:.3f} arrGap={ag:.2f}s")
            if sc_v < 0.35 or ag > 0.15:
                ambig[owner[i]] = True
                ambig[owner[j]] = True
        unpaired = [s for s in moving if s not in used]
        if unpaired:
            print(f"  未配对（可能出框交换/遮挡）: {unpaired}")
            for s in unpaired:
                ambig[owner[s]] = True

    print("\n最终结果:")
    for s in range(n_slots):
        o = owner[s]
        print(f"  S{s:2d}{rc[s]}: {rewards[o]:5s} (#{o}){' ?' if ambig[o] else ''}")

    if args.out:
        out_dir = Path(args.out)
        out_dir.mkdir(parents=True, exist_ok=True)
        out_path = out_dir / "shuffle_final.jpg"
        cv2.imwrite(str(out_path), draw_board(f_ref, slots, owner, rewards, ambig, "FINAL"), [int(cv2.IMWRITE_JPEG_QUALITY), 92])
        print(f"已输出标注图: {out_path}")

    cap.release()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
