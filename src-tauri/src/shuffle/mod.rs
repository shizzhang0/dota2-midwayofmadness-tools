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

use self::capture::{CaptureExcludeGuard, Frame, ScreenCapturer, set_overlay_capture_excluded};
use self::matching::{BoardCtx, median_col_pitch, patch_mean_diff, solve_round};
use self::vision::{assign_grid_rc, classify_reveal, detect_rest_slots, has_chest_bodies, looks_like_reveal, make_hud_mask, whole_board_red};
use crate::log::Level;
use crate::logf;

/// 追踪采样间隔（~30fps）
const TRACK_INTERVAL: Duration = Duration::from_millis(33);
/// 等待亮牌/落箱时的轮询间隔（~10fps，省 CPU）
const WATCH_INTERVAL: Duration = Duration::from_millis(100);
/// 等待亮牌超时：防止在非洗牌关卡误点「洗牌」后无限期后台抓屏且隐藏装备面板
const WAIT_REVEAL_TIMEOUT: Duration = Duration::from_secs(180);
/// 亮牌阶段连续未落箱超时：防止非洗牌亮斑场景误进 Revealing 后永久挂起
const REVEAL_TIMEOUT_MS: u64 = 45_000;
/// 锁箱后始终未检测到第 1 轮洗牌的超时：防止在洗牌结束/掉线后卡死在 30fps Tracking
const TRACK_NO_ROUND_TIMEOUT_MS: u64 = 15_000;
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

struct ShuffleEngine {
    live_tags: bool,
    hud: Vec<u8>,
    fw: usize,
    fh: usize,
    phase: Phase,
    reveal_frames: Vec<Frame>,
    reveal_started_ms: u64,
    reveal_settle_ticks: usize,
    reveal_min_red: f32,
    last_reveal_cap_ms: Option<u64>,
    drop_saw_motion: bool,
    drop_entered_ms: u64,
    drop_low_red_ticks: usize,
    drop_no_body_ticks: usize,
    best_drop_slots: Vec<(f32, f32)>,
    prev_gray: Option<Vec<f32>>,
    prev_ts_ms: Option<u64>,
    quiet_ticks: usize,

    // Tracking state
    tracking_started_ms: u64,
    slots: Vec<(f32, f32)>,
    rc: Vec<(usize, usize)>,
    nbrs: Vec<(usize, usize)>,
    col_pitch: f32,
    owner: Vec<usize>,
    rewards: Vec<Reward>,
    ambig: Vec<bool>,
    round: usize,
    in_round: bool,
    round_quiet_since_ms: Option<u64>,
    round_quiet_frames: usize,
    total_quiet_since_ms: Option<u64>,
    round_fgs: Vec<Vec<u8>>,
    round_grays: Vec<Vec<f32>>,
    round_ts_ms: Vec<u64>,
}

impl ShuffleEngine {
    fn new(live_tags: bool) -> Self {
        Self {
            live_tags,
            hud: Vec::new(),
            fw: 0,
            fh: 0,
            phase: Phase::WaitingReveal,
            reveal_frames: Vec::new(),
            reveal_started_ms: 0,
            reveal_settle_ticks: 0,
            reveal_min_red: 0.0,
            last_reveal_cap_ms: None,
            drop_saw_motion: false,
            drop_entered_ms: 0,
            drop_low_red_ticks: 0,
            drop_no_body_ticks: 0,
            best_drop_slots: Vec::new(),
            prev_gray: None,
            prev_ts_ms: None,
            quiet_ticks: 0,
            tracking_started_ms: 0,
            slots: Vec::new(),
            rc: Vec::new(),
            nbrs: Vec::new(),
            col_pitch: 75.0,
            owner: Vec::new(),
            rewards: Vec::new(),
            ambig: Vec::new(),
            round: 0,
            in_round: false,
            round_quiet_since_ms: None,
            round_quiet_frames: 0,
            total_quiet_since_ms: None,
            round_fgs: Vec::new(),
            round_grays: Vec::new(),
            round_ts_ms: Vec::new(),
        }
    }

    fn poll_interval(&self) -> Duration {
        if matches!(self.phase, Phase::WaitingDrop | Phase::Tracking) {
            TRACK_INTERVAL
        } else {
            WATCH_INTERVAL
        }
    }

    /// 前台切离 Dota 2（如 Alt+Tab）导致抓帧缺失时清空上一帧缓存，避免切回首帧产生虚假帧差尖峰
    fn on_capture_missed(&mut self) {
        self.prev_gray = None;
        self.prev_ts_ms = None;
    }

