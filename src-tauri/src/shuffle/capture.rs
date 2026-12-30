//! Windows GDI 抓屏、色彩空间转换与 `WDA_EXCLUDEFROMCAPTURE` 抓屏隔离守卫。

use std::sync::atomic::Ordering;

use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{CloseHandle, HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, COLORONCOLOR, ClientToScreen, CreateCompatibleDC,
    CreateDIBSection, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, HBITMAP, HDC, HGDIOBJ,
    ReleaseDC, SRCCOPY, SelectObject, SetStretchBltMode, StretchBlt,
};
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClientRect, GetForegroundWindow, GetWindowThreadProcessId, SetWindowDisplayAffinity,
    WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
};
use windows::core::PWSTR;

use super::RUN_GEN;
use crate::log::Level;
use crate::logf;

/// 降采样宽度（2K / 1080p 统一压到此宽度，既快又保住顶排箱盖精度）
pub(super) const CAP_W: usize = 640;

pub(super) struct Frame {
    pub w: usize,
    pub h: usize,
    /// BGRA 像素（顶行在前）
    pub bgra: Vec<u8>,
}

impl Frame {
    #[inline]
    fn idx(&self, x: usize, y: usize) -> usize {
        (y * self.w + x) * 4
    }

    #[inline]
    pub(super) fn hsv_at(&self, x: usize, y: usize) -> (u8, u8, u8) {
        let i = self.idx(x, y);
        bgr_to_hsv(self.bgra[i], self.bgra[i + 1], self.bgra[i + 2])
    }

    pub(super) fn to_gray(&self) -> Vec<f32> {
        let mut out = Vec::with_capacity(self.w * self.h);
        for chunk in self.bgra.chunks_exact(4) {
            out.push(0.114 * chunk[0] as f32 + 0.587 * chunk[1] as f32 + 0.299 * chunk[2] as f32);
        }
        out
    }

    pub(super) fn to_hsv(&self) -> Vec<(u8, u8, u8)> {
        let mut out = Vec::with_capacity(self.w * self.h);
        for chunk in self.bgra.chunks_exact(4) {
            out.push(bgr_to_hsv(chunk[0], chunk[1], chunk[2]));
        }
        out
    }

    pub(super) fn to_chest_fg_from_hsv(hsv: &[(u8, u8, u8)], hud: &[u8]) -> Vec<u8> {
        let mut out = vec![0u8; hsv.len()];
        for (idx, &(h, s, v)) in hsv.iter().enumerate() {
            if hud[idx] == 0 {
                continue;
            }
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
pub(super) fn bgr_to_hsv(b: u8, g: u8, r: u8) -> (u8, u8, u8) {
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

/// 控制覆盖层窗口是否对系统抓屏（含我们自己的 `GetDC(None)`）不可见：
/// 追踪期间开启 `WDA_EXCLUDEFROMCAPTURE` 后，用户肉眼可实时看到每轮标签，但抓屏只拍到纯净的 Dota 2 画面，
/// 彻底避免自身标签污染帧差与前景掩码；定格或停止后恢复 `WDA_NONE`，不干扰用户后续截图/录屏。
pub(super) fn set_overlay_capture_excluded(app: &AppHandle, exclude: bool) -> bool {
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

pub(super) struct CaptureExcludeGuard {
    app: AppHandle,
    epoch: u64,
    pub active: bool,
}

impl CaptureExcludeGuard {
    pub(super) fn acquire(app: &AppHandle, epoch: u64) -> Self {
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

/// 复用 GDI 内存 DC 与 DIBSection，避免 30fps 追踪期间反复创建/销毁内核 GDI 对象；
/// 仅在目标尺寸 `(dw, dh)` 变化时重建，线程退出由 `Drop` 成对释放。
pub(super) struct ScreenCapturer {
    hdc_mem: HDC,
    hbmp: HBITMAP,
    old_obj: HGDIOBJ,
    bits: *mut core::ffi::c_void,
    dw: i32,
    dh: i32,
}

impl ScreenCapturer {
    pub(super) fn new() -> Self {
        Self {
            hdc_mem: HDC::default(),
            hbmp: HBITMAP::default(),
            old_obj: HGDIOBJ::default(),
            bits: std::ptr::null_mut(),
            dw: 0,
            dh: 0,
        }
    }

    fn release_dib(&mut self) {
        // SAFETY: 所有 GDI 句柄均由本实例创建且按选回旧对象 → 删除位图 → 删除内存 DC 顺序成对释放
        unsafe {
            if !self.hdc_mem.0.is_null() {
                if !self.old_obj.0.is_null() {
                    SelectObject(self.hdc_mem, self.old_obj);
                    self.old_obj = HGDIOBJ::default();
                }
                if !self.hbmp.0.is_null() {
                    let _ = DeleteObject(self.hbmp);
                    self.hbmp = HBITMAP::default();
                }
                let _ = DeleteDC(self.hdc_mem);
                self.hdc_mem = HDC::default();
            }
        }
        self.bits = std::ptr::null_mut();
        self.dw = 0;
        self.dh = 0;
    }

    fn ensure_dib(&mut self, hdc_scr: HDC, dw: i32, dh: i32) -> bool {
        if !self.hdc_mem.0.is_null() && !self.bits.is_null() && self.dw == dw && self.dh == dh {
            return true;
        }
        self.release_dib();
        // SAFETY: 在调用方有效 `hdc_scr` 上创建兼容内存 DC 与自顶向下 32 位 DIBSection
        unsafe {
            let hdc_mem = CreateCompatibleDC(hdc_scr);
            if hdc_mem.0.is_null() {
                return false;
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
                return false;
            };
            if bits.is_null() {
                let _ = DeleteObject(hbmp);
                let _ = DeleteDC(hdc_mem);
                return false;
            }
            let old_obj = SelectObject(hdc_mem, hbmp);
            SetStretchBltMode(hdc_mem, COLORONCOLOR);
            self.hdc_mem = hdc_mem;
            self.hbmp = hbmp;
            self.old_obj = old_obj;
            self.bits = bits;
            self.dw = dw;
            self.dh = dh;
            true
        }
    }

    /// 抓取 Dota 2 客户区并直接降采样到 `CAP_W` 宽
    pub(super) fn capture_dota_frame(&mut self) -> Option<Frame> {
        let (sx, sy, sw, sh) = dota_client_rect()?;
        let dw = CAP_W as i32;
        let dh = ((sh as f64 * CAP_W as f64) / sw as f64).round().max(1.0) as i32;

        // SAFETY: 每次调用按需取/放桌面 DC，不长持系统公共 DC；像素拷贝在 `ensure_dib` 校验有效后完成
        unsafe {
            let hdc_scr = GetDC(None);
            if hdc_scr.0.is_null() {
                return None;
            }
            let frame = if self.ensure_dib(hdc_scr, dw, dh) {
                let ok = StretchBlt(self.hdc_mem, 0, 0, dw, dh, hdc_scr, sx, sy, sw, sh, SRCCOPY).as_bool();
                if ok {
                    let len = (dw * dh * 4) as usize;
                    let slice = std::slice::from_raw_parts(self.bits as *const u8, len);
                    Some(Frame {
                        w: dw as usize,
                        h: dh as usize,
                        bgra: slice.to_vec(),
                    })
                } else {
                    None
                }
            } else {
                None
            };
            ReleaseDC(None, hdc_scr);
            frame
        }
    }
}

impl Drop for ScreenCapturer {
    fn drop(&mut self) {
        self.release_dib();
    }
}
