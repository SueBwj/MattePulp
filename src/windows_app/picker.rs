//! Modeless Win32 picker. Native radio buttons own keyboard, accessibility
//! and check state. Only their client area is painted by the app.
use super::finish::{BACKGROUNDS, LIMITS, PRESETS};
use super::paper::{self, Button, Palette, Selection, Swatch};
use super::{
    commit_paper, locale, preview_paper, tex_idx, Paper, Tone, ID_TEX_BASE, ID_TONE_BASE, KINDS,
    MAX_STRENGTH,
};
use locale::Language;
use std::cell::Cell;
use std::sync::LazyLock;
use std::time::Instant;
use windows::core::{w, Result, PCWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW};
use windows::Win32::UI::HiDpi::*;
use windows::Win32::UI::Shell::{
    DefSubclassProc, RemoveWindowSubclass, SHRegGetBoolUSValueW, SetWindowSubclass,
};
use windows::Win32::UI::WindowsAndMessaging::*;

const TIMER: usize = 1;
const DRAG: usize = 2;
const PAPER_LABEL: i32 = 2004;
const HINT: i32 = 2005;
const FINISH_LABEL: i32 = 2010;
const FINISH: i32 = 2011;
const RESTORE: i32 = 2012;
const BG_LABEL: i32 = 2013;
const BG: i32 = 2014;
const ADVANCED: i32 = 2017;
const KNOB: i32 = 2020;
const NAME: i32 = 2030;
const VALUE: i32 = 2040;

