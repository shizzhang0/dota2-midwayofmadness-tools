//! 神秘洗牌（杂耍表演 2）实时抓屏与箱子追踪。
//!
//! 算法与阈值均来自 `tools/shuffle_lab.py` 在两段真实录像（1920×1080 与 2560×1600 满 24 箱）上的实测验证
//! （见 `docs/shuffle-helper.md`）：
//! - 仅在用户点击「洗牌」后启动后台线程；空闲与完成态 0% CPU，截图只在内存里过一遍，不落盘、不上传。
//! - 用 Windows GDI 只抓前台 `dota2.exe` 客户区并直接 `StretchBlt` 降采样到 640 宽（无边框窗口模式）。
//! - 亮牌阶段趁英雄未走入顶排前先采多帧中位数特征；落箱后检出全部静止箱盖（满图 `4×6 = 24` 箱，
//!   含被「开始」横幅压暗的顶排 `V >= 50`），满 24 箱时按 `1 红心 / 4 属性书 / 12 大金币 / 7 小金币` 守恒分配。
//! - 洗牌阶段以 ~30fps 按箱盖窗口帧差 `p75` 切分 7 轮（免疫英雄蓝烟），
//!   每轮结束后用「匀速直线对换 + 到位时间同步 + 连通分量精确最大权匹配」还原置换；
//!   无法配对、出框或低置信度的格子标记 `ambig = true`（覆盖层显示琥珀色 `?`）。

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use windows::Win32::Foundation::{CloseHandle, HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, COLORONCOLOR, ClientToScreen, CreateCompatibleDC,
    CreateDIBSection, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, ReleaseDC, SRCCOPY,
    SelectObject, SetStretchBltMode, StretchBlt,
};
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClientRect, GetForegroundWindow, GetWindowThreadProcessId, SetWindowDisplayAffinity,
    WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
};
use windows::core::PWSTR;

use crate::log::Level;
use crate::logf;

/// 降采样宽度（2K / 1080p 统一压到此宽度，既快又保住顶排箱盖精度）
const CAP_W: usize = 640;
/// 追踪采样间隔（~30fps）
const TRACK_INTERVAL: Duration = Duration::from_millis(33);
/// 等待亮牌/落箱时的轮询间隔（~10fps，省 CPU）
const WATCH_INTERVAL: Duration = Duration::from_millis(100);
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
static RUN_GEN: AtomicU64 = AtomicU64::new(0);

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

/// 控制覆盖层窗口是否对系统抓屏（含我们自己的 `GetDC(None)`）不可见：
/// 追踪期间开启 `WDA_EXCLUDEFROMCAPTURE` 后，用户肉眼可实时看到每轮标签，但抓屏只拍到纯净的 Dota 2 画面，
/// 彻底避免自身标签污染帧差与前景掩码；定格或停止后恢复 `WDA_NONE`，不干扰用户后续截图/录屏。
fn set_overlay_capture_excluded(app: &AppHandle, exclude: bool) -> bool {
    let Some(win) = app.get_webview_window("overlay") else {
        return false;
    };
    let Ok(h) = win.hwnd() else {
        return false;
    };
    let affinity = if exclude { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE };
    // SAFETY: `overlay` 属于当前进程，仅设置标准窗口显示亲和属性；旧版 Windows 失败时返回 Err 并安全降级
    unsafe { SetWindowDisplayAffinity(HWND(h.0), affinity).is_ok() }
}

struct CaptureExcludeGuard {
    app: AppHandle,
    epoch: u64,
    active: bool,
}

impl CaptureExcludeGuard {
    fn acquire(app: &AppHandle, epoch: u64) -> Self {
        let active = set_overlay_capture_excluded(app, true);
        logf!(
            Level::Info,
            "[shuffle] 抓屏隔离{}",
            if active {
                "已开启（锁箱及每轮结算后实时显示标签）"
            } else {
                "不可用，回退到洗牌完成后显示标签"
            }
        );
        Self { app: app.clone(), epoch, active }
    }
}

impl Drop for CaptureExcludeGuard {
    fn drop(&mut self) {
        // 仅当本线程仍是最新 epoch 时恢复，防止「重置/再来一局」时旧线程退出覆盖新线程的隔离状态
        if self.active && RUN_GEN.load(Ordering::SeqCst) == self.epoch {
            let _ = set_overlay_capture_excluded(&self.app, false);
        }
    }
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

// ---------------------------------------------------------------- GDI 抓取 Dota 客户区

struct Frame {
    w: usize,
    h: usize,
    /// BGRA 像素（顶行在前）
    bgra: Vec<u8>,
}

impl Frame {
    #[inline]
    fn idx(&self, x: usize, y: usize) -> usize {
        (y * self.w + x) * 4
    }

