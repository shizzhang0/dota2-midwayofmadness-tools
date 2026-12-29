//! 神秘洗牌（杂耍表演 2）实时抓屏与箱子追踪状态机。
//!
//! 拆分为三个子模块：
//! - `capture`：Windows GDI 抓屏、HSV 转换与 `WDA_EXCLUDEFROMCAPTURE` 抓屏隔离
//! - `vision`：HUD 掩码、形态学、静止箱盖 4×6 透视补全与亮牌奖励分类
//! - `matching`：分支定界精确最大权匹配与单轮匀速直线对换求解

mod capture;
mod matching;
mod vision;

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use self::capture::{CaptureExcludeGuard, Frame, capture_dota_frame, set_overlay_capture_excluded};
use self::matching::{BoardCtx, median_col_pitch, patch_mean_diff, solve_round};
use self::vision::{assign_grid_rc, classify_reveal, detect_rest_slots, looks_like_reveal, make_hud_mask, whole_board_red};
use crate::log::Level;
use crate::logf;

/// 追踪采样间隔（~30fps）
const TRACK_INTERVAL: Duration = Duration::from_millis(33);
/// 等待亮牌/落箱时的轮询间隔（~10fps，省 CPU）
const WATCH_INTERVAL: Duration = Duration::from_millis(100);
/// 等待亮牌超时：防止在非洗牌关卡误点「洗牌」后无限期后台抓屏且隐藏装备面板
const WAIT_REVEAL_TIMEOUT: Duration = Duration::from_secs(180);
/// 最多保存多少帧亮牌帧（覆盖提前进入/镜头推移到落箱前的完整亮牌窗口，锁箱后立刻释放）
const MAX_REVEAL_FRAMES: usize = 32;
/// 单轮缓冲上限（防异常卡死无限吃内存）
const MAX_ROUND_FRAMES: usize = 90;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Idle,
    WaitingReveal,
    Revealing,
    WaitingDrop,
    Tracking,
    Done,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Reward {
    Heart,
    Book,
    Gold500,
    Gold150,
}