struct FinishCopy {
    finish: &'static str,
    presets: [&'static str; 6],
    background: &'static str,
    modes: [&'static str; 3],
    advanced: &'static str,
    restore: &'static str,
    knobs: [&'static str; 6],
}

fn finish_copy(language: Language) -> FinishCopy {
    match language {
        Language::ZhHans => FinishCopy {
            finish: "质感",
            presets: [
                "原版",
                "明暗适配",
                "细腻低噪",
                "粗颗粒",
                "自然长纤",
                "自定义",
            ],
            background: "底色",
            modes: ["跟随系统", "浅底", "深底"],
            advanced: "高级调节  ›",
            restore: "恢复原版",
            knobs: [
                "纹理尺度",
                "颗粒反差",
                "纸底浓度",
                "纤维密度",
                "明暗适配",
                "颗粒柔化",
            ],
        },
        Language::En => FinishCopy {
            finish: "Finish",
            presets: [
                "Original",
                "Light / dark adaptive",
                "Fine, low noise",
                "Coarse grain",
                "Natural long fibers",
                "Custom",
            ],
            background: "Backdrop",
            modes: ["System", "Light", "Dark"],
            advanced: "Advanced  ›",
            restore: "Restore original",
            knobs: [
                "Texture scale",
                "Grain contrast",
                "Paper opacity",
                "Fiber density",
                "Light / dark adaptation",
                "Grain softening",
            ],
        },
    }
}

fn preview_hint(language: Language, hidden: bool) -> &'static str {
    match (language, hidden) {
        (Language::ZhHans, false) => "当前为预览。保存时会一并保留各张纸的改动。",
        (Language::ZhHans, true) => "强度为 0%，纸纹已隐藏。保存时会一并保留各张纸的改动。",
        (Language::En, false) => "Preview only. Save keeps changes for each paper.",
        (Language::En, true) => "Hidden at 0%. Save keeps changes for each paper.",
    }
}

const FIRST: i32 = ID_TEX_BASE as i32;
const FIRST_TONE: i32 = ID_TONE_BASE as i32;
const TONE_LABEL: i32 = 2000;
const INTENSITY_LABEL: i32 = 2001;
const SLIDER: i32 = 2002;
const PERCENT: i32 = 2003;

// The Windows backend links comctl32 for its subclass helpers. Register the
// native trackbar class and use its commctrl.h messages here as well.
#[repr(C)]
struct CommonControls {
    size: u32,
    classes: u32,
}

#[link(name = "comctl32")]
unsafe extern "system" {
    fn InitCommonControlsEx(controls: *const CommonControls) -> BOOL;
}

// user32 mouse tracking, without requiring the full input bindings.
#[repr(C)]
struct MouseTracking {
    size: u32,
    flags: u32,
    hwnd: HWND,
    hover_time: u32,
}

#[link(name = "user32")]
unsafe extern "system" {
    fn TrackMouseEvent(event: *mut MouseTracking) -> BOOL;
}

const WM_MOUSELEAVE: u32 = 0x02a3;
const TME_LEAVE: u32 = 2;
const ICC_BAR_CLASSES: u32 = 4;
const TBS_AUTOTICKS: u32 = 1;
const TBM_GETPOS: u32 = WM_USER;
const TBM_SETPOS: u32 = WM_USER + 5;
const TBM_SETRANGEMIN: u32 = WM_USER + 7;
const TBM_SETRANGEMAX: u32 = WM_USER + 8;
const TBM_SETTICFREQ: u32 = WM_USER + 20;

static SWATCHES: LazyLock<[Swatch; KINDS.len()]> = LazyLock::new(paper::swatches);

#[derive(Clone, Copy)]
struct Panel {
    hwnd: HWND,
    palette: Palette,
    selection: Selection,
    language: Language,
    expanded: bool,
    pending: bool,
    scale: i32,
    font: HFONT,
    value_font: HFONT,
    hovered: Option<HWND>,
    draft: Paper,
}

thread_local! {
    static PANEL: Cell<Option<Panel>> = const { Cell::new(None) };
}

pub fn handle() -> Option<HWND> {
    PANEL.get().map(|panel| panel.hwnd)
}

unsafe fn palette() -> Palette {
    let mut contrast = HIGHCONTRASTW {
        cbSize: size_of::<HIGHCONTRASTW>() as _,
        ..Default::default()
    };
    if SystemParametersInfoW(
        SPI_GETHIGHCONTRAST,
        contrast.cbSize,
        Some(std::ptr::addr_of_mut!(contrast).cast()),
        SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
    )
    .is_ok()
        && contrast.dwFlags.contains(HCF_HIGHCONTRASTON)
    {
        let rgb = |index| {
            let [r, g, b, _] = GetSysColor(index).to_le_bytes();
            [r, g, b]
        };
        let background = rgb(COLOR_WINDOW);
        let text = rgb(COLOR_WINDOWTEXT);
        return Palette {
            background,
            surface: background,
            text,
            ink: text,
            edge: text,
            high_contrast: true,
        };
    }
    if SHRegGetBoolUSValueW(
        w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
        w!("AppsUseLightTheme"),
        false,
        true,
    )
    .as_bool()
    {
        paper::LIGHT
    } else {
        paper::DARK
    }
}

pub(super) unsafe fn system_dark() -> bool {
    let [r, g, b] = palette().background;
    (u32::from(r) * 299 + u32::from(g) * 587 + u32::from(b) * 114) < 128000
}

pub(super) fn refresh_sample() {
    if let Some(panel) = PANEL.get() {
        unsafe {
            redraw(panel.hwnd, panel.selection.index);
        }
    }
}

unsafe fn animations() -> bool {
    let mut enabled = FALSE;
    SystemParametersInfoW(
        SPI_GETCLIENTAREAANIMATION,
        0,
        Some(std::ptr::addr_of_mut!(enabled).cast()),
        SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
    )
    .is_ok()
        && enabled.as_bool()
}

pub unsafe fn open(owner: HWND, language: Language, draft: Paper) -> Result<()> {
    if let Some(dialog) = handle() {
        let _ = SetForegroundWindow(dialog);
        return Ok(());
    }
    InitCommonControlsEx(&CommonControls {
        size: size_of::<CommonControls>() as u32,
        classes: ICC_BAR_CLASSES,
    })
    .ok()?;
    let index = tex_idx(draft.texture);
    LazyLock::force(&SWATCHES);
    let instance = HINSTANCE(GetModuleHandleW(PCWSTR::null())?.0);
    // DWORD-aligned DLGTEMPLATE with no menu, class override or template items.
    // Create the controls in physical pixels once the monitor DPI is known.
    let style = WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_CLIPCHILDREN;
    let template = [style.0 | DS_CENTER as u32, 0, 0, 0, 0, 0];
    let hwnd = CreateDialogIndirectParamW(
        instance,
        template.as_ptr().cast(),
        owner,
        Some(dialog_proc),
        LPARAM(0),
    )?;
    PANEL.set(Some(Panel {
        hwnd,
        palette: palette(),
        selection: Selection::restored(index),
        language,
        expanded: false,
        pending: false,
        scale: 96,
        font: HFONT::default(),
        value_font: HFONT::default(),
        hovered: None,
        draft,
    }));
    if let Err(error) = populate(hwnd, instance, language, draft) {
        let _ = DestroyWindow(hwnd);
        return Err(error);
    }
    let _ = ShowWindow(hwnd, SW_SHOW);
    let _ = SetForegroundWindow(hwnd);
    focus(hwnd, index);
    Ok(())
}

unsafe fn populate(
    hwnd: HWND,
    instance: HINSTANCE,
    language: Language,
    draft: Paper,
) -> Result<()> {
    let _ = SetDialogDpiChangeBehavior(hwnd, DDC_DISABLE_ALL, DDC_DISABLE_ALL);
    let copy = locale::menu_copy(language);
    crate::tray::set_window_title(hwnd, copy.picker_title);
    let add = |class: PCWSTR, id: i32, title: &str, style: WINDOW_STYLE| -> Result<HWND> {
        let text: Vec<_> = title.encode_utf16().chain(Some(0)).collect();
        let child = CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            class,
            PCWSTR(text.as_ptr()),
            WS_CHILD | WS_VISIBLE | style,
            0,
            0,
            0,
            0,
            hwnd,
            HMENU(id as usize as _),
            instance,
            None,
        )?;
        if id != FINISH && slider_limits(id).is_none() {
            SetWindowSubclass(child, Some(control_proc), 1, 0).ok()?;
        }
        Ok(child)
    };
    let radio = |base, i: usize, title: &str, selected| -> Result<()> {
        let mut style = WINDOW_STYLE(BS_AUTORADIOBUTTON as u32);
        if i == 0 {
            style |= WS_GROUP;
        }
        if selected {
            style |= WS_TABSTOP;
        }
        let child = add(w!("BUTTON"), base + i as i32, title, style)?;
        if selected {
            SendMessageW(child, BM_SETCHECK, WPARAM(1), LPARAM(0));
        }
        Ok(())
    };
    add(w!("STATIC"), PAPER_LABEL, copy.texture_menu, WS_GROUP)?;
    add(
        w!("STATIC"),
        HINT,
        preview_hint(language, draft.opacity_tenths == 0),
        WINDOW_STYLE::default(),
    )?;
    for (i, kind) in KINDS.iter().enumerate() {
        radio(
            FIRST,
            i,
            &locale::texture_label(language, i),
            *kind == draft.texture,
        )?;
    }
    add(w!("STATIC"), TONE_LABEL, copy.tone_menu, WS_GROUP)?;
    for (i, tone) in Tone::ALL.iter().enumerate() {
        radio(FIRST_TONE, i, copy.tones[i], *tone == draft.tone)?;
    }
    add(w!("STATIC"), INTENSITY_LABEL, copy.intensity_menu, WS_GROUP)?;
    let slider = add(
        w!("msctls_trackbar32"),
        SLIDER,
        copy.intensity_menu,
        WS_TABSTOP | WS_GROUP | WINDOW_STYLE(TBS_AUTOTICKS),
    )?;
    let percent = paper::percent(draft.opacity_tenths);
    SendMessageW(
        slider,
        TBM_SETRANGEMAX,
        WPARAM(0),
        LPARAM(MAX_STRENGTH as isize),
    );
    SendMessageW(slider, TBM_SETTICFREQ, WPARAM(10), LPARAM(0));
    SendMessageW(slider, TBM_SETPOS, WPARAM(1), LPARAM(percent as isize));
    add(
        w!("STATIC"),
        PERCENT,
        &format!("{percent}%"),
        WINDOW_STYLE::default(),
    )?;
    let labels = finish_copy(language);
    add(w!("STATIC"), FINISH_LABEL, labels.finish, WS_GROUP)?;
    let combo = add(
        w!("COMBOBOX"),
        FINISH,
        "",
        WS_TABSTOP | WS_VSCROLL | WINDOW_STYLE(CBS_DROPDOWNLIST as u32),
    )?;
    for name in labels.presets {
        let text: Vec<_> = name.encode_utf16().chain(Some(0)).collect();
        if SendMessageW(combo, CB_ADDSTRING, WPARAM(0), LPARAM(text.as_ptr() as _)).0 < 0 {
            return Err(windows::core::Error::from(E_OUTOFMEMORY));
        }
    }
    add(w!("BUTTON"), RESTORE, labels.restore, WS_TABSTOP | WS_GROUP)?;
    add(w!("STATIC"), BG_LABEL, labels.background, WS_GROUP)?;
    for (i, mode) in BACKGROUNDS.iter().enumerate() {
        radio(BG, i, labels.modes[i], *mode == draft.finish().appearance)?;
    }
    add(
        w!("BUTTON"),
        ADVANCED,
        labels.advanced,
        WS_TABSTOP | WS_GROUP | WINDOW_STYLE((BS_AUTOCHECKBOX | BS_PUSHLIKE) as u32),
    )?;
    for (index, &(min, max)) in LIMITS.iter().enumerate() {
        let i = index as i32;
        add(w!("STATIC"), NAME + i, labels.knobs[index], WS_GROUP)?;
        let slider = add(
            w!("msctls_trackbar32"),
            KNOB + i,
            labels.knobs[index],
            WS_TABSTOP | WINDOW_STYLE(TBS_AUTOTICKS),
        )?;
        SendMessageW(slider, TBM_SETRANGEMAX, WPARAM(0), LPARAM(max as _));
        SendMessageW(slider, TBM_SETRANGEMIN, WPARAM(0), LPARAM(min as _));
        SendMessageW(slider, TBM_SETTICFREQ, WPARAM(10), LPARAM(0));
        add(w!("STATIC"), VALUE + i, "", WINDOW_STYLE::default())?;
    }
    sync_finish(hwnd, draft);
    let (cancel, ok) = match language {
        Language::ZhHans => ("取消", "保存"),
        Language::En => ("Cancel", "Save"),
    };
    add(
        w!("BUTTON"),
        IDOK.0,
        ok,
        WS_TABSTOP | WS_GROUP | WINDOW_STYLE(BS_DEFPUSHBUTTON as u32),
    )?;
    add(w!("BUTTON"), IDCANCEL.0, cancel, WS_TABSTOP)?;
    SendMessageW(hwnd, DM_SETDEFID, WPARAM(IDOK.0 as usize), LPARAM(0));
    layout(hwnd, GetDpiForWindow(hwnd), None)
}

unsafe fn delete_fonts(fonts: [HFONT; 2]) {
    for font in fonts {
        if !font.0.is_null() {
            let _ = DeleteObject(font);
        }
    }
}

unsafe fn layout(hwnd: HWND, dpi: u32, suggested: Option<RECT>) -> Result<()> {
    // The top-left corner can still be on the previous monitor while dragging.
    let monitor = if let Some(rect) = suggested {
        MonitorFromRect(&rect, MONITOR_DEFAULTTONEAREST)
    } else {
        let mut cursor = POINT::default();
        let _ = GetCursorPos(&mut cursor);
        MonitorFromPoint(cursor, MONITOR_DEFAULTTONEAREST)
    };
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as _,
        ..Default::default()
    };
    GetMonitorInfoW(monitor, &mut info).ok()?;
    let work = info.rcWork;
    let mut frame = RECT::default();
    AdjustWindowRectExForDpi(
        &mut frame,
        WINDOW_STYLE(GetWindowLongW(hwnd, GWL_STYLE) as _),
        false,
        WINDOW_EX_STYLE::default(),
        dpi,
    )?;
    let (border_w, border_h) = (frame.right - frame.left, frame.bottom - frame.top);
    let mut metrics = NONCLIENTMETRICSW {
        cbSize: size_of::<NONCLIENTMETRICSW>() as _,
        ..Default::default()
    };
    SystemParametersInfoForDpi(
        SPI_GETNONCLIENTMETRICS.0,
        metrics.cbSize,
        Some(std::ptr::addr_of_mut!(metrics).cast()),
        0,
        dpi,
    )?;
    let expanded = PANEL.get().is_some_and(|p| p.expanded);
    let scale = paper::layout_dpi(
        dpi as i32,
        metrics.lfMessageFont.lfHeight.abs(),
        work.right - work.left - border_w,
        work.bottom - work.top - border_h,
        expanded,
    );
    let px = |n: i32| (n * scale + 48) / 96;
    let (width, height) = (
        px(paper::WIDTH + if expanded { paper::EXTRA } else { 0 }) + border_w,
        px(paper::HEIGHT) + border_h,
    );
    let mut pt = suggested
        .map(|r| POINT {
            x: r.left,
            y: r.top,
        })
        .unwrap_or(POINT {
            x: (work.left + work.right - width) / 2,
            y: (work.top + work.bottom - height) / 2,
        });
    pt.x = pt.x.min(work.right - width).max(work.left);
    pt.y = pt.y.min(work.bottom - height).max(work.top);
    let flags = SWP_NOZORDER | SWP_NOACTIVATE;
    SetWindowPos(hwnd, None, pt.x, pt.y, width, height, flags)?;
    // Moving onto the tray monitor may already have triggered WM_DPICHANGED.
    if GetDpiForWindow(hwnd) != dpi {
        return Ok(());
    }
    let place = |id, x, y, w, h| {
        SetWindowPos(
            GetDlgItem(hwnd, id)?,
            None,
            px(x),
            px(y),
            px(w),
            px(h),
            flags,
        )
    };
    let combo = GetDlgItem(hwnd, FINISH)?;
    // Keep the system face, charset and rendering preferences. The same
    // scale caps both the text and its hit target on a short monitor.
    let Some(mut panel) = PANEL.get() else {
        return Ok(());
    };
    let mut face = metrics.lfMessageFont;
    face.lfHeight = -px(13);
    let font = CreateFontIndirectW(&face);
    face.lfHeight = -px(16);
    face.lfWeight = FW_SEMIBOLD.0 as _;
    let value_font = CreateFontIndirectW(&face);
    if font.0.is_null() || value_font.0.is_null() {
        delete_fonts([font, value_font]);
        return Err(windows::core::Error::from(E_OUTOFMEMORY));
    }
    panel.scale = scale;
    let old = [panel.font, panel.value_font];
    panel.font = font;
    panel.value_font = value_font;
    PANEL.set(Some(panel));
    SendMessageW(combo, WM_SETFONT, WPARAM(font.0 as _), LPARAM(1));
    delete_fonts(old);