    #[inline]
    fn hsv_at(&self, x: usize, y: usize) -> (u8, u8, u8) {
        let i = self.idx(x, y);
        bgr_to_hsv(self.bgra[i], self.bgra[i + 1], self.bgra[i + 2])
    }

    fn to_gray(&self) -> Vec<f32> {
        let mut out = Vec::with_capacity(self.w * self.h);
        for chunk in self.bgra.chunks_exact(4) {
            out.push(0.114 * chunk[0] as f32 + 0.587 * chunk[1] as f32 + 0.299 * chunk[2] as f32);
        }
        out
    }

    fn to_chest_fg(&self, hud: &[u8]) -> Vec<u8> {
        let mut out = vec![0u8; self.w * self.h];
        for (idx, chunk) in self.bgra.chunks_exact(4).enumerate() {
            if hud[idx] == 0 {
                continue;
            }
            let (h, s, v) = bgr_to_hsv(chunk[0], chunk[1], chunk[2]);
            let warm_lid = (10..=36).contains(&h) && s >= 26 && v >= 48;
            let warm_red = (h <= 12 || h >= 162) && s >= 65 && v >= 36;
            if warm_lid || warm_red {
                out[idx] = 1;
            }
        }
        out
    }
}

/// 与 OpenCV `BGR2HSV` 完全一致：H ∈ [0, 180), S ∈ [0, 255], V ∈ [0, 255]
#[inline]
fn bgr_to_hsv(b: u8, g: u8, r: u8) -> (u8, u8, u8) {
    let rf = r as f32;
    let gf = g as f32;
    let bf = b as f32;
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let d = max - min;
    let v = max.round() as u8;
    if max <= 0.0 || d <= 0.0 {
        return (0, 0, v);
    }
    let s = ((d / max) * 255.0).round() as u8;
    let mut h = if (max - rf).abs() < f32::EPSILON {
        60.0 * ((gf - bf) / d)
    } else if (max - gf).abs() < f32::EPSILON {
        60.0 * (2.0 + (bf - rf) / d)
    } else {
        60.0 * (4.0 + (rf - gf) / d)
    };
    if h < 0.0 {
        h += 360.0;
    }
    let h_cv = ((h * 0.5).round() as i32).rem_euclid(180) as u8;
    (h_cv, s, v)
}

/// 检查前台窗口是否是 `dota2.exe`，返回客户区屏幕矩形 `(x, y, w, h)`
fn dota_client_rect() -> Option<(i32, i32, i32, i32)> {
    // SAFETY: 只读查询前台窗口和进程 exe 名，句柄用完即关
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 {
            return None;
        }
        let Ok(proc_h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return None;
        };
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(proc_h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(proc_h);
        if !ok {
            return None;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let exe = path.rsplit(['\\', '/']).next().unwrap_or("");
        if !exe.eq_ignore_ascii_case("dota2.exe") {
            return None;
        }
        let mut rc = RECT::default();
        if GetClientRect(hwnd, &mut rc).is_err() {
            return None;
        }
        let mut pt = POINT { x: rc.left, y: rc.top };
        if !ClientToScreen(hwnd, &mut pt).as_bool() {
            return None;
        }
        let w = rc.right - rc.left;
        let h = rc.bottom - rc.top;
        if w < 320 || h < 200 {
            return None;
        }
        Some((pt.x, pt.y, w, h))
    }
}

/// 抓取 Dota 2 客户区并直接降采样到 `CAP_W` 宽
fn capture_dota_frame() -> Option<Frame> {
    let (sx, sy, sw, sh) = dota_client_rect()?;
    let dw = CAP_W as i32;
    let dh = ((sh as f64 * CAP_W as f64) / sw as f64).round().max(1.0) as i32;

    // SAFETY: 所有 GDI 资源在返回前成对释放；DIB 像素指针在拷贝后即释放
    unsafe {
        let hdc_scr = GetDC(None);
        if hdc_scr.0.is_null() {
            return None;
        }
        let hdc_mem = CreateCompatibleDC(hdc_scr);
        if hdc_mem.0.is_null() {
            ReleaseDC(None, hdc_scr);
            return None;
        }
        let bi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: dw,
                biHeight: -dh, // 负值表示自顶向下
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let Ok(hbmp) = CreateDIBSection(hdc_mem, &bi, DIB_RGB_COLORS, &mut bits, None, 0) else {
            let _ = DeleteDC(hdc_mem);
            ReleaseDC(None, hdc_scr);
            return None;
        };
        let old = SelectObject(hdc_mem, hbmp);
        SetStretchBltMode(hdc_mem, COLORONCOLOR);
        let ok = StretchBlt(hdc_mem, 0, 0, dw, dh, hdc_scr, sx, sy, sw, sh, SRCCOPY).as_bool();
        let frame = if ok && !bits.is_null() {
            let len = (dw * dh * 4) as usize;
            let slice = std::slice::from_raw_parts(bits as *const u8, len);
            Some(Frame {
                w: dw as usize,
                h: dh as usize,
                bgra: slice.to_vec(),
            })
        } else {
            None
        };
        SelectObject(hdc_mem, old);
        let _ = DeleteObject(hbmp);
        let _ = DeleteDC(hdc_mem);
        ReleaseDC(None, hdc_scr);
        frame
    }
}

// ---------------------------------------------------------------- HUD 掩码 & 形态学

fn make_hud_mask(w: usize, h: usize) -> Vec<u8> {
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

// ---------------------------------------------------------------- 检测静止箱盖 & 亮牌板

fn detect_rest_slots(f: &Frame, hud: &[u8]) -> Vec<(f32, f32)> {
    let scale_area = (f.w * f.h) as f32 / (1920.0 * 1080.0);
    let scale_len = f.h as f32 / 1080.0;
    let mut raw_mask = vec![0u8; f.w * f.h];
    for y in 0..f.h {
        for x in 0..f.w {
            let idx = y * f.w + x;
            if hud[idx] == 0 {
                continue;
            }
            let (h, s, v) = f.hsv_at(x, y);
            // 放宽 V >= 48 以便抓到被半透明「开始」横幅压暗的顶排箱盖
            if (13..=34).contains(&h) && (28..=185).contains(&s) && (48..=235).contains(&v) {
                raw_mask[idx] = 1;
            }
        }
    }
    let m1 = morph_close(&raw_mask, f.w, f.h, 1);
    let m2 = morph_open(&m1, f.w, f.h, 1);
    let mut blobs = connected_components(&m2, f.w, f.h);
    let min_a = 1000.0 * scale_area;
    let max_a = 24000.0 * scale_area;
    let max_bw = 200.0 * (f.w as f32 / 1920.0);
    let max_bh = 170.0 * scale_len;
    let right_cut = (f.w as f32 * 0.87) as usize;
    // 底排箱盖中心恒在 ~54.5% 高度，屏蔽 >63% 的底栏/施法条/装饰金块，防止冒出第 5 假行挤掉顶排缺口补全
    let bot_lid_cut = f.h as f32 * 0.63;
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
fn complete_4x6_grid(mut rows: Vec<Vec<(f32, f32)>>) -> Vec<(f32, f32)> {
    if rows.len() > 4 {
        // 保留箱数最多的 4 行，再按原始从上到下顺序排回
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
            // 最小二乘拟合 pitch(y) = slope * y + intercept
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

/// 统计暗红箱体像素（归一化到 640×400 画面面积）：
/// 实测亮牌期 690~1640，落箱与静止箱期 6700~13900，可稳定区分亮牌与落箱。
fn whole_board_red(f: &Frame, hud: &[u8]) -> f32 {
    let mut red = 0u32;
    for (idx, chunk) in f.bgra.chunks_exact(4).enumerate() {
        if hud[idx] == 0 {
            continue;
        }
        let (h, s, v) = bgr_to_hsv(chunk[0], chunk[1], chunk[2]);
        if (h <= 12 || h >= 162) && s >= 65 && v >= 36 {
            red += 1;
        }
    }
    let scale640 = ((f.w * f.h) as f32 / (640.0 * 400.0)).max(1e-4);
    red as f32 / scale640
}

fn assign_grid_rc(slots: &[(f32, f32)], h: usize) -> Vec<(usize, usize)> {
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
fn looks_like_reveal(f: &Frame, hud: &[u8]) -> bool {
    let scale_area = (f.w * f.h) as f32 / (1920.0 * 1080.0);
    let mut mask = vec![0u8; f.w * f.h];
    for y in 0..f.h {
        for x in 0..f.w {
            let idx = y * f.w + x;
            if hud[idx] == 0 {
                continue;
            }
            let (_, s, v) = f.hsv_at(x, y);
            if v > 125 || (s > 120 && v > 80) {
                mask[idx] = 1;
            }
        }
    }
    let m = morph_open(&morph_close(&mask, f.w, f.h, 2), f.w, f.h, 2);
    let blobs = connected_components(&m, f.w, f.h);
    let min_a = 1200.0 * scale_area;
    let max_a = 28000.0 * scale_area;
    let count = blobs
        .iter()
        .filter(|b| (b.area as f32) >= min_a && (b.area as f32) <= max_a && b.bw < f.w / 6 && b.bh < f.h / 4)
        .count();
    count >= 12
}

// ---------------------------------------------------------------- 亮牌奖励分类

fn median_f32(vals: &mut [f32]) -> f32 {
    vals.sort_by(|a, b| a.total_cmp(b));
    vals[vals.len() / 2]
}

fn percentile_f32(vals: &mut [f32], num: usize, den: usize) -> f32 {
    vals.sort_by(|a, b| a.total_cmp(b));
    let idx = ((vals.len().saturating_sub(1)) * num) / den.max(1);
    vals[idx.min(vals.len() - 1)]
}

fn classify_reveal(frames: &[Frame], slots: &[(f32, f32)], rc: &[(usize, usize)], col_pitch: f32) -> Vec<Reward> {
    if frames.is_empty() || slots.is_empty() {
        return vec![Reward::Gold150; slots.len()];
    }
    let w = frames[0].w as f32;
    let h = frames[0].h as f32;
    let n_rows = rc.iter().map(|&(r, _)| r).max().unwrap_or(0) + 1;
    let ns = slots.len();

    // 预计算每个箱位的立放窗口（红心/500）与平躺底座窗口（蓝书）
    let mut rois = Vec::with_capacity(ns);
    for (si, &(cx, cy)) in slots.iter().enumerate() {
        let r = rc[si].0;
        let rsc = if n_rows >= 4 {
            0.72 + 0.34 * (r as f32 / (n_rows - 1).max(1) as f32)
        } else {
            1.0
        };
        let p = col_pitch * rsc;
        // 3D 透视修正：高箱盖相对地面底座向外偏，往屏幕中轴收 5.5% 才能对准底座上的奖励
        let bx = cx + (w * 0.5 - cx) * 0.055;
        let x0 = (bx - 0.24 * p).max(0.0) as usize;
        let x1 = (bx + 0.24 * p).min(w) as usize;
        let ty0 = (cy - 0.02 * p).max(0.0) as usize;
        let ty1 = (cy + 0.30 * p).min(h * 0.82) as usize;
        // 平躺底座窗口（蓝属性书），完全避开站在顶排上方的蓝光英雄（船长/拍拍/光法）
        let by0 = (cy + (0.26 - 0.04 * r as f32) * col_pitch).max(0.0) as usize;
        let by1 = (cy + (0.44 - 0.03 * r as f32) * col_pitch).min(h * 0.82) as usize;
        let tarea = ((x1.saturating_sub(x0)) * (ty1.saturating_sub(ty0))).max(1) as f32;
        let barea = ((x1.saturating_sub(x0)) * (by1.saturating_sub(by0))).max(1) as f32;
        rois.push((x0, x1, ty0, ty1, by0, by1, tarea, barea));
    }

    // 逐帧提取所有箱位特征，并按「大金币命中箱数」自动剔除镜头未就位/空底座/落箱过渡帧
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
    // 仅过滤空底座/未出奖励帧（g_hits 极低），同时保留前半段（「要牢记」横幅略压暗顶排）与后半段（横幅消退后）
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
        // 500 大金币袋在亮牌前半段可能被「要牢记」横幅压暗、后半段可能被路过英雄遮挡，取 p75 稳拿无遮挡帧
        let gf = percentile_f32(&mut gv, 3, 4);
        // 蓝书在亮牌期会原地 360° 旋转，侧对镜头时蓝色面积骤降，取 p80 捕获正对镜头帧
        let bf = percentile_f32(&mut bv, 4, 5);
        feats.push((hf, gf, bf));
        direct.push(if hf > 0.055 {
            Reward::Heart
        } else if bf > 0.032 && gf < 0.055 {
            Reward::Book
        } else if gf > 0.042 {
            Reward::Gold500
        } else {
            Reward::Gold150
        });
    }

    if slots.len() == 24 {
        return assign_rewards_conserved(&feats);
    }
    direct
}

/// 满 24 箱时按游戏固定 1 红心 + 4 属性书分配，其余 19 箱按金色面积比（实测 500 ≥ 0.061 vs 150 ≤ 0.016）
/// 直接切分 500 与 150，兼容每局 11×500/8×150 或 12×500/7×150 的实际分布。
fn assign_rewards_conserved(feats: &[(f32, f32, f32)]) -> Vec<Reward> {
    let n = feats.len();
    let mut out = vec![None; n];
    if let Some(hi) = (0..n).max_by(|&a, &b| feats[a].0.total_cmp(&feats[b].0)) {
        out[hi] = Some(Reward::Heart);
    }
    // 优先在非 500 金币格（gf <= 0.055）中按蓝色面积选 4 本属性书，防止电炎绝手蓝发/地面蓝荷花让 500 格误抢书位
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

// ---------------------------------------------------------------- 分量精确最大权匹配

type MatchEdge = (usize, usize, f32);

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
fn solve_matching(edges: &[(f32, usize, usize)]) -> Vec<MatchEdge> {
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

        // 先用贪心初始化下界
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

// ---------------------------------------------------------------- 单轮匀速直线对换求解

struct BoardCtx<'a> {
    w: usize,
    h: usize,
    pitch: f32,
    slots: &'a [(f32, f32)],
    rc: &'a [(usize, usize)],
    nbrs: &'a [(usize, usize)],
}

/// 用相邻同列距中位数估计箱子尺度，使检测/掩码窗口自动适配 16:9 / 16:10 / 21:9 与不同分辨率
fn median_col_pitch(slots: &[(f32, f32)], rc: &[(usize, usize)], fallback_w: usize) -> f32 {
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

fn patch_mean_diff(a: &[f32], b: &[f32], dims: (usize, usize), center: (f32, f32), rad: (usize, usize)) -> f32 {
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

fn solve_round(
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

    let mut dep = vec![0usize; n];
    let mut arr = vec![0usize; n];
    let mut moving = Vec::new();
    let mut mov_set = HashSet::new();
    let mut slot_stats: Vec<(usize, f32, Vec<f32>)> = Vec::with_capacity(n);

    for (s, &(cx, cy)) in slots.iter().enumerate() {
        let mut mx = 0.0f32;
        let mut first_d = None;
        let mut last_a = None;
        let mut series = Vec::with_capacity(len);
        for (k, gk) in grays.iter().enumerate() {
            let d = patch_mean_diff(gk, g_start, (w, h), (cx, cy), (rx, ry));
            series.push(d);
            if d > mx {
                mx = d;
            }
            if first_d.is_none() && d > 7.0 {
                first_d = Some(k);
            }
            if d > arr_thr {
                last_a = Some(k);
            }
        }
        if mx > move_thr {
            moving.push(s);
            mov_set.insert(s);
            dep[s] = first_d.unwrap_or(0);
            arr[s] = (last_a.unwrap_or(len - 1) + 1).min(len - 1);
        } else {
            slot_stats.push((s, mx, series));
        }
    }

    // 满 24 箱每轮必为 20 箱移动（10 对交换）；若个别移动箱被「开始」横幅压暗或英雄血条略挡导致峰值落在
    // 9.0..16.0 之间（常见 mov=19），按峰值降序补足到 20 个，避免静止掩码误屏蔽并拆散搭档
    if full_board && moving.len() < 20 {
        slot_stats.sort_by(|a, b| b.1.total_cmp(&a.1));
        for (s, mx, series) in slot_stats {
            if moving.len() >= 20 || mx <= 9.0 {
                break;
            }
            let d_thr = (mx * 0.45).min(7.0);
            let a_thr = (mx * 0.60).min(arr_thr);
            let first_d = series.iter().position(|&d| d > d_thr).unwrap_or(0);
            let last_a = series.iter().rposition(|&d| d > a_thr).unwrap_or(len - 1);
            moving.push(s);
            mov_set.insert(s);
            dep[s] = first_d;
            arr[s] = (last_a + 1).min(len - 1);
        }
    }

    // 静止箱子屏蔽掩码，防止邻格静态箱盖干扰评分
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
        if !used.contains(&s) {
            ambig[owner[s]] = true;
        }
    }
    (n_mov, n_pairs)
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

// ---------------------------------------------------------------- 主状态机线程

fn run_loop(app: AppHandle, epoch: u64) {
    let alive = || RUN_GEN.load(Ordering::SeqCst) == epoch && RUNNING.load(Ordering::SeqCst);
    let capture_guard = CaptureExcludeGuard::acquire(&app, epoch);
    let live_tags = capture_guard.active;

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
                // 放宽至 red < 4500 兼容偏红英雄站在场内；md < 9.5 避免亮牌初期英雄走动（md≈5..7.5）拖延采样起点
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
                // 用暗红箱体相对亮牌最低基线的暴涨切分落箱（普通局 1000->7000，红英雄局 3300->11000）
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
                    // 丢掉末尾可能正处于落箱过渡的帧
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
                // 防过场/提前点「洗牌」误触发落箱：真落箱期间 red 会持续 >=5000 且 ~1s 内锁箱；
                // 若 red 回落到 <4500 超过 ~0.4s，或等待超 4s 仍未锁箱，则退回 Revealing 清空旧帧重新采样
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
                // Tracking 已有 p75 > 6.0 起轮迟滞可屏蔽落箱余震，此处用 md < 3.6 留足 ~0.3s 锁箱窗口，避免错过第 1 轮
                } else if drop_saw_motion && red >= 5000.0 && mean_diff < 3.6 {
                    quiet_ticks += 1;
                    let det = detect_rest_slots(&frame, &hud);
                    if det.len() <= 24 && det.len() > best_drop_slots.len() {
                        best_drop_slots = det;
                    }
                    // 33ms 轮询：赶在落箱后仅 ~0.26s 的窗口内迅速锁定 24 箱，绝不漏掉第 1 轮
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
                        reveal_frames.clear(); // 立刻释放亮牌帧内存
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
                        // 抓屏隔离生效时立刻展示初始 24 格，并在每轮结算后刷新位置；不支持时回退到结束后再显示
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
                // 仅在箱盖窗口内算帧差 p75，免疫英雄蓝烟干扰；用真实时间 Duration 切轮，不受实际抓帧 FPS 影响
                if let Some(pg) = &prev_gray {
                    let rx = (col_pitch * 0.12).round().max(6.0) as usize;
                    let ry = (col_pitch * 0.095).round().max(5.0) as usize;
                    let mut ds: Vec<f32> = slots
                        .iter()
                        .map(|&(cx, cy)| patch_mean_diff(&gray, pg, (fw, fh), (cx, cy), (rx, ry)))
                        .collect();
                    ds.sort_by(|a, b| a.total_cmp(b));
                    let p75 = ds[(ds.len() * 3 / 4).min(ds.len() - 1)];

                    // 迟滞阈值：起轮需要 p75 > 6.0（真实洗牌瞬间跳到 30~50，彻底屏蔽落箱余震 2.2~4.5），
                    // 轮中保持 p75 > 2.0 直到全部箱子到位静止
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
                            // 仅保留 1 帧静止尾帧，避免快轮（0.47s）的 dt_s 与到达时间被静止尾帧拉长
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
    use super::*;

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
        feats[5] = (0.18, 0.0, 0.0); // heart
        for i in [0, 3, 12, 20] {
            feats[i] = (0.0, 0.017, 0.11); // books
        }
        for i in [1, 2, 4, 6, 7, 8, 9, 10, 11, 13, 14] {
            feats[i] = (0.0, 0.085, 0.0); // 11 × 500 gold
        }
        // 即使某 500 格被电炎绝手蓝发或地面蓝花污染出更高 bf，也不应抢走真实属性书位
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
        // 16 节点链：奇数边 0.60 会诱骗贪心，偶数边 0.55×8 = 4.40 > 0.60×7 = 4.20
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
            vec![(164.0, 51.0), (288.0, 51.0), (475.0, 51.0)], // 缺 3 个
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
            vec![(164.0, 50.0), (226.0, 50.0), (350.0, 50.0), (412.0, 50.0), (475.0, 50.0)], // 缺 (0,2)
            vec![(146.0, 94.0), (218.0, 94.0), (286.0, 94.0), (354.0, 94.0), (427.0, 94.0), (493.0, 94.0)],
            vec![(126.0, 148.0), (204.0, 148.0), (282.0, 148.0), (356.0, 148.0), (436.0, 148.0), (513.0, 148.0)],
            vec![(98.0, 218.0), (187.0, 218.0), (278.0, 218.0), (362.0, 218.0), (451.0, 218.0), (541.0, 218.0)],
            vec![(240.0, 265.0)], // 底部干扰假行
        ];
        let got = complete_4x6_grid(rows);
        assert_eq!(got.len(), 24);
        assert!((got[2].0 - 288.0).abs() < 8.0);
        assert!(got.iter().all(|&(_, y)| y < 230.0));
    }
}