#[derive(Serialize, Clone, Debug)]
pub struct SlotView {
    /// 相对客户区的归一化坐标 `0.0..=1.0`
    pub x: f32,
    pub y: f32,
    pub row: usize,
    pub col: usize,
    pub reward: Reward,
    pub orig: usize,
    pub ambig: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct ShuffleState {
    pub phase: Phase,
    pub round: usize,
    pub total_rounds: usize,
    pub total_slots: usize,
    pub message: String,
    pub slots: Vec<SlotView>,
}

impl Default for ShuffleState {
    fn default() -> Self {
        Self {
            phase: Phase::Idle,
            round: 0,
            total_rounds: 7,
            total_slots: 0,
            message: String::new(),
            slots: Vec::new(),
        }
    }
}

static STATE: Mutex<Option<ShuffleState>> = Mutex::new(None);
static RUNNING: AtomicBool = AtomicBool::new(false);
/// 每次 start/reset/stop 递增，让旧线程立刻退出
pub(super) static RUN_GEN: AtomicU64 = AtomicU64::new(0);

fn publish(app: &AppHandle, st: ShuffleState) {
    if let Ok(mut g) = STATE.lock() {
        *g = Some(st.clone());
    }
    let _ = app.emit("shuffle-state", &st);
}

/// 只有当前 epoch 仍是最新时才发事件，防止点击「关闭」后旧线程回写覆盖成旧状态
fn publish_epoch(app: &AppHandle, epoch: u64, st: ShuffleState) {
    if RUN_GEN.load(Ordering::SeqCst) != epoch {
        return;
    }
    publish(app, st);
}

#[tauri::command]
pub fn shuffle_status() -> ShuffleState {
    STATE.lock().ok().and_then(|g| g.clone()).unwrap_or_default()
}

#[tauri::command]
pub fn shuffle_stop(app: AppHandle) {
    RUN_GEN.fetch_add(1, Ordering::SeqCst);
    RUNNING.store(false, Ordering::SeqCst);
    let _ = set_overlay_capture_excluded(&app, false);
    logf!(Level::Info, "[shuffle] 已停止");
    publish(&app, ShuffleState::default());
}

#[tauri::command]
pub fn shuffle_start(app: AppHandle) {
    let epoch = RUN_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    RUNNING.store(true, Ordering::SeqCst);
    let (mid, hero) = crate::gsi::latest_match_ctx();
    if !mid.is_empty() || !hero.is_empty() {
        logf!(Level::Info, "[shuffle] 启动监控（epoch={epoch}, match={mid}, hero={hero}）");
    } else {
        logf!(Level::Info, "[shuffle] 启动监控（epoch={epoch}）");
    }
    let app_c = app.clone();
    std::thread::spawn(move || {
        run_loop(app_c, epoch);
    });
}

fn build_views(
    slots: &[(f32, f32)],
    rc: &[(usize, usize)],
    owner: &[usize],
    rewards: &[Reward],
    ambig: &[bool],
    w: usize,
    h: usize,
) -> Vec<SlotView> {
    slots
        .iter()
        .enumerate()
        .map(|(s, &(cx, cy))| {
            let o = owner[s];
            SlotView {
                x: cx / w as f32,
                y: cy / h as f32,
                row: rc[s].0,
                col: rc[s].1,
                reward: rewards[o],
                orig: o,
                ambig: ambig[o],
            }
        })
        .collect()
}

fn run_loop(app: AppHandle, epoch: u64) {
    let alive = || RUN_GEN.load(Ordering::SeqCst) == epoch && RUNNING.load(Ordering::SeqCst);
    let capture_guard = CaptureExcludeGuard::acquire(&app, epoch);
    let live_tags = capture_guard.active;
    let wait_started_at = Instant::now();

    publish_epoch(
        &app,
        epoch,
        ShuffleState {
            phase: Phase::WaitingReveal,
            message: "等待神秘洗牌亮牌…（无边框窗口切回 Dota 2）".into(),
            ..Default::default()
        },
    );

    let mut hud: Vec<u8> = Vec::new();
    let (mut fw, mut fh) = (0usize, 0usize);
    let mut phase = Phase::WaitingReveal;
    let mut reveal_frames: Vec<Frame> = Vec::new();
    let mut reveal_started_at = Instant::now();
    let mut reveal_settle_ticks = 0usize;
    let mut reveal_min_red = 0.0f32;
    let mut last_reveal_cap = Instant::now() - Duration::from_secs(10);
    let mut drop_saw_motion = false;
    let mut drop_entered_at = Instant::now();
    let mut drop_low_red_ticks = 0usize;
    let mut best_drop_slots: Vec<(f32, f32)> = Vec::new();
    let mut prev_gray: Option<Vec<f32>> = None;
    let mut quiet_ticks = 0usize;

    // Tracking state
    let mut slots: Vec<(f32, f32)> = Vec::new();
    let mut rc: Vec<(usize, usize)> = Vec::new();
    let mut nbrs: Vec<(usize, usize)> = Vec::new();
    let mut col_pitch = 75.0f32;
    let mut owner: Vec<usize> = Vec::new();
    let mut rewards: Vec<Reward> = Vec::new();
    let mut ambig: Vec<bool> = Vec::new();
    let mut round = 0usize;
    let mut in_round = false;
    let mut round_quiet_since: Option<Instant> = None;
    let mut round_quiet_frames = 0usize;
    let mut total_quiet_since: Option<Instant> = None;
    let mut round_fgs: Vec<Vec<u8>> = Vec::new();
    let mut round_grays: Vec<Vec<f32>> = Vec::new();
    let mut round_start_t = Instant::now();
    let mut round_last_t = Instant::now();

    while alive() {
        if phase == Phase::WaitingReveal && wait_started_at.elapsed() >= WAIT_REVEAL_TIMEOUT {
            RUNNING.store(false, Ordering::SeqCst);
            logf!(Level::Info, "[shuffle] 等待亮牌超时（{}s），自动停止并恢复面板", WAIT_REVEAL_TIMEOUT.as_secs());
            publish_epoch(&app, epoch, ShuffleState::default());
            break;
        }

        let sleep_dur = if matches!(phase, Phase::WaitingDrop | Phase::Tracking) {
            TRACK_INTERVAL
        } else {
            WATCH_INTERVAL
        };
        let tick = Instant::now();

        let Some(frame) = capture_dota_frame() else {
            std::thread::sleep(WATCH_INTERVAL);
            continue;
        };

        if frame.w != fw || frame.h != fh {
            fw = frame.w;
            fh = frame.h;
            hud = make_hud_mask(fw, fh);
            prev_gray = None;
        }

        let gray = frame.to_gray();
        let mean_diff = prev_gray
            .as_ref()
            .filter(|pg| pg.len() == gray.len())
            .map(|pg| {
                let mut sum = 0.0f32;
                let mut cnt = 0usize;
                for y in (fh / 10)..(fh * 8 / 10) {
                    let row = y * fw;
                    for x in (fw / 6)..(fw * 9 / 10) {
                        sum += (gray[row + x] - pg[row + x]).abs();
                        cnt += 1;
                    }
                }
                if cnt > 0 { sum / cnt as f32 } else { 0.0 }
            })
            .unwrap_or(0.0);

        match phase {
            Phase::WaitingReveal => {
                let red = whole_board_red(&frame, &hud);
                if mean_diff < 9.5 && red < 4500.0 && looks_like_reveal(&frame, &hud) {
                    reveal_settle_ticks += 1;
                    if reveal_settle_ticks >= 2 {
                        phase = Phase::Revealing;
                        reveal_started_at = Instant::now();
                        reveal_min_red = red;
                        reveal_frames.clear();
                        reveal_frames.push(frame);
                        last_reveal_cap = Instant::now();
                        drop_saw_motion = false;
                        logf!(Level::Info, "[shuffle] 检测到亮牌（red={red:.0}, md={mean_diff:.1}），开始多帧采样");
                        publish_epoch(
                            &app,
                            epoch,
                            ShuffleState {
                                phase: Phase::Revealing,
                                message: "识别亮牌中…尽量别让英雄站上顶排".into(),
                                ..Default::default()
                            },
                        );
                    }
                } else {
                    reveal_settle_ticks = 0;
                }
            }
            Phase::Revealing => {
                let red = whole_board_red(&frame, &hud);
                if red < reveal_min_red {
                    reveal_min_red = red;
                }
                let drop_red_thr = (reveal_min_red + 2800.0).max(4800.0);
                let sample_red_cap = (reveal_min_red + 2000.0).max(4000.0);
                let elapsed_rev = reveal_started_at.elapsed();
                if red >= drop_red_thr {
                    phase = Phase::WaitingDrop;
                    drop_saw_motion = true;
                    drop_entered_at = Instant::now();
                    drop_low_red_ticks = 0;
                    best_drop_slots.clear();
                    quiet_ticks = 0;
                    if reveal_frames.len() >= 6 {
                        reveal_frames.truncate(reveal_frames.len() - 2);
                    } else if reveal_frames.len() >= 4 {
                        reveal_frames.pop();
                    }
                    logf!(
                        Level::Info,
                        "[shuffle] 检测到落箱（red={red:.0}, base={reveal_min_red:.0}, 已采 {} 帧亮牌，耗时 {:.1}s）",
                        reveal_frames.len(),
                        elapsed_rev.as_secs_f32()
                    );
                    publish_epoch(
                        &app,
                        epoch,
                        ShuffleState {
                            phase: Phase::WaitingDrop,
                            message: format!("已采 {} 帧亮牌，等待箱子落位…", reveal_frames.len()),
                            ..Default::default()
                        },
                    );
                } else if reveal_frames.len() < MAX_REVEAL_FRAMES
                    && last_reveal_cap.elapsed() >= Duration::from_millis(280)
                    && red < sample_red_cap
                    && mean_diff < 10.0
                {
                    last_reveal_cap = Instant::now();
                    reveal_frames.push(frame);
                }
            }
            Phase::WaitingDrop => {
                let red = whole_board_red(&frame, &hud);
                if red < 4500.0 {
                    drop_low_red_ticks += 1;
                } else {
                    drop_low_red_ticks = 0;
                }
                if drop_low_red_ticks >= 12 || drop_entered_at.elapsed() >= Duration::from_secs(4) {
                    logf!(
                        Level::Info,
                        "[shuffle] 落箱误触发（red={red:.0}, low_ticks={drop_low_red_ticks}, waited={:.1}s），退回重新采样亮牌",
                        drop_entered_at.elapsed().as_secs_f32()
                    );
                    phase = Phase::Revealing;
                    reveal_started_at = Instant::now();
                    reveal_min_red = red;
                    reveal_frames.clear();
                    last_reveal_cap = Instant::now() - Duration::from_secs(1);
                    drop_saw_motion = false;
                    drop_low_red_ticks = 0;
                    best_drop_slots.clear();
                    quiet_ticks = 0;
                    publish_epoch(
                        &app,
                        epoch,
                        ShuffleState {
                            phase: Phase::Revealing,
                            message: "识别亮牌中…尽量别让英雄站上顶排".into(),
                            ..Default::default()
                        },
                    );
                } else if mean_diff > 5.0 || red < 4800.0 {
                    if red >= 4800.0 {
                        drop_saw_motion = true;
                    }
                    best_drop_slots.clear();
                    quiet_ticks = 0;
                } else if drop_saw_motion && red >= 5000.0 && mean_diff < 3.6 {
                    quiet_ticks += 1;
                    let det = detect_rest_slots(&frame, &hud);
                    if det.len() <= 24 && det.len() > best_drop_slots.len() {
                        best_drop_slots = det;
                    }
                    if (best_drop_slots.len() == 24 && quiet_ticks >= 2)
                        || (quiet_ticks >= 10 && best_drop_slots.len() >= 12)
                    {
                        slots = std::mem::take(&mut best_drop_slots);
                        rc = assign_grid_rc(&slots, fh);
                        col_pitch = median_col_pitch(&slots, &rc, fw);
                        nbrs.clear();
                        for i in 0..slots.len() {
                            for j in (i + 1)..slots.len() {
                                let dr = rc[i].0.abs_diff(rc[j].0);
                                let dc = rc[i].1.abs_diff(rc[j].1);
                                if dr.max(dc) == 1 {
                                    nbrs.push((i, j));
                                }
                            }
                        }
                        rewards = classify_reveal(&reveal_frames, &slots, &rc, col_pitch);
                        let n_heart = rewards.iter().filter(|&&r| r == Reward::Heart).count();
                        let n_book = rewards.iter().filter(|&&r| r == Reward::Book).count();
                        let n_500 = rewards.iter().filter(|&&r| r == Reward::Gold500).count();
                        let n_150 = rewards.iter().filter(|&&r| r == Reward::Gold150).count();
                        reveal_frames.clear();
                        owner = (0..slots.len()).collect();
                        ambig = vec![false; slots.len()];
                        round = 0;
                        in_round = false;
                        round_quiet_since = None;
                        round_quiet_frames = 0;
                        total_quiet_since = None;
                        phase = Phase::Tracking;
                        let warn = if slots.len() < 24 {
                            format!("仅见 {}/24 箱，洗牌中…", slots.len())
                        } else if live_tags {
                            "已锁定 24 箱，洗牌追踪中…".into()
                        } else {
                            "已锁定 24 箱，洗牌追踪中（完成后显示标签）".into()
                        };
                        logf!(
                            Level::Info,
                            "[shuffle] 锁定 {} 箱（♥{n_heart} 书{n_book} 500×{n_500} 150×{n_150}, pitch={col_pitch:.1}, red={red:.0}, md={mean_diff:.1}），进入洗牌追踪",
                            slots.len()
                        );
                        let cur_slots = if live_tags {
                            build_views(&slots, &rc, &owner, &rewards, &ambig, fw, fh)
                        } else {
                            Vec::new()
                        };
                        publish_epoch(
                            &app,
                            epoch,
                            ShuffleState {
                                phase: Phase::Tracking,
                                round: 0,
                                total_rounds: 7,
                                total_slots: slots.len(),
                                message: warn,
                                slots: cur_slots,
                            },
                        );
                    }
                } else {
                    quiet_ticks = 0;
                }
            }
            Phase::Tracking => {
                if let Some(pg) = &prev_gray {
                    let rx = (col_pitch * 0.12).round().max(6.0) as usize;
                    let ry = (col_pitch * 0.095).round().max(5.0) as usize;
                    let mut ds: Vec<f32> = slots
                        .iter()
                        .map(|&(cx, cy)| patch_mean_diff(&gray, pg, (fw, fh), (cx, cy), (rx, ry)))
                        .collect();
                    ds.sort_by(|a, b| a.total_cmp(b));
                    let p75 = ds[(ds.len() * 3 / 4).min(ds.len() - 1)];

                    let active_thr = if in_round { 2.0 } else { 6.0 };
                    if p75 > active_thr {
                        total_quiet_since = None;
                        round_quiet_since = None;
                        round_quiet_frames = 0;
                        if !in_round {
                            in_round = true;
                            round_fgs.clear();
                            round_grays.clear();
                            round_start_t = Instant::now();
                            round_grays.push(pg.clone());
                            round_fgs.push(frame.to_chest_fg(&hud));
                        }
                        if round_grays.len() < MAX_ROUND_FRAMES {
                            round_grays.push(gray.clone());
                            round_fgs.push(frame.to_chest_fg(&hud));
                            round_last_t = Instant::now();
                        }
                    } else if in_round {
                        let q_since = *round_quiet_since.get_or_insert_with(Instant::now);
                        round_quiet_frames += 1;
                        if round_grays.len() < MAX_ROUND_FRAMES {
                            round_grays.push(gray.clone());
                            round_fgs.push(frame.to_chest_fg(&hud));
                        }
                        if q_since.elapsed() >= Duration::from_millis(150) {
                            if round_quiet_frames > 1 && round_grays.len() > round_quiet_frames + 2 {
                                let trim = round_quiet_frames - 1;
                                round_grays.truncate(round_grays.len() - trim);
                                round_fgs.truncate(round_fgs.len() - trim);
                            }
                            let dur = round_last_t.saturating_duration_since(round_start_t);
                            if dur >= Duration::from_millis(250) && round_grays.len() >= 6 {
                                let dt_s = (dur.as_secs_f32() / round_grays.len().max(1) as f32).clamp(0.015, 0.08);
                                let board = BoardCtx { w: fw, h: fh, pitch: col_pitch, slots: &slots, rc: &rc, nbrs: &nbrs };
                                let (n_mov, n_pairs) = solve_round(&round_fgs, &round_grays, dt_s, &board, &mut owner, &mut ambig);
                                round += 1;
                                let n_amb = ambig.iter().filter(|&&a| a).count();
                                logf!(
                                    Level::Info,
                                    "[shuffle] 第 {round}/7 轮结算（{} 帧, {:.2}s, dt={:.3}s, mov={n_mov}, pairs={n_pairs}, ?={n_amb}）",
                                    round_grays.len(),
                                    dur.as_secs_f32(),
                                    dt_s
                                );
                                if round < 7 {
                                    let cur_slots = if live_tags {
                                        build_views(&slots, &rc, &owner, &rewards, &ambig, fw, fh)
                                    } else {
                                        Vec::new()
                                    };
                                    publish_epoch(
                                        &app,
                                        epoch,
                                        ShuffleState {
                                            phase: Phase::Tracking,
                                            round,
                                            total_rounds: 7,
                                            total_slots: slots.len(),
                                            message: format!("洗牌中 · 第 {round} / 7 轮"),
                                            slots: cur_slots,
                                        },
                                    );
                                }
                            }
                            round_fgs.clear();
                            round_grays.clear();
                            in_round = false;
                            round_quiet_since = None;
                            round_quiet_frames = 0;

                            if round >= 7 {
                                RUNNING.store(false, Ordering::SeqCst);
                                logf!(Level::Info, "[shuffle] 7 轮完成，结果已定格");
                                publish_epoch(
                                    &app,
                                    epoch,
                                    ShuffleState {
                                        phase: Phase::Done,
                                        round,
                                        total_rounds: 7,
                                        total_slots: slots.len(),
                                        message: "洗牌完成，结果已定格".into(),
                                        slots: build_views(&slots, &rc, &owner, &rewards, &ambig, fw, fh),
                                    },
                                );
                                break;
                            }
                        }
                    } else if round >= 1 {
                        let tq = *total_quiet_since.get_or_insert_with(Instant::now);
                        if tq.elapsed() >= Duration::from_millis(3500) {
                            RUNNING.store(false, Ordering::SeqCst);
                            publish_epoch(
                                &app,
                                epoch,
                                ShuffleState {
                                    phase: Phase::Done,
                                    round,
                                    total_rounds: 7,
                                    total_slots: slots.len(),
                                    message: format!("已定格（{round} 轮）"),
                                    slots: build_views(&slots, &rc, &owner, &rewards, &ambig, fw, fh),
                                },
                            );
                            break;
                        }
                    }
                }
            }
            Phase::Idle | Phase::Done => break,
        }

        prev_gray = Some(gray);
        let used = tick.elapsed();
        if used < sleep_dur {
            std::thread::sleep(sleep_dur - used);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::capture::bgr_to_hsv;
    use super::matching::solve_matching;
    use super::vision::{assign_rewards_conserved, complete_4x6_grid};
    use super::Reward;

    #[test]
    fn bgr_hsv_matches_expected_colors() {
        let (h_r, s_r, v_r) = bgr_to_hsv(20, 20, 240);
        assert!(h_r <= 5 || h_r >= 175);
        assert!(s_r > 200 && v_r > 220);
        let (h_b, s_b, _) = bgr_to_hsv(220, 120, 30);
        assert!((95..=120).contains(&h_b) && s_b > 180);
    }

    #[test]
    fn conserved_rewards_assigns_1_heart_4_books_and_splits_gold() {
        let mut feats = vec![(0.0, 0.01, 0.0); 24];
        feats[5] = (0.18, 0.0, 0.0);
        for i in [0, 3, 12, 20] {
            feats[i] = (0.0, 0.017, 0.11);
        }
        for i in [1, 2, 4, 6, 7, 8, 9, 10, 11, 13, 14] {
            feats[i] = (0.0, 0.085, 0.0);
        }
        feats[1] = (0.0, 0.088, 0.14);
        let res = assign_rewards_conserved(&feats);
        assert_eq!(res.iter().filter(|&&r| r == Reward::Heart).count(), 1);
        assert_eq!(res.iter().filter(|&&r| r == Reward::Book).count(), 4);
        assert_eq!(res.iter().filter(|&&r| r == Reward::Gold500).count(), 11);
        assert_eq!(res.iter().filter(|&&r| r == Reward::Gold150).count(), 8);
        assert_eq!(res[5], Reward::Heart);
        assert_eq!(res[1], Reward::Gold500);
        assert_eq!(res[0], Reward::Book);
    }

    #[test]
    fn matching_picks_optimal_disjoint_pairs() {
        let edges = vec![(0.5, 0, 1), (0.6, 1, 2), (0.5, 2, 3)];
        let got = solve_matching(&edges);
        let total: f32 = got.iter().map(|e| e.2).sum();
        assert_eq!(got.len(), 2);
        assert!((total - 1.0).abs() < 1e-5);
    }

    #[test]
    fn matching_solves_16_node_component_exactly() {
        let mut edges = Vec::new();
        for i in 0..15 {
            let w = if i % 2 == 0 { 0.55 } else { 0.60 };
            edges.push((w, i, i + 1));
        }
        let got = solve_matching(&edges);
        let total: f32 = got.iter().map(|e| e.2).sum();
        assert_eq!(got.len(), 8);
        assert!((total - 4.40).abs() < 1e-4);
    }

    #[test]
    fn complete_4x6_grid_fills_occluded_top_row() {
        let rows = vec![
            vec![(164.0, 51.0), (288.0, 51.0), (475.0, 51.0)],
            vec![(146.0, 95.0), (218.0, 94.0), (286.0, 93.0), (354.0, 94.0), (427.0, 91.0), (493.0, 95.0)],
            vec![(126.0, 148.0), (204.0, 149.0), (282.0, 150.0), (356.0, 151.0), (436.0, 148.0), (513.0, 149.0)],
            vec![(98.0, 219.0), (187.0, 220.0), (278.0, 220.0), (362.0, 221.0), (451.0, 217.0), (541.0, 217.0)],
        ];
        let got = complete_4x6_grid(rows);
        assert_eq!(got.len(), 24);
        assert!((got[0].0 - 164.0).abs() < 1e-2);
        assert!((got[1].0 - 226.0).abs() < 8.0);
        assert!((got[2].0 - 288.0).abs() < 1e-2);
        assert!((got[5].0 - 475.0).abs() < 1e-2);
    }

    #[test]
    fn complete_4x6_grid_drops_stray_fifth_row_and_fills_missing_slot() {
        let rows = vec![
            vec![(164.0, 50.0), (226.0, 50.0), (350.0, 50.0), (412.0, 50.0), (475.0, 50.0)],
            vec![(146.0, 94.0), (218.0, 94.0), (286.0, 94.0), (354.0, 94.0), (427.0, 94.0), (493.0, 94.0)],
            vec![(126.0, 148.0), (204.0, 148.0), (282.0, 148.0), (356.0, 148.0), (436.0, 148.0), (513.0, 148.0)],
            vec![(98.0, 218.0), (187.0, 218.0), (278.0, 218.0), (362.0, 218.0), (451.0, 218.0), (541.0, 218.0)],
            vec![(240.0, 265.0)],
        ];
        let got = complete_4x6_grid(rows);
        assert_eq!(got.len(), 24);
        assert!((got[2].0 - 288.0).abs() < 8.0);
        assert!(got.iter().all(|&(_, y)| y < 230.0));
    }
}