    place(PAPER_LABEL, 16, 6, 84, 30)?;
    place(HINT, 108, 6, 412, 30)?;
    for i in 0..KINDS.len() as i32 {
        let (x, y) = paper::card_origin(i);
        place(FIRST + i, x, y, paper::CARD_WIDTH, paper::CARD_HEIGHT)?;
    }
    place(TONE_LABEL, 16, 260, 84, 32)?;
    place(BG_LABEL, 16, 384, 84, 32)?;
    for i in 0..3 {
        place(FIRST_TONE + i, 108 + i * 140, 260, 132, 32)?;
        place(BG + i, 108 + i * 140, 384, 132, 32)?;
    }
    place(INTENSITY_LABEL, 16, 300, 84, 36)?;
    place(SLIDER, 108, 300, 344, 36)?;
    place(PERCENT, 456, 300, 64, 36)?;
    place(FINISH_LABEL, 16, 344, 84, 32)?;
    place(FINISH, 108, 348, 272, 192)?;
    place(RESTORE, 388, 344, 132, 32)?;
    place(ADVANCED, 16, 436, 156, 34)?;
    for i in 0..6 {
        let y = 8 + i * 70;
        if expanded {
            place(NAME + i, 552, y, 220, 26)?;
            place(VALUE + i, 776, y, 64, 26)?;
            place(KNOB + i, 552, y + 26, 288, 36)?;
        }
        for id in [NAME + i, VALUE + i, KNOB + i] {
            let _ = ShowWindow(
                GetDlgItem(hwnd, id)?,
                if expanded { SW_SHOWNA } else { SW_HIDE },
            );
        }
    }
    let right = paper::WIDTH - 16 + if expanded { paper::EXTRA } else { 0 };
    place(IDOK.0, right - 208, 436, 100, 34)?;
    place(IDCANCEL.0, right - 100, 436, 100, 34)?;
    let _ = RedrawWindow(hwnd, None, None, RDW_INVALIDATE | RDW_ALLCHILDREN);
    Ok(())
}