    fn step(&mut self, frame: Frame, now_ms: u64) -> Option<ShuffleState> {
        if frame.w != self.fw || frame.h != self.fh {
            self.fw = frame.w;
            self.fh = frame.h;
            self.hud = make_hud_mask(self.fw, self.fh);
            self.prev_gray = None;
            self.prev_ts_ms = None;
        }

        let gray = frame.to_gray();
        let mean_diff = self
            .prev_gray
            .as_ref()
            .filter(|pg| pg.len() == gray.len())
            .map(|pg| {
                let mut sum = 0.0f32;
                let mut cnt = 0usize;
                for y in (self.fh / 10)..(self.fh * 8 / 10) {
                    let row = y * self.fw;
                    for x in (self.fw / 6)..(self.fw * 9 / 10) {
                        sum += (gray[row + x] - pg[row + x]).abs();
                        cnt += 1;
                    }
                }
                if cnt > 0 { sum / cnt as f32 } else { 0.0 }
            })
            .unwrap_or(0.0);

        let mut emitted: Option<ShuffleState> = None;

        match self.phase {
            Phase::WaitingReveal => {
                let hsv = frame.to_hsv();
                let red = whole_board_red(&hsv, self.fh, &self.hud);
                if mean_diff < 9.5 && red < 6500.0 && looks_like_reveal(&hsv, self.fw, self.fh, &self.hud) {
                    let det = detect_rest_slots(&hsv, self.fw, self.fh, &self.hud);
                    let (is_chests, _, _) = has_chest_bodies(&hsv, self.fw, self.fh, &self.hud, &det);
                    if !is_chests {
                        self.reveal_settle_ticks += 1;
                        if self.reveal_settle_ticks >= 2 {
                            self.phase = Phase::Revealing;
                            self.reveal_started_ms = now_ms;
                            self.reveal_min_red = red;
                            self.reveal_frames.clear();
                            self.reveal_frames.push(frame);
                            self.last_reveal_cap_ms = Some(now_ms);
                            self.drop_saw_motion = false;
                            logf!(Level::Info, "[shuffle] 检测到亮牌（red={red:.0}, md={mean_diff:.1}），开始多帧采样");
                            emitted = Some(ShuffleState {
                                phase: Phase::Revealing,
                                message: "识别亮牌中…尽量别让英雄站上顶排".into(),
                                ..Default::default()
                            });
                        }
                    } else {
                        self.reveal_settle_ticks = 0;
                    }
                } else {
                    self.reveal_settle_ticks = 0;
                }
            }
            Phase::Revealing => {
                let elapsed_rev_ms = now_ms.saturating_sub(self.reveal_started_ms);
                if elapsed_rev_ms >= REVEAL_TIMEOUT_MS {
                    logf!(
                        Level::Info,
                        "[shuffle] 亮牌阶段超时（{}s 未落箱），退回等待亮牌",
                        REVEAL_TIMEOUT_MS / 1000
                    );
                    self.phase = Phase::WaitingReveal;
                    self.reveal_frames.clear();
                    self.reveal_settle_ticks = 0;
                    self.last_reveal_cap_ms = None;
                    emitted = Some(ShuffleState {
                        phase: Phase::WaitingReveal,
                        message: "等待神秘洗牌亮牌…（无边框窗口切回 Dota 2）".into(),
                        ..Default::default()
                    });
                } else {
                    let hsv = frame.to_hsv();
                    let red = whole_board_red(&hsv, self.fh, &self.hud);
                    if red < self.reveal_min_red {
                        self.reveal_min_red = red;
                    }
                    let drop_red_thr = (self.reveal_min_red + 3000.0).max(5500.0);
                    let fast_drop = red >= (self.reveal_min_red + 2600.0).max(4800.0) && mean_diff >= 7.5;
                    let direct_chests = if red >= 5000.0 && mean_diff < 4.5 && !(red >= drop_red_thr || fast_drop) {
                        let det = detect_rest_slots(&hsv, self.fw, self.fh, &self.hud);
                        has_chest_bodies(&hsv, self.fw, self.fh, &self.hud, &det).0
                    } else {
                        false
                    };
                    let elapsed_rev_s = elapsed_rev_ms as f32 / 1000.0;
                    if red >= drop_red_thr || fast_drop || direct_chests {
                        self.phase = Phase::WaitingDrop;
                        self.drop_saw_motion = mean_diff >= 5.0 || red >= 6200.0 || direct_chests;
                        self.drop_entered_ms = now_ms;
                        self.drop_low_red_ticks = 0;
                        self.drop_no_body_ticks = 0;
                        self.best_drop_slots.clear();
                        self.quiet_ticks = 0;
                        logf!(
                            Level::Info,
                            "[shuffle] 检测到落箱（red={red:.0}, base={:.0}, md={mean_diff:.1}, dir={direct_chests}, 已采 {} 帧亮牌，耗时 {elapsed_rev_s:.1}s）",
                            self.reveal_min_red,
                            self.reveal_frames.len()
                        );
                        emitted = Some(ShuffleState {
                            phase: Phase::WaitingDrop,
                            message: format!("已采 {} 帧亮牌，等待箱子落位…", self.reveal_frames.len()),
                            ..Default::default()
                        });
                    } else if self.last_reveal_cap_ms.is_none_or(|last| now_ms.saturating_sub(last) >= 280)
                        && mean_diff < 10.0
                    {
                        self.last_reveal_cap_ms = Some(now_ms);
                        if self.reveal_frames.len() >= MAX_REVEAL_FRAMES {
                            self.reveal_frames.remove(0);
                        }
                        self.reveal_frames.push(frame);
                    }
                }
            }
            Phase::WaitingDrop => {
                let hsv = frame.to_hsv();
                let red = whole_board_red(&hsv, self.fh, &self.hud);
                if red < 4800.0 {
                    self.drop_low_red_ticks += 1;
                } else {
                    self.drop_low_red_ticks = 0;
                }
                if mean_diff > 5.0 || red < 4800.0 {
                    if red >= 4800.0 {
                        self.drop_saw_motion = true;
                    }
                    self.best_drop_slots.clear();
                    self.quiet_ticks = 0;
                    self.drop_no_body_ticks = 0;
                } else if mean_diff < 4.5 {
                    let det = detect_rest_slots(&hsv, self.fw, self.fh, &self.hud);
                    let (is_chests, body_med, body_hits) = has_chest_bodies(&hsv, self.fw, self.fh, &self.hud, &det);
                    if is_chests {
                        self.drop_no_body_ticks = 0;
                        let slot_p75 = self
                            .prev_gray
                            .as_ref()
                            .filter(|pg| pg.len() == gray.len() && !det.is_empty())
                            .map(|pg| {
                                let mut ds: Vec<f32> = det
                                    .iter()
                                    .map(|&(cx, cy)| patch_mean_diff(&gray, pg, (self.fw, self.fh), (cx, cy), (8, 6)))
                                    .collect();
                                ds.sort_by(|a, b| a.total_cmp(b));
                                ds[(ds.len() * 3 / 4).min(ds.len() - 1)]
                            })
                            .unwrap_or(0.0);
                        if slot_p75 < 3.0 && (self.drop_saw_motion || det.len() >= 8) {
                            self.quiet_ticks += 1;
                            if det.len() <= 24 && det.len() > self.best_drop_slots.len() {
                                self.best_drop_slots = det;
                            }
                            if (self.best_drop_slots.len() == 24 && self.quiet_ticks >= 2)
                                || (self.quiet_ticks >= 5 && self.best_drop_slots.len() >= 8)
                            {
                                self.slots = std::mem::take(&mut self.best_drop_slots);
                                self.rc = assign_grid_rc(&self.slots, self.fh);
                                self.col_pitch = median_col_pitch(&self.slots, &self.rc, self.fw);
                                self.nbrs.clear();
                                for i in 0..self.slots.len() {
                                    for j in (i + 1)..self.slots.len() {
                                        let dr = self.rc[i].0.abs_diff(self.rc[j].0);
                                        let dc = self.rc[i].1.abs_diff(self.rc[j].1);
                                        if dr.max(dc) == 1 {
                                            self.nbrs.push((i, j));
                                        }
                                    }
                                }
                                let use_n = if self.reveal_frames.len() >= 6 {
                                    self.reveal_frames.len() - 2
                                } else if self.reveal_frames.len() >= 4 {
                                    self.reveal_frames.len() - 1
                                } else {
                                    self.reveal_frames.len()
                                };
                                let (rewards, peak_gold) =
                                    classify_reveal(&self.reveal_frames[..use_n], &self.slots, &self.rc, self.col_pitch);
                                self.rewards = rewards;
                                let n_heart = self.rewards.iter().filter(|&&r| r == Reward::Heart).count();
                                let n_book = self.rewards.iter().filter(|&&r| r == Reward::Book).count();
                                let n_500 = self.rewards.iter().filter(|&&r| r == Reward::Gold500).count();
                                let n_150 = self.rewards.iter().filter(|&&r| r == Reward::Gold150).count();
                                self.reveal_frames.clear();
                                self.owner = (0..self.slots.len()).collect();
                                let reveal_failed = self.slots.len() == 24 && peak_gold == 0;
                                if reveal_failed {
                                    logf!(Level::Warn, "[shuffle] 亮牌期未检出大金币（peak_gold=0），全部标签标 `?` 以免误导");
                                }
                                self.ambig = vec![reveal_failed; self.slots.len()];
                                self.tracking_started_ms = now_ms;
                                self.round = 0;
                                self.in_round = false;
                                self.round_quiet_since_ms = None;
                                self.round_quiet_frames = 0;
                                self.total_quiet_since_ms = None;
                                self.phase = Phase::Tracking;
                                let warn = if reveal_failed {
                                    "亮牌采样异常，结果仅供参考（追踪中…）".into()
                                } else if self.slots.len() < 24 {
                                    format!("仅见 {}/24 箱，洗牌中…", self.slots.len())
                                } else if self.live_tags {
                                    "已锁定 24 箱，洗牌追踪中…".into()
                                } else {
                                    "已锁定 24 箱，洗牌追踪中（完成后显示标签）".into()
                                };
                                logf!(
                                    Level::Info,
                                    "[shuffle] 锁定 {} 箱（♥{n_heart} 书{n_book} 500×{n_500} 150×{n_150}, pitch={:.1}, red={red:.0}, body={body_med:.3}({body_hits}), sp75={slot_p75:.2}, md={mean_diff:.1}），进入洗牌追踪",
                                    self.slots.len(),
                                    self.col_pitch
                                );
                                let cur_slots = if self.live_tags {
                                    build_views(&self.slots, &self.rc, &self.owner, &self.rewards, &self.ambig, self.fw, self.fh)
                                } else {
                                    Vec::new()
                                };
                                emitted = Some(ShuffleState {
                                    phase: Phase::Tracking,
                                    round: 0,
                                    total_rounds: 7,
                                    total_slots: self.slots.len(),
                                    message: warn,
                                    slots: cur_slots,
                                });
                            }
                        } else {
                            self.quiet_ticks = 0;
                        }
                    } else {
                        self.drop_no_body_ticks += 1;
                        self.best_drop_slots.clear();
                        self.quiet_ticks = 0;
                    }
                } else {
                    self.quiet_ticks = 0;
                }

                if self.phase == Phase::WaitingDrop
                    && (self.drop_low_red_ticks >= 12
                        || self.drop_no_body_ticks >= 15
                        || now_ms.saturating_sub(self.drop_entered_ms) >= 4000)
                {
                    let waited_s = now_ms.saturating_sub(self.drop_entered_ms) as f32 / 1000.0;
                    logf!(
                        Level::Info,
                        "[shuffle] 落箱误触发（red={red:.0}, low_ticks={}, no_body={}, waited={waited_s:.1}s），退回继续采样亮牌（保留 {} 帧）",
                        self.drop_low_red_ticks,
                        self.drop_no_body_ticks,
                        self.reveal_frames.len()
                    );
                    self.phase = Phase::Revealing;
                    self.reveal_min_red = red;
                    self.last_reveal_cap_ms = None;
                    self.drop_saw_motion = false;
                    self.drop_low_red_ticks = 0;
                    self.drop_no_body_ticks = 0;
                    self.best_drop_slots.clear();
                    self.quiet_ticks = 0;
                    emitted = Some(ShuffleState {
                        phase: Phase::Revealing,
                        message: "识别亮牌中…尽量别让英雄站上顶排".into(),
                        ..Default::default()
                    });
                }
            }
            Phase::Tracking => {
                if let Some(pg) = &self.prev_gray {
                    let rx = (self.col_pitch * 0.12).round().max(6.0) as usize;
                    let ry = (self.col_pitch * 0.095).round().max(5.0) as usize;
                    let raw_ds: Vec<f32> = self
                        .slots
                        .iter()
                        .map(|&(cx, cy)| patch_mean_diff(&gray, pg, (self.fw, self.fh), (cx, cy), (rx, ry)))
                        .collect();
                    let mut ds = raw_ds.clone();
                    ds.sort_by(|a, b| a.total_cmp(b));
                    let p75 = ds[(ds.len() * 3 / 4).min(ds.len() - 1)];

                    // 起轮严格要求 p75 > 6.0（防单英雄走过误触发）；轮中若正交对先落地而仅剩 1–2 对对角交换
                    // （2–4 格）仍在滑行，p75 会提前跌破 2.0，因此额外检查是否存在任一对角相邻格仍在同步运动。
                    let diag_tail = self.in_round
                        && self.nbrs.iter().any(|&(i, j)| {
                            self.rc[i].0 != self.rc[j].0
                                && self.rc[i].1 != self.rc[j].1
                                && raw_ds[i] > 6.0
                                && raw_ds[j] > 6.0
                        });
                    let active_thr = if self.in_round { 2.0 } else { 6.0 };
                    if p75 > active_thr || diag_tail {
                        self.total_quiet_since_ms = None;
                        self.round_quiet_since_ms = None;
                        self.round_quiet_frames = 0;
                        if !self.in_round || self.round_grays.len() < MAX_ROUND_FRAMES {
                            let hsv = frame.to_hsv();
                            let fg = Frame::to_chest_fg_from_hsv(&hsv, &self.hud);
                            if !self.in_round {
                                self.in_round = true;
                                self.round_fgs.clear();
                                self.round_grays.clear();
                                self.round_ts_ms.clear();
                                self.round_grays.push(pg.clone());
                                self.round_fgs.push(fg.clone());
                                self.round_ts_ms.push(self.prev_ts_ms.unwrap_or_else(|| now_ms.saturating_sub(33)));
                            }
                            if self.round_grays.len() < MAX_ROUND_FRAMES {
                                self.round_grays.push(gray.clone());
                                self.round_fgs.push(fg);
                                self.round_ts_ms.push(now_ms);
                            }
                        }
                    } else if self.in_round {
                        let q_since = *self.round_quiet_since_ms.get_or_insert(now_ms);
                        self.round_quiet_frames += 1;
                        if self.round_grays.len() < MAX_ROUND_FRAMES {
                            let hsv = frame.to_hsv();
                            self.round_grays.push(gray.clone());
                            self.round_fgs.push(Frame::to_chest_fg_from_hsv(&hsv, &self.hud));
                            self.round_ts_ms.push(now_ms);
                        }
                        if now_ms.saturating_sub(q_since) >= 150 {
                            if self.round_quiet_frames > 1 && self.round_grays.len() > self.round_quiet_frames + 2 {
                                let trim = self.round_quiet_frames - 1;
                                let new_len = self.round_grays.len() - trim;
                                self.round_grays.truncate(new_len);
                                self.round_fgs.truncate(new_len);
                                self.round_ts_ms.truncate(new_len);
                            }
                            let dur_ms = match (self.round_ts_ms.first(), self.round_ts_ms.last()) {
                                (Some(&t0), Some(&t1)) => t1.saturating_sub(t0),
                                _ => 0,
                            };
                            if dur_ms >= 250 && self.round_grays.len() >= 6 {
                                let dur_s = dur_ms as f32 / 1000.0;
                                let dt_s = (dur_s / (self.round_grays.len() - 1).max(1) as f32).clamp(0.015, 0.08);
                                let board = BoardCtx {
                                    w: self.fw,
                                    h: self.fh,
                                    pitch: self.col_pitch,
                                    slots: &self.slots,
                                    rc: &self.rc,
                                    nbrs: &self.nbrs,
                                };
                                let (n_mov, n_pairs) = solve_round(
                                    &self.round_fgs,
                                    &self.round_grays,
                                    dt_s,
                                    &board,
                                    &mut self.owner,
                                    &mut self.ambig,
                                );
                                self.round += 1;
                                let n_amb = self.ambig.iter().filter(|&&a| a).count();
                                logf!(
                                    Level::Info,
                                    "[shuffle] 第 {}/7 轮结算（{} 帧, {dur_s:.2}s, dt={dt_s:.3}s, mov={n_mov}, pairs={n_pairs}, ?={n_amb}）",
                                    self.round,
                                    self.round_grays.len()
                                );
                                if self.round < 7 {
                                    let cur_slots = if self.live_tags {
                                        build_views(&self.slots, &self.rc, &self.owner, &self.rewards, &self.ambig, self.fw, self.fh)
                                    } else {
                                        Vec::new()
                                    };
                                    emitted = Some(ShuffleState {
                                        phase: Phase::Tracking,
                                        round: self.round,
                                        total_rounds: 7,
                                        total_slots: self.slots.len(),
                                        message: format!("洗牌中 · 第 {} / 7 轮", self.round),
                                        slots: cur_slots,
                                    });
                                }
                            }
                            self.round_fgs.clear();
                            self.round_grays.clear();
                            self.round_ts_ms.clear();
                            self.in_round = false;
                            self.round_quiet_since_ms = None;
                            self.round_quiet_frames = 0;

                            if self.round >= 7 {
                                self.phase = Phase::Done;
                                logf!(Level::Info, "[shuffle] 7 轮完成，结果已定格");
                                emitted = Some(ShuffleState {
                                    phase: Phase::Done,
                                    round: self.round,
                                    total_rounds: 7,
                                    total_slots: self.slots.len(),
                                    message: "洗牌完成，结果已定格".into(),
                                    slots: build_views(&self.slots, &self.rc, &self.owner, &self.rewards, &self.ambig, self.fw, self.fh),
                                });
                            }
                        }
                    } else if self.round >= 1 {
                        let tq = *self.total_quiet_since_ms.get_or_insert(now_ms);
                        if now_ms.saturating_sub(tq) >= 3500 {
                            self.phase = Phase::Done;
                            emitted = Some(ShuffleState {
                                phase: Phase::Done,
                                round: self.round,
                                total_rounds: 7,
                                total_slots: self.slots.len(),
                                message: format!("已定格（{} 轮）", self.round),
                                slots: build_views(&self.slots, &self.rc, &self.owner, &self.rewards, &self.ambig, self.fw, self.fh),
                            });
                        }
                    } else if now_ms.saturating_sub(self.tracking_started_ms) >= TRACK_NO_ROUND_TIMEOUT_MS {
                        self.phase = Phase::Done;
                        logf!(
                            Level::Info,
                            "[shuffle] 锁箱后 {}s 未检测到洗牌开始，自动定格释放抓屏",
                            TRACK_NO_ROUND_TIMEOUT_MS / 1000
                        );
                        emitted = Some(ShuffleState {
                            phase: Phase::Done,
                            round: 0,
                            total_rounds: 7,
                            total_slots: self.slots.len(),
                            message: "未检测到洗牌，结果已定格".into(),
                            slots: build_views(&self.slots, &self.rc, &self.owner, &self.rewards, &self.ambig, self.fw, self.fh),
                        });
                    }
                }
            }
            Phase::Idle | Phase::Done => {}
        }

        self.prev_gray = Some(gray);
        self.prev_ts_ms = Some(now_ms);
        emitted
    }
}