unsafe fn focus(hwnd: HWND, index: usize) {
    if let Ok(button) = GetDlgItem(hwnd, FIRST + index as i32) {
        SendMessageW(hwnd, WM_NEXTDLGCTL, WPARAM(button.0 as usize), LPARAM(1));
    }
}

pub unsafe fn translate(msg: &MSG) -> bool {
    let Some(hwnd) = handle() else { return false };
    if msg.message == WM_KEYDOWN && GetParent(msg.hwnd) == Ok(hwnd) {
        let id = GetDlgCtrlID(msg.hwnd);
        if msg.wParam.0 == 0x1b {
            let _ = DestroyWindow(hwnd);
            return true;
        }
        if let Some((min, max)) = slider_limits(id) {
            let current = SendMessageW(msg.hwnd, TBM_GETPOS, WPARAM(0), LPARAM(0)).0;
            let next = match msg.wParam.0 {
                0x25 | 0x28 => Some(current - 1),
                0x26 | 0x27 => Some(current + 1),
                _ => None,
            };
            if let Some(next) = next {
                let next = next.clamp(min as isize, max as isize);
                SendMessageW(msg.hwnd, TBM_SETPOS, WPARAM(1), LPARAM(next));
                update_slider(msg.hwnd, false);
                return true;
            }
        }
        let index = id - FIRST;
        if (0..KINDS.len() as i32).contains(&index) {
            // Left/right follow reading order. Up/down stay in the column.
            let delta = match msg.wParam.0 {
                0x25 => -1,
                0x26 => -paper::COLUMNS,
                0x27 => 1,
                0x28 => paper::COLUMNS,
                _ => 0,
            };
            if delta != 0 {
                let next = (index + delta).rem_euclid(KINDS.len() as i32);
                // This key bypasses IsDialogMessage, so reveal the keyboard
                // focus cue even when the picker was opened with the mouse.
                SendMessageW(
                    hwnd,
                    WM_CHANGEUISTATE,
                    WPARAM((UIS_CLEAR | (UISF_HIDEFOCUS << 16)) as usize),
                    LPARAM(0),
                );
                focus(hwnd, next as usize);
                SendDlgItemMessageW(hwnd, FIRST + next, BM_CLICK, WPARAM(0), LPARAM(0));
                return true;
            }
        }
    }
    IsDialogMessageW(hwnd, msg).as_bool()
}

unsafe fn redraw(hwnd: HWND, index: usize) {
    if let Ok(button) = GetDlgItem(hwnd, FIRST + index as i32) {
        let _ = InvalidateRect(button, None, false);
    }
}

unsafe fn select(mut panel: Panel, index: usize) {
    let old = panel.selection.index;
    if old == index {
        return;
    }
    let _ = KillTimer(panel.hwnd, TIMER);
    panel.draft.texture = KINDS[index];
    sync_finish(panel.hwnd, panel.draft);
    preview(panel);
    panel.pending = false;
    // Start the clock after the synchronous overlay preview, not before it.
    let animate = animations() && SetTimer(panel.hwnd, TIMER, 16, None) != 0;
    panel.selection.select(index, animate, Instant::now());
    PANEL.set(Some(panel));
    redraw(panel.hwnd, old);
    redraw(panel.hwnd, index);
}

fn slider_limits(id: i32) -> Option<(u8, u8)> {
    if id == SLIDER {
        Some((0, MAX_STRENGTH as u8))
    } else {
        LIMITS.get((id - KNOB) as usize).copied()
    }
}

unsafe fn sync_finish(hwnd: HWND, draft: Paper) {
    let finish = draft.finish();
    let selected = PRESETS
        .iter()
        .position(|&p| p == finish.preset)
        .unwrap_or(0);
    SendDlgItemMessageW(hwnd, FINISH, CB_SETCURSEL, WPARAM(selected), LPARAM(0));
    for (i, &mode) in BACKGROUNDS.iter().enumerate() {
        SendDlgItemMessageW(
            hwnd,
            BG + i as i32,
            BM_SETCHECK,
            WPARAM((mode == finish.appearance) as _),
            LPARAM(0),
        );
    }
    for (i, value) in finish.controls().into_iter().enumerate() {
        SendDlgItemMessageW(
            hwnd,
            KNOB + i as i32,
            TBM_SETPOS,
            WPARAM(1),
            LPARAM(value as _),
        );
        set_percent(hwnd, VALUE + i as i32, value.into());
    }
}

unsafe fn set_percent(hwnd: HWND, id: i32, value: u32) {
    if let Ok(label) = GetDlgItem(hwnd, id) {
        crate::tray::set_window_title(label, &format!("{value}%"));
        let _ = InvalidateRect(label, None, false);
    }
}

fn preview(mut panel: Panel) {
    if panel.pending {
        unsafe {
            let _ = KillTimer(panel.hwnd, DRAG);
        }
        panel.pending = false;
    }
    panel.selection.confirming = false;
    PANEL.set(Some(panel));
    preview_paper(Some(panel.draft));
}

unsafe fn update_slider(slider: HWND, dragging: bool) {
    let Some(mut panel) = PANEL.get() else { return };
    let id = GetDlgCtrlID(slider);
    let Some((min, max)) = slider_limits(id) else {
        return;
    };
    let value = SendMessageW(slider, TBM_GETPOS, WPARAM(0), LPARAM(0))
        .0
        .clamp(min as _, max as _) as u8;
    let mut draft = panel.draft;
    if id == SLIDER {
        if paper::move_slider(&mut draft.opacity_tenths, value.into()) {
            set_percent(panel.hwnd, PERCENT, value.into());
            if (value == 0) != (panel.draft.opacity_tenths == 0) {
                if let Ok(hint) = GetDlgItem(panel.hwnd, HINT) {
                    crate::tray::set_window_title(hint, preview_hint(panel.language, value == 0));
                    let _ = InvalidateRect(hint, None, false);
                }
            }
        }
    } else {
        let knob = (id - KNOB) as usize;
        if draft.finish().controls()[knob] != value {
            draft.finishes.adjust(panel.selection.index, knob, value);
            SendDlgItemMessageW(
                panel.hwnd,
                FINISH,
                CB_SETCURSEL,
                WPARAM(PRESETS.len() - 1),
                LPARAM(0),
            );
            set_percent(panel.hwnd, VALUE + knob as i32, value.into());
        }
    }
    if draft == panel.draft && !panel.pending {
        return;
    }
    panel.draft = draft;
    panel.selection.confirming = false;
    // Coalesce thumb tracking without deferring keyboard steps or the final position.
    if dragging && (panel.pending || SetTimer(panel.hwnd, DRAG, 24, None) != 0) {
        panel.pending = true;
        PANEL.set(Some(panel));
    } else {
        preview(panel);
    }
}

unsafe fn confirm(panel: Panel) {
    let result = commit_paper(Some(panel.draft));
    let _ = DestroyWindow(panel.hwnd);
    match result {
        Ok(changed) => {
            let message = match (panel.language, changed) {
                (Language::ZhHans, true) => w!("纸纹设置已保存。"),
                (Language::ZhHans, false) => w!("纸纹设置未更改。"),
                (Language::En, true) => w!("Paper settings saved."),
                (Language::En, false) => w!("Paper settings unchanged."),
            };
            let _ = MessageBoxW(None, message, w!("MattePulp"), MB_ICONINFORMATION);
        }
        Err(error) => {
            super::report_save(Err(error));
        }
    }
}

unsafe extern "system" fn dialog_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> isize {
    let Some(mut panel) = PANEL.get().filter(|p| p.hwnd == hwnd) else {
        return 0;
    };
    match msg {
        WM_HSCROLL if lp.0 != 0 => {
            update_slider(HWND(lp.0 as _), wp.0 as u16 == SB_THUMBTRACK.0 as u16);
        }
        WM_TIMER if wp.0 == DRAG => {
            if panel.pending {
                preview(panel);
            }
        }
        WM_COMMAND if wp.0 as u16 as i32 == FINISH => {
            let event = (wp.0 >> 16) as u32;
            if matches!(event, CBN_SELCHANGE | CBN_CLOSEUP) {
                let selected =
                    SendDlgItemMessageW(hwnd, FINISH, CB_GETCURSEL, WPARAM(0), LPARAM(0)).0;
                if let Some(&preset) = PRESETS.get(selected as usize) {
                    if preset != panel.draft.finish().preset {
                        panel.draft.finishes.choose(panel.selection.index, preset);
                        sync_finish(hwnd, panel.draft);
                        preview(panel);
                    }
                }
            }
        }
        WM_COMMAND if wp.0 >> 16 == BN_CLICKED as usize => {
            let id = wp.0 as u16 as i32;
            if is_paper(id) {
                select(panel, (id - FIRST) as usize);
            } else if let Some(&tone) = Tone::ALL.get((id - FIRST_TONE) as usize) {
                panel.draft.tone = tone;
                preview(panel);
                for i in 0..Tone::ALL.len() as i32 {
                    if let Ok(button) = GetDlgItem(hwnd, FIRST_TONE + i) {
                        let _ = InvalidateRect(button, None, false);
                    }
                }
            } else if let Some(&mode) = BACKGROUNDS.get((id - BG) as usize) {
                panel.draft.finishes.0[panel.selection.index].appearance = mode;
                preview(panel);
            } else if id == RESTORE {
                panel.draft.finishes.restore(panel.selection.index);
                sync_finish(hwnd, panel.draft);
                preview(panel);
            } else if id == ADVANCED {
                panel.selection.confirming = false;
                panel.expanded = !panel.expanded;
                PANEL.set(Some(panel));
                let mut rect = RECT::default();
                if GetWindowRect(hwnd, &mut rect).is_ok() {
                    let _ = layout(hwnd, GetDpiForWindow(hwnd), Some(rect));
                }
                if let Ok(toggle) = GetDlgItem(hwnd, ADVANCED) {
                    let text = match (panel.expanded, panel.language) {
                        (true, Language::En) => "‹  Hide advanced",
                        (true, Language::ZhHans) => "‹  收起高级调节",
                        (false, lang) => finish_copy(lang).advanced,
                    };
                    crate::tray::set_window_title(toggle, text);
                    let _ = InvalidateRect(toggle, None, false);
                }
            } else if id == IDCANCEL.0 {
                let _ = DestroyWindow(hwnd);
            } else if id == IDOK.0 {
                if panel.pending {
                    preview(panel);
                    panel.pending = false;
                }
                if panel.selection.request_confirm(Instant::now()) {
                    confirm(panel);
                } else {
                    // A quick Enter must not cut off the second stroke.
                    PANEL.set(Some(panel));
                }
            } else {
                return 0;
            }
        }
        WM_TIMER if wp.0 == TIMER => {
            redraw(hwnd, panel.selection.index);
            if panel.selection.progress(Instant::now()) >= 1. {
                let _ = KillTimer(hwnd, TIMER);
                if panel.selection.confirming {
                    if let Ok(button) = GetDlgItem(hwnd, FIRST + panel.selection.index as i32) {
                        let _ = UpdateWindow(button);
                    }
                    confirm(panel);
                }
            }
        }
        WM_CLOSE => {
            let _ = DestroyWindow(hwnd);
        }
        WM_DESTROY => {
            PANEL.set(None);
            let _ = KillTimer(hwnd, TIMER);
            let _ = KillTimer(hwnd, DRAG);
            delete_fonts([panel.font, panel.value_font]);
            preview_paper(None);
            return 0;
        }
        WM_DPICHANGED => {
            let rect = *(lp.0 as *const RECT);
            let _ = layout(hwnd, wp.0 as u16 as u32, Some(rect));
        }
        WM_SETTINGCHANGE | WM_THEMECHANGED | WM_SYSCOLORCHANGE => {
            panel.palette = palette();
            if !animations() {
                panel.selection.stop_motion();
            }
            PANEL.set(Some(panel));
            if msg == WM_SETTINGCHANGE || msg == WM_THEMECHANGED {
                let mut rect = RECT::default();
                if GetWindowRect(hwnd, &mut rect).is_ok() {
                    let _ = layout(hwnd, GetDpiForWindow(hwnd), Some(rect));
                }
            }
            let _ = RedrawWindow(
                hwnd,
                None,
                None,
                RDW_ERASE | RDW_INVALIDATE | RDW_ALLCHILDREN,
            );
            return 0;
        }
        WM_CTLCOLORDLG | WM_CTLCOLORSTATIC => {
            SetDCBrushColor(HDC(wp.0 as _), color_ref(panel.palette.background));
            return GetStockObject(DC_BRUSH).0 as isize;
        }
        _ => return 0,
    }
    1
}