fn run_loop(app: AppHandle, epoch: u64) {
    let alive = || RUN_GEN.load(Ordering::SeqCst) == epoch && RUNNING.load(Ordering::SeqCst);
    let capture_guard = CaptureExcludeGuard::acquire(&app, epoch);
    let mut capturer = ScreenCapturer::new();
    let started_at = Instant::now();
    let mut engine = ShuffleEngine::new(capture_guard.active);

    publish_epoch(
        &app,
        epoch,
        ShuffleState {
            phase: Phase::WaitingReveal,
            message: "等待神秘洗牌亮牌…（无边框窗口切回 Dota 2）".into(),
            ..Default::default()
        },
    );

    while alive() {
        if engine.phase == Phase::WaitingReveal && started_at.elapsed() >= WAIT_REVEAL_TIMEOUT {
            RUNNING.store(false, Ordering::SeqCst);
            logf!(Level::Info, "[shuffle] 等待亮牌超时（{}s），自动停止并恢复面板", WAIT_REVEAL_TIMEOUT.as_secs());
            publish_epoch(&app, epoch, ShuffleState::default());
            break;
        }

        let sleep_dur = engine.poll_interval();
        let tick = Instant::now();

        let Some(frame) = capturer.capture_dota_frame() else {
            engine.on_capture_missed();
            std::thread::sleep(WATCH_INTERVAL);
            continue;
        };

        let now_ms = started_at.elapsed().as_millis() as u64;
        if let Some(st) = engine.step(frame, now_ms) {
            let done = st.phase == Phase::Done;
            if done {
                RUNNING.store(false, Ordering::SeqCst);
            }
            publish_epoch(&app, epoch, st);
            if done {
                break;
            }
        }
        if matches!(engine.phase, Phase::Idle | Phase::Done) {
            break;
        }

        let used = tick.elapsed();
        if used < sleep_dur {
            std::thread::sleep(sleep_dur - used);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::capture::{Frame, bgr_to_hsv};
    use super::matching::{BoardCtx, solve_matching, solve_round};
    use super::vision::{assign_rewards_conserved, book_reveal_score, complete_4x6_grid, has_chest_bodies};
    use super::{Phase, Reward, ShuffleEngine, ShuffleState};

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

    #[test]
    fn has_chest_bodies_rejects_pedestals_even_with_red_heroes_and_accepts_chests() {
        let (w, h) = (640usize, 400usize);
        let hud = vec![1u8; w * h];
        let slots: Vec<(f32, f32)> = (0..4)
            .flat_map(|r| (0..6).map(move |c| (140.0 + c as f32 * 72.0, 55.0 + r as f32 * 54.0)))
            .collect();

        // 亮牌期：24 格下方均为黑地，即便顶排前 2 格被大片红色英雄覆盖仍应判 false
        let mut reveal_bgra = vec![0u8; w * h * 4];
        for y in 40..120 {
            for x in 120..240 {
                let i = (y * w + x) * 4;
                reveal_bgra[i] = 15;
                reveal_bgra[i + 1] = 20;
                reveal_bgra[i + 2] = 180;
            }
        }
        let rev_f = Frame { w, h, bgra: reveal_bgra };
        let rev_hsv = rev_f.to_hsv();
        let (ok_rev, med_rev, _) = has_chest_bodies(&rev_hsv, w, h, &hud, &slots);
        assert!(!ok_rev && med_rev < 0.01);

        // 落箱期：每格箱盖下方都有暗红箱体
        let mut chest_bgra = vec![0u8; w * h * 4];
        for &(cx, cy) in &slots {
            let bx = (cx + (w as f32 * 0.5 - cx) * 0.035).round() as usize;
            let by = cy.round() as usize;
            for y in (by + 12)..(by + 28) {
                for x in (bx.saturating_sub(5))..(bx + 5) {
                    let i = (y * w + x) * 4;
                    chest_bgra[i] = 15;
                    chest_bgra[i + 1] = 18;
                    chest_bgra[i + 2] = 120;
                }
            }
        }
        let chest_f = Frame { w, h, bgra: chest_bgra };
        let chest_hsv = chest_f.to_hsv();
        let (ok_ch, med_ch, hits_ch) = has_chest_bodies(&chest_hsv, w, h, &hud, &slots);
        assert!(ok_ch && med_ch >= 0.05 && hits_ch == 24);
    }

    #[test]
    fn conserved_rewards_heart_prefers_non_gold_slot_over_red_hero_on_500() {
        let mut feats = vec![(0.0, 0.01, 0.0); 24];
        // 真实红心在 5 号位（无大金币）
        feats[5] = (0.12, 0.0, 0.0);
        // 1 号位是大金币，但被红英雄翅膀盖住导致 hf 更高
        feats[1] = (0.20, 0.09, 0.0);
        for i in [0, 3, 12, 20] {
            feats[i] = (0.0, 0.01, 0.12);
        }
        let res = assign_rewards_conserved(&feats);
        assert_eq!(res[5], Reward::Heart);
        assert_eq!(res[1], Reward::Gold500);
    }

    #[test]
    fn book_reveal_score_rejects_transient_blue_hero_and_keeps_spinning_or_banner_books() {
        // 实测 2027-01-03 录像：真旋转蓝书 (3,0) 在 14/16 帧有蓝信号
        let mut real_book = [
            0.000, 0.015, 0.095, 0.059, 0.003, 0.072, 0.023, 0.013, 0.062, 0.041, 0.016, 0.067, 0.074, 0.000, 0.043,
            0.094,
        ];
        // 蓝色英雄凯在最后 5/16 帧（31%）踩上 150 小金币底座 (3,1)
        let mut blue_hero_on_150 = [
            0.000, 0.000, 0.000, 0.000, 0.000, 0.000, 0.000, 0.000, 0.000, 0.000, 0.000, 0.071, 0.071, 0.071, 0.071,
            0.069,
        ];
        // 顶排前半段受「要牢记……」横幅压暗、后 7/16 帧清晰的真实蓝书
        let mut banner_row0_book = [
            0.000, 0.000, 0.005, 0.008, 0.005, 0.000, 0.006, 0.008, 0.005, 0.068, 0.075, 0.082, 0.070, 0.078, 0.080,
            0.072,
        ];

        let s_real = book_reveal_score(&mut real_book);
        let s_hero = book_reveal_score(&mut blue_hero_on_150);
        let s_banner = book_reveal_score(&mut banner_row0_book);
        assert!(s_real > 0.05, "expected real spinning book > 0.05, got {s_real}");
        assert!(s_hero < 1e-6, "expected transient blue hero ~ 0.0, got {s_hero}");
        assert!(s_banner > 0.035, "expected banner-dimmed row0 book > 0.035, got {s_banner}");
        assert!(s_real > s_hero + 0.04);
    }

    #[test]
    fn engine_timeouts_and_capture_missed_reset() {
        let (w, h) = (64usize, 40usize);
        let mk = || Frame { w, h, bgra: vec![0u8; w * h * 4] };

        // 1) Revealing 超时退回 WaitingReveal 并清空亮牌帧
        let mut eng = ShuffleEngine::new(true);
        eng.phase = Phase::Revealing;
        eng.reveal_started_ms = 1_000;
        eng.reveal_frames.push(mk());
        let st = eng.step(mk(), 1_000 + super::REVEAL_TIMEOUT_MS);
        assert_eq!(eng.phase, Phase::WaitingReveal);
        assert!(eng.reveal_frames.is_empty());
        assert_eq!(st.unwrap().phase, Phase::WaitingReveal);

        // 2) Tracking(round=0) 长时间无洗牌自动定格
        let mut eng2 = ShuffleEngine::new(true);
        eng2.phase = Phase::Tracking;
        eng2.tracking_started_ms = 1_000;
        eng2.slots = vec![(32.0, 20.0)];
        eng2.rc = vec![(0, 0)];
        eng2.owner = vec![0];
        eng2.rewards = vec![Reward::Heart];
        eng2.ambig = vec![false];
        assert!(eng2.step(mk(), 1_100).is_none());
        let st2 = eng2.step(mk(), 1_000 + super::TRACK_NO_ROUND_TIMEOUT_MS);
        assert_eq!(eng2.phase, Phase::Done);
        assert_eq!(st2.unwrap().phase, Phase::Done);

        // 3) Alt+Tab 缺失抓帧清空 prev_gray 与 prev_ts_ms
        eng2.on_capture_missed();
        assert!(eng2.prev_gray.is_none() && eng2.prev_ts_ms.is_none());
    }

    #[test]
    fn solve_round_arrival_uses_end_frame_when_swapped_chests_differ_in_brightness() {
        let (w, h) = (320usize, 200usize);
        let slots = vec![(100.0f32, 100.0f32), (170.0f32, 100.0f32)];
        let rc = vec![(0, 0), (0, 1)];
        let nbrs = vec![(0, 1)];
        let board = BoardCtx { w, h, pitch: 70.0, slots: &slots, rc: &rc, nbrs: &nbrs };

        // 模拟两箱在 k=1..=10 期间匀速对换，k=11..=18 已静止，但 A(亮度 120) 与 B(亮度 175) 互换后差值永久为 55
        let len = 19usize;
        let mut grays = Vec::with_capacity(len);
        let mut fgs = Vec::with_capacity(len);
        for k in 0..len {
            let mut g = vec![10.0f32; w * h];
            let mut fg = vec![0u8; w * h];
            let u = if k == 0 {
                0.0
            } else if k >= 10 {
                1.0
            } else {
                k as f32 / 10.0
            };
            for (px_f, py_f, lum) in [
                (100.0 + 70.0 * u, 100.0f32, 120.0f32),
                (170.0 - 70.0 * u, 100.0f32, 175.0f32),
            ] {
                let cx = px_f.round() as usize;
                let cy = py_f.round() as usize;
                for y in (cy - 10)..=(cy + 14) {
                    for x in (cx - 10)..=(cx + 10) {
                        g[y * w + x] = lum;
                        fg[y * w + x] = 1;
                    }
                }
            }
            grays.push(g);
            fgs.push(fg);
        }

        let mut owner = vec![0, 1];
        let mut ambig = vec![false, false];
        let (n_mov, n_pairs) = solve_round(&fgs, &grays, 0.033, &board, &mut owner, &mut ambig);
        assert_eq!((n_mov, n_pairs), (2, 1));
        assert_eq!(owner, vec![1, 0]);
        assert_eq!(ambig, vec![false, false]);
    }

    #[test]
    fn solve_round_ignores_single_frame_tail_disturbance_on_settled_slot() {
        let (w, h) = (320usize, 200usize);
        let slots = vec![(100.0f32, 100.0f32), (170.0f32, 100.0f32)];
        let rc = vec![(0, 0), (0, 1)];
        let nbrs = vec![(0, 1)];
        let board = BoardCtx { w, h, pitch: 70.0, slots: &slots, rc: &rc, nbrs: &nbrs };

        // k=1..=10 匀速对换，k=11..=17 均已静稳，仅在最后 1 帧 k=18 鼠标指针突然移入 0 号位造成高亮跳变
        let len = 19usize;
        let mut grays = Vec::with_capacity(len);
        let mut fgs = Vec::with_capacity(len);
        for k in 0..len {
            let mut g = vec![10.0f32; w * h];
            let mut fg = vec![0u8; w * h];
            let u = if k == 0 {
                0.0
            } else if k >= 10 {
                1.0
            } else {
                k as f32 / 10.0
            };
            for (px_f, py_f) in [(100.0 + 70.0 * u, 100.0f32), (170.0 - 70.0 * u, 100.0f32)] {
                let cx = px_f.round() as usize;
                let cy = py_f.round() as usize;
                for y in (cy - 10)..=(cy + 14) {
                    for x in (cx - 10)..=(cx + 10) {
                        g[y * w + x] = 150.0;
                        fg[y * w + x] = 1;
                    }
                }
            }
            if k == len - 1 {
                // 模拟鼠标指针在轮末静默尾帧遮住 0 号位
                for y in 92..=108 {
                    for x in 92..=108 {
                        g[y * w + x] = 240.0;
                    }
                }
            }
            grays.push(g);
            fgs.push(fg);
        }

        let mut owner = vec![0, 1];
        let mut ambig = vec![false, false];
        let (n_mov, n_pairs) = solve_round(&fgs, &grays, 0.033, &board, &mut owner, &mut ambig);
        assert_eq!((n_mov, n_pairs), (2, 1));
        assert_eq!(owner, vec![1, 0]);
        assert_eq!(ambig, vec![false, false]);
    }

    #[test]
    fn tracking_keeps_round_alive_for_diagonal_tail_when_p75_drops() {
        let (w, h) = (320usize, 200usize);
        let slots: Vec<(f32, f32)> = (0..4)
            .flat_map(|r| (0..6).map(move |c| (60.0 + c as f32 * 40.0, 35.0 + r as f32 * 40.0)))
            .collect();
        let rc: Vec<(usize, usize)> = (0..4).flat_map(|r| (0..6).map(move |c| (r, c))).collect();
        let mut nbrs = Vec::new();
        for i in 0..slots.len() {
            for j in (i + 1)..slots.len() {
                let dr = rc[i].0.abs_diff(rc[j].0);
                let dc = rc[i].1.abs_diff(rc[j].1);
                if dr.max(dc) == 1 {
                    nbrs.push((i, j));
                }
            }
        }
        let mut eng = ShuffleEngine::new(true);
        eng.fw = w;
        eng.fh = h;
        eng.hud = vec![1u8; w * h];
        eng.phase = Phase::Tracking;
        eng.slots = slots.clone();
        eng.rc = rc;
        eng.nbrs = nbrs;
        eng.col_pitch = 40.0;
        eng.owner = (0..24).collect();
        eng.rewards = vec![Reward::Gold150; 24];
        eng.ambig = vec![false; 24];
        eng.in_round = true;
        eng.prev_gray = Some(vec![20.0f32; w * h]);
        eng.prev_ts_ms = Some(1_000);

        // 仅一对对角相邻格 (0,0)=S0 与 (1,1)=S7 在动，其余 22 格静止（p75 = 0）：仍应维持 in_round
        let mut bgra = vec![20u8; w * h * 4];
        for s in [0usize, 7usize] {
            let (cx, cy) = (slots[s].0 as usize, slots[s].1 as usize);
            for y in (cy - 5)..=(cy + 5) {
                for x in (cx - 5)..=(cx + 5) {
                    let i = (y * w + x) * 4;
                    bgra[i] = 160;
                    bgra[i + 1] = 160;
                    bgra[i + 2] = 160;
                }
            }
        }
        eng.step(Frame { w, h, bgra: bgra.clone() }, 1_033);
        assert!(eng.in_round);
        assert!(eng.round_quiet_since_ms.is_none());

        // 若仅单个格点（如单个英雄走过）变动而对角格 S7 保持不变，应正常开始静默计时
        let mut bgra_single = bgra.clone();
        let (cx, cy) = (slots[0].0 as usize, slots[0].1 as usize);
        for y in (cy - 5)..=(cy + 5) {
            for x in (cx - 5)..=(cx + 5) {
                let i = (y * w + x) * 4;
                bgra_single[i] = 80;
                bgra_single[i + 1] = 80;
                bgra_single[i + 2] = 80;
            }
        }
        eng.step(Frame { w, h, bgra: bgra_single }, 1_066);
        assert!(eng.round_quiet_since_ms.is_some());
    }

    /// 离线回放真实录像流：由外部脚本解码为 `[u32 w][u32 h]` + 若干 `[u64 ts_ms][w*h*4 BGRA]`，
    /// 直接喂给与正式运行完全一致的 `ShuffleEngine::step`（按 `poll_interval()` 步进）验证全流程。
    #[test]
    #[ignore]
    fn replay_raw_stream() {
        use std::io::Read;
        let path = std::env::var("SHUFFLE_REPLAY_BIN").expect("set SHUFFLE_REPLAY_BIN");
        let mut f = std::fs::File::open(&path).expect("open replay bin");
        let mut hdr = [0u8; 8];
        f.read_exact(&mut hdr).expect("read header");
        let w = u32::from_le_bytes(hdr[0..4].try_into().unwrap()) as usize;
        let h = u32::from_le_bytes(hdr[4..8].try_into().unwrap()) as usize;
        let frame_bytes = w * h * 4;

        let mut engine = ShuffleEngine::new(true);
        let mut next_ms = 0u64;
        let mut ts_buf = [0u8; 8];
        let mut last_state: Option<ShuffleState> = None;

        while f.read_exact(&mut ts_buf).is_ok() {
            let ts_ms = u64::from_le_bytes(ts_buf);
            let mut bgra = vec![0u8; frame_bytes];
            if f.read_exact(&mut bgra).is_err() {
                break;
            }
            if ts_ms < next_ms {
                continue;
            }
            let frame = Frame { w, h, bgra };
            if let Some(st) = engine.step(frame, ts_ms) {
                let done = st.phase == Phase::Done;
                eprintln!(
                    "  [t={:.2}s] phase={:?} round={}/{} slots={} msg={}",
                    ts_ms as f32 / 1000.0,
                    st.phase,
                    st.round,
                    st.total_rounds,
                    st.total_slots,
                    st.message
                );
                last_state = Some(st);
                if done {
                    break;
                }
            }
            next_ms = ts_ms + engine.poll_interval().as_millis() as u64;
        }

        if let Some(st) = last_state {
            let mut hearts = Vec::new();
            let mut books = Vec::new();
            let mut amb = 0usize;
            for s in &st.slots {
                if s.ambig {
                    amb += 1;
                }
                match s.reward {
                    Reward::Heart => hearts.push((s.row, s.col, s.ambig)),
                    Reward::Book => books.push((s.row, s.col, s.ambig)),
                    _ => {}
                }
            }
            eprintln!("  RESULT: phase={:?} round={}/{} total_slots={} ?={} Heart={hearts:?} Books={books:?}", st.phase, st.round, st.total_rounds, st.total_slots, amb);
            for s in &st.slots {
                let r = match s.reward {
                    Reward::Heart => "H",
                    Reward::Book => "B",
                    Reward::Gold500 => "500",
                    Reward::Gold150 => "150",
                };
                eprint!(" ({},{})={}{}", s.row, s.col, r, if s.ambig { "?" } else { "" });
            }
            eprintln!();
        }
    }
}