fn color_ref([r, g, b]: [u8; 3]) -> COLORREF {
    COLORREF(u32::from_le_bytes([r, g, b, 0]))
}

unsafe extern "system" fn control_proc(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    if let Some(mut panel) = PANEL.get() {
        match msg {
            WM_MOUSEMOVE if panel.hovered != Some(hwnd) && is_paper(GetDlgCtrlID(hwnd)) => {
                let mut event = MouseTracking {
                    size: size_of::<MouseTracking>() as _,
                    flags: TME_LEAVE,
                    hwnd,
                    hover_time: 0,
                };
                if TrackMouseEvent(&mut event).as_bool() {
                    let previous = panel.hovered.replace(hwnd);
                    PANEL.set(Some(panel));
                    if let Some(previous) = previous {
                        let _ = InvalidateRect(previous, None, false);
                    }
                    let _ = InvalidateRect(hwnd, None, false);
                }
            }
            WM_MOUSELEAVE if panel.hovered == Some(hwnd) => {
                panel.hovered = None;
                PANEL.set(Some(panel));
                let _ = InvalidateRect(hwnd, None, false);
            }
            WM_ERASEBKGND => return LRESULT(1),
            WM_PAINT => {
                let mut ps = PAINTSTRUCT::default();
                let dc = BeginPaint(hwnd, &mut ps);
                paint(hwnd, dc, panel);
                let _ = EndPaint(hwnd, &ps);
                return LRESULT(0);
            }
            WM_PRINTCLIENT => {
                paint(hwnd, HDC(wp.0 as _), panel);
                return LRESULT(0);
            }
            WM_SETFOCUS | WM_KILLFOCUS | BM_SETSTATE | BM_SETCHECK | WM_UPDATEUISTATE => {
                let _ = InvalidateRect(hwnd, None, false);
            }
            _ => {}
        }
    }
    if msg == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(control_proc), id);
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

fn is_paper(id: i32) -> bool {
    (FIRST..FIRST + KINDS.len() as i32).contains(&id)
}

unsafe fn paint(hwnd: HWND, target: HDC, panel: Panel) {
    let mut rect = RECT::default();
    if GetClientRect(hwnd, &mut rect).is_err() || rect.right <= 0 || rect.bottom <= 0 {
        return;
    }
    let (width, height) = (rect.right, rect.bottom);
    let id = GetDlgCtrlID(hwnd);
    let index = (id - FIRST) as usize;
    let swatch = SWATCHES.get(index);
    let is_value = id == PERCENT || (VALUE..VALUE + 6).contains(&id);
    let caption = matches!(
        id,
        PAPER_LABEL | HINT | TONE_LABEL | INTENSITY_LABEL | FINISH_LABEL | BG_LABEL
    ) || is_value
        || (NAME..NAME + 6).contains(&id);
    let tone = Tone::ALL.get((id - FIRST_TONE) as usize);
    let state = if caption {
        0
    } else {
        SendMessageW(hwnd, BM_GETSTATE, WPARAM(0), LPARAM(0)).0 as u32
    };
    let selected = if swatch.is_some() {
        id == FIRST + panel.selection.index as i32
    } else if let Some(tone) = tone {
        *tone == panel.draft.tone
    } else {
        id == IDOK.0
            || (id == ADVANCED && panel.expanded)
            || BACKGROUNDS.get((id - BG) as usize) == Some(&panel.draft.finish().appearance)
    };
    let button = Button {
        palette: panel.palette,
        selected,
        pressed: state & BST_PUSHED != 0,
        hovered: panel.hovered == Some(hwnd),
        progress: panel.selection.progress(Instant::now()),
    };
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits = std::ptr::null_mut();
    let Ok(bitmap) = CreateDIBSection(target, &info, DIB_RGB_COLORS, &mut bits, None, 0) else {
        return;
    };
    let dc = CreateCompatibleDC(target);
    if dc.0.is_null() || bits.is_null() {
        if !dc.0.is_null() {
            let _ = DeleteDC(dc);
        }
        let _ = DeleteObject(bitmap);
        return;
    }
    let pixels = std::slice::from_raw_parts_mut(bits.cast(), width as usize * height as usize);
    let scale = panel.scale as f32 / 96.;
    if caption {
        let [r, g, b] = panel.palette.background;
        pixels.fill([b, g, r, 255]);
    } else if swatch.is_some() && selected {
        // Borrow the cached sample only for rasterization, never across a Win32 callback.
        super::APP.with(|app| {
            let app = app.try_borrow().ok();
            let active = app
                .as_ref()
                .map(|app| &app.renderer.sample)
                .filter(|s| !s.is_empty());
            button.draw(pixels, width as usize, scale, active.or(swatch));
        });
    } else {
        button.draw(pixels, width as usize, scale, swatch);
    }
    let old_bitmap = SelectObject(dc, bitmap);
    let px = |n: i32| (n * panel.scale + 48) / 96;
    let font = if is_value {
        panel.value_font
    } else {
        panel.font
    };
    let old_font = SelectObject(dc, font);
    let mut text = [0; 128];
    let len = GetWindowTextW(hwnd, &mut text) as usize;
    let label = &mut text[..len];
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(
        dc,
        color_ref(if selected || is_value {
            panel.palette.ink
        } else {
            panel.palette.text
        }),
    );
    if is_value {
        // Fixed digit cells avoid shifts with proportional system fonts.
        let mut cell = rect;
        for ch in label.iter_mut().rev() {
            cell.left = cell.right - px(if *ch == b'%' as u16 { 18 } else { 11 });
            DrawTextW(
                dc,
                std::slice::from_mut(ch),
                &mut cell,
                DT_SINGLELINE | DT_CENTER | DT_VCENTER | DT_NOPREFIX,
            );
            cell.right = cell.left;
        }
    } else {
        let flags = DT_NOPREFIX
            | if swatch.is_some() {
                rect.left = px(5);
                rect.right -= px(5);
                rect.top = px(paper::INSET + paper::SAMPLE_HEIGHT as i32 + 1);
                rect.bottom -= px(3);
                DT_WORDBREAK | DT_CENTER
            } else if id == HINT {
                DT_RIGHT | DT_WORDBREAK
            } else if caption {
                DT_LEFT
            } else {
                DT_CENTER
            };
        let mut measure = rect;
        let lines = DrawTextW(dc, label, &mut measure, flags | DT_CALCRECT);
        rect.top += (rect.bottom - rect.top - lines).max(0) / 2;
        DrawTextW(dc, label, &mut rect, flags);
    }
    if state & BST_FOCUS != 0
        && SendMessageW(hwnd, WM_QUERYUISTATE, WPARAM(0), LPARAM(0)).0 & UISF_HIDEFOCUS as isize
            == 0
    {
        let inset = px(3);
        let _ = DrawFocusRect(
            dc,
            &RECT {
                left: inset,
                top: inset,
                right: width - inset,
                bottom: height - inset,
            },
        );
    }
    let _ = BitBlt(target, 0, 0, width, height, dc, 0, 0, SRCCOPY);
    SelectObject(dc, old_font);
    SelectObject(dc, old_bitmap);
    let _ = DeleteObject(bitmap);
    let _ = DeleteDC(dc);
}

#[cfg(test)]
mod tests {
    use super::super::APP;
    use super::*;

    unsafe fn check_captions_and_actions(hwnd: HWND) {
        let panel = PANEL.get().unwrap();
        let px = |n: i32| (n * panel.scale + 48) / 96;
        let dc = GetDC(hwnd);
        let old = SelectObject(dc, panel.font);
        for i in 0..KINDS.len() as i32 {
            let mut text = [0; 64];
            let len = GetDlgItemTextW(hwnd, FIRST + i, &mut text) as usize;
            let mut card = RECT::default();
            GetClientRect(GetDlgItem(hwnd, FIRST + i).unwrap(), &mut card).unwrap();
            let mut measure = RECT {
                right: card.right - 2 * px(5),
                ..Default::default()
            };
            let lines = DrawTextW(
                dc,
                &mut text[..len],
                &mut measure,
                DT_NOPREFIX | DT_CENTER | DT_WORDBREAK | DT_CALCRECT,
            );
            assert!(lines > 0 && lines <= card.bottom - px(55) - px(3));
            assert!(measure.right <= card.right - 2 * px(5));
        }
        SelectObject(dc, old);
        ReleaseDC(hwnd, dc);
        let mut dialog = RECT::default();
        GetWindowRect(hwnd, &mut dialog).unwrap();
        let mut previous = dialog.left;
        for id in [ADVANCED, IDOK.0, IDCANCEL.0] {
            let child = GetDlgItem(hwnd, id).unwrap();
            let mut button = RECT::default();
            GetWindowRect(child, &mut button).unwrap();
            assert!(IsWindowVisible(child).as_bool());
            assert!(button.left > previous && button.right < dialog.right);
            assert!(button.top > dialog.top && button.bottom < dialog.bottom);
            previous = button.right;
        }
    }

    #[test]
    fn radio_names_selection_keyboard_preview_and_escape() {
        let saved = APP.with(|app| {
            let mut app = app.borrow_mut();
            app.settings.texture = KINDS[2];
            app.settings.opacity_tenths = 200;
            app.settings.tone = sue_paper::tone::Tone::WarmPaper;
            app.settings.clone()
        });
        for language in [Language::En, Language::ZhHans] {
            unsafe {
                open(HWND::default(), language, Paper::from(&saved)).unwrap();
                let hwnd = handle().unwrap();
                let radio = |index| GetDlgItem(hwnd, FIRST + index).unwrap();
                let checked = || {
                    (0..KINDS.len() as i32)
                        .filter(|&i| {
                            SendMessageW(radio(i), BM_GETCHECK, WPARAM(0), LPARAM(0)).0 == 1
                        })
                        .collect::<Vec<_>>()
                };
                assert_eq!(checked(), [2]);
                assert_eq!(PANEL.get().unwrap().selection.progress(Instant::now()), 1.);
                for i in 0..KINDS.len() as i32 {
                    let mut label = [0; 64];
                    let n = GetWindowTextW(radio(i), &mut label);
                    assert_eq!(
                        String::from_utf16_lossy(&label[..n as usize]),
                        locale::texture_label(language, i as usize)
                    );
                    assert_eq!(
                        GetWindowLongW(radio(i), GWL_STYLE) & BS_TYPEMASK,
                        BS_AUTORADIOBUTTON
                    );
                }
                let key = |index, code| {
                    translate(&MSG {
                        hwnd: radio(index),
                        message: WM_KEYDOWN,
                        wParam: WPARAM(code),
                        ..Default::default()
                    })
                };
                check_captions_and_actions(hwnd);
                // Send mouse messages to the native radio at the sample,
                // caption and padding, without moving the user's pointer.
                for (i, x, y) in [(0, 50, 20), (1, 50, 80), (2, 98, 97)] {
                    let child = radio(i);
                    let mut rect = RECT::default();
                    GetClientRect(child, &mut rect).unwrap();
                    let point =
                        LPARAM(((x * rect.right / 100) | ((y * rect.bottom / 100) << 16)) as _);
                    let before = PANEL.get().unwrap().draft;
                    SendMessageW(child, WM_MOUSEMOVE, WPARAM(0), point);
                    assert_eq!(PANEL.get().unwrap().hovered, Some(child));
                    assert_eq!(PANEL.get().unwrap().draft, before);
                    SendMessageW(child, WM_MOUSELEAVE, WPARAM(0), LPARAM(0));
                    assert!(PANEL.get().unwrap().hovered.is_none());
                    SendMessageW(child, WM_LBUTTONDOWN, WPARAM(1), point);
                    SendMessageW(child, WM_LBUTTONUP, WPARAM(0), point);
                    assert_eq!(checked(), [i]);
                    assert_eq!(PANEL.get().unwrap().draft.texture, KINDS[i as usize]);
                }
                assert!(key(2, 0x28)); // Down
                assert_eq!(checked(), [6]);
                assert_eq!(
                    SendMessageW(radio(6), WM_QUERYUISTATE, WPARAM(0), LPARAM(0)).0
                        & UISF_HIDEFOCUS as isize,
                    0
                );
                assert!(key(6, 0x26)); // Up
                assert_eq!(checked(), [2]);
                assert!(key(2, 0x27));
                assert_eq!(checked(), [3]);
                assert!(key(3, 0x27)); // Wrap to the next row
                assert_eq!(checked(), [4]);
                assert!(key(4, 0x27)); // Right
                assert_eq!(checked(), [5]);
                APP.with(|app| {
                    let preview = app.borrow().preview.unwrap();
                    assert_eq!(preview.texture, KINDS[5]);
                    assert_eq!(preview.opacity_tenths, saved.opacity_tenths);
                    assert_eq!(preview.tone, saved.tone);
                });
                // Force motion even on a reduced-motion CI desktop. Enter must
                // not persist anything if we change selection or cancel.
                let mut panel = PANEL.get().unwrap();
                panel.selection = Selection::restored(4);
                let now = Instant::now();
                panel.selection.select(5, true, now);
                assert!(!panel.selection.request_confirm(now));
                PANEL.set(Some(panel));
                assert!(key(5, 0x25)); // Left
                assert_eq!(checked(), [4]);
                assert!(!PANEL.get().unwrap().selection.confirming);
                let slider = GetDlgItem(hwnd, SLIDER).unwrap();
                let position = || SendMessageW(slider, TBM_GETPOS, WPARAM(0), LPARAM(0)).0;
                let scroll = || {
                    SendMessageW(hwnd, WM_HSCROLL, WPARAM(8), LPARAM(slider.0 as _));
                };
                assert_eq!(position(), 67);
                scroll();
                SendDlgItemMessageW(hwnd, FIRST_TONE + 1, BM_CLICK, WPARAM(0), LPARAM(0));
                assert_eq!(checked(), [4]);
                let draft = PANEL.get().unwrap().draft;
                assert_eq!(draft.tone, Tone::LightWarm);
                assert_eq!(draft.opacity_tenths, 200);
                assert_eq!(draft.texture, KINDS[4]);
                SendMessageW(hwnd, WM_NEXTDLGCTL, WPARAM(slider.0 as usize), LPARAM(1));
                let slider_key = |code| {
                    translate(&MSG {
                        hwnd: slider,
                        message: WM_KEYDOWN,
                        wParam: WPARAM(code),
                        ..Default::default()
                    })
                };
                let click = |id| SendDlgItemMessageW(hwnd, id, BM_CLICK, WPARAM(0), LPARAM(0));
                let combo = GetDlgItem(hwnd, FINISH).unwrap();
                let choose = |index| {
                    SendMessageW(combo, CB_SETCURSEL, WPARAM(index), LPARAM(0));
                    SendMessageW(
                        hwnd,
                        WM_COMMAND,
                        WPARAM(FINISH as usize | ((CBN_SELCHANGE as usize) << 16)),
                        LPARAM(combo.0 as _),
                    );
                };
                assert_eq!(SendMessageW(combo, CB_GETCOUNT, WPARAM(0), LPARAM(0)).0, 6);
                assert!(!IsWindowVisible(GetDlgItem(hwnd, KNOB).unwrap()).as_bool());
                click(ADVANCED);
                check_captions_and_actions(hwnd);
                choose(2);
                click(BG + 2);
                assert_eq!(
                    PANEL.get().unwrap().draft.finish().controls(),
                    [85, 80, 80, 0, 18, 78]
                );
                let mut bounds = RECT::default();
                GetWindowRect(hwnd, &mut bounds).unwrap();
                for (index, name) in finish_copy(language).knobs.iter().enumerate() {
                    let knob = GetDlgItem(hwnd, KNOB + index as i32).unwrap();
                    assert!(IsWindowVisible(knob).as_bool());
                    let mut rect = RECT::default();
                    GetWindowRect(knob, &mut rect).unwrap();
                    assert!(
                        rect.left >= bounds.left
                            && rect.right <= bounds.right
                            && rect.bottom <= bounds.bottom
                    );
                    let mut label = [0; 64];
                    let len =
                        GetWindowTextW(GetDlgItem(hwnd, NAME + index as i32).unwrap(), &mut label);
                    assert_eq!(String::from_utf16_lossy(&label[..len as usize]), *name);
                    SendMessageW(hwnd, WM_NEXTDLGCTL, WPARAM(knob.0 as _), LPARAM(1));
                    assert!(translate(&MSG {
                        hwnd: knob,
                        message: WM_KEYDOWN,
                        wParam: WPARAM(0x27),
                        ..Default::default()
                    }));
                }
                let custom = PANEL.get().unwrap().draft.finish();
                assert_eq!(custom.controls(), [86, 81, 81, 1, 19, 79]);
                assert_eq!(custom.appearance, BACKGROUNDS[2]);
                choose(3);
                click(FIRST + 6);
                assert_eq!(PANEL.get().unwrap().draft.finish(), Default::default());
                click(FIRST + 4);
                assert_eq!(PANEL.get().unwrap().draft.finish().preset, PRESETS[3]);
                click(RESTORE);
                let restored = PANEL.get().unwrap().draft;
                assert_eq!(restored.finish().preset, PRESETS[0]);
                assert_eq!(restored.finish().appearance, BACKGROUNDS[0]);
                assert_eq!((restored.tone, restored.opacity_tenths), (draft.tone, 200));
                choose(5);
                let draft = PANEL.get().unwrap().draft;
                assert_eq!(draft.finish().controls(), custom.controls());
                click(ADVANCED);
                assert!(!IsWindowVisible(GetDlgItem(hwnd, KNOB).unwrap()).as_bool());
                SendMessageW(hwnd, WM_NEXTDLGCTL, WPARAM(slider.0 as usize), LPARAM(1));
                assert!(slider_key(0x27));
                assert_eq!(position(), 68);
                assert_eq!(PANEL.get().unwrap().draft.opacity_tenths, 204);
                SendMessageW(slider, TBM_SETPOS, WPARAM(1), LPARAM(18));
                scroll();
                assert!(slider_key(0x25));
                assert_eq!(position(), 17);
                APP.with(|app| {
                    let app = app.borrow();
                    assert_eq!(
                        app.preview,
                        Some(Paper {
                            opacity_tenths: 51,
                            ..draft
                        })
                    );
                    assert_eq!(app.settings, saved);
                });
                SendMessageW(slider, TBM_SETPOS, WPARAM(1), LPARAM(0));
                scroll();
                let mut text = [0; 128];
                let len = GetDlgItemTextW(hwnd, PERCENT, &mut text);
                assert_eq!(String::from_utf16_lossy(&text[..len as usize]), "0%");
                let len = GetDlgItemTextW(hwnd, HINT, &mut text);
                assert_eq!(
                    String::from_utf16_lossy(&text[..len as usize]),
                    preview_hint(language, true)
                );
                choose(2);
                assert_eq!(PANEL.get().unwrap().draft.opacity_tenths, 0);
                APP.with(|app| {
                    let app = app.borrow();
                    assert_eq!(app.applied_visibility, Some(false));
                    assert_eq!(app.settings, saved);
                });
                assert!(slider_key(0x1b)); // Escape
                assert!(handle().is_none());
                APP.with(|app| {
                    let app = app.borrow();
                    assert!(app.preview.is_none());
                    assert_eq!(app.settings, saved);
                });
            }
        }
    }
}
