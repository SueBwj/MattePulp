//! Modeless Win32 picker. Native radio buttons own keyboard, accessibility
//! and check state. Only their client area is painted by the app.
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

const ICC_BAR_CLASSES: u32 = 4;
const TBS_AUTOTICKS: u32 = 1;
const TBM_GETPOS: u32 = WM_USER;
const TBM_SETPOS: u32 = WM_USER + 5;
const TBM_SETRANGEMAX: u32 = WM_USER + 8;
const TBM_SETTICFREQ: u32 = WM_USER + 20;

static SWATCHES: LazyLock<[Swatch; KINDS.len()]> = LazyLock::new(paper::swatches);

#[derive(Clone, Copy)]
struct Panel {
    hwnd: HWND,
    palette: Palette,
    selection: Selection,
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
        if id != SLIDER {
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
    let (cancel, ok) = match language {
        Language::ZhHans => ("取消", "确定"),
        Language::En => ("Cancel", "OK"),
    };
    add(w!("BUTTON"), IDCANCEL.0, cancel, WS_TABSTOP | WS_GROUP)?;
    add(
        w!("BUTTON"),
        IDOK.0,
        ok,
        WS_TABSTOP | WINDOW_STYLE(BS_DEFPUSHBUTTON as u32),
    )?;
    SendMessageW(hwnd, DM_SETDEFID, WPARAM(IDOK.0 as usize), LPARAM(0));
    layout(hwnd, GetDpiForWindow(hwnd), None)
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
    let _ = SystemParametersInfoForDpi(
        SPI_GETNONCLIENTMETRICS.0,
        metrics.cbSize,
        Some(std::ptr::addr_of_mut!(metrics).cast()),
        0,
        dpi,
    );
    let scale = paper::layout_dpi(
        dpi as i32,
        metrics.lfMessageFont.lfHeight.abs(),
        work.right - work.left - border_w,
        work.bottom - work.top - border_h,
    );
    let px = |n: i32| (n * scale + 48) / 96;
    let (width, height) = (px(400) + border_w, px(paper::HEIGHT) + border_h);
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
    for i in 0..KINDS.len() as i32 {
        place(FIRST + i, 16 + i % 2 * 188, 16 + i / 2 * 66, 180, 58)?;
    }
    place(TONE_LABEL, 16, 288, 70, 32)?;
    for i in 0..Tone::ALL.len() as i32 {
        place(FIRST_TONE + i, 86 + i * 102, 288, 94, 32)?;
    }
    place(INTENSITY_LABEL, 16, 332, 70, 36)?;
    place(SLIDER, 86, 332, 248, 36)?;
    place(PERCENT, 338, 332, 46, 36)?;
    place(IDCANCEL.0, 204, 384, 86, 32)?;
    place(IDOK.0, 298, 384, 86, 32)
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
        if id == SLIDER {
            let current = SendMessageW(msg.hwnd, TBM_GETPOS, WPARAM(0), LPARAM(0)).0;
            let next = match msg.wParam.0 {
                0x25 | 0x28 => Some(current - 1),
                0x26 | 0x27 => Some(current + 1),
                _ => None,
            };
            if let Some(next) = next {
                let next = next.clamp(0, MAX_STRENGTH as isize);
                SendMessageW(msg.hwnd, TBM_SETPOS, WPARAM(1), LPARAM(next));
                update_strength(msg.hwnd);
                return true;
            }
        }
        let index = id - FIRST;
        if (0..KINDS.len() as i32).contains(&index) {
            // Left/right follow reading order. Up/down stay in the column.
            let delta = match msg.wParam.0 {
                0x25 => -1,
                0x26 => -2,
                0x27 => 1,
                0x28 => 2,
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
    preview(panel);
    // Start the clock after the synchronous overlay preview, not before it.
    let animate = animations() && SetTimer(panel.hwnd, TIMER, 16, None) != 0;
    panel.selection.select(index, animate, Instant::now());
    PANEL.set(Some(panel));
    redraw(panel.hwnd, old);
    redraw(panel.hwnd, index);
}

fn preview(mut panel: Panel) {
    panel.selection.confirming = false;
    PANEL.set(Some(panel));
    preview_paper(Some(panel.draft));
}

unsafe fn update_strength(slider: HWND) {
    let Some(mut panel) = PANEL.get() else { return };
    let percent = SendMessageW(slider, TBM_GETPOS, WPARAM(0), LPARAM(0)).0 as u32;
    if !paper::move_slider(&mut panel.draft.opacity_tenths, percent) {
        return;
    }
    preview(panel);
    if let Ok(label) = GetDlgItem(panel.hwnd, PERCENT) {
        crate::tray::set_window_title(label, &format!("{percent}%"));
        let _ = InvalidateRect(label, None, false);
    }
}

unsafe fn confirm(panel: Panel) {
    let result = commit_paper(Some(panel.draft));
    let _ = DestroyWindow(panel.hwnd);
    super::report_save(result);
}

unsafe extern "system" fn dialog_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> isize {
    let Some(mut panel) = PANEL.get().filter(|p| p.hwnd == hwnd) else {
        return 0;
    };
    match msg {
        WM_HSCROLL if GetDlgItem(hwnd, SLIDER) == Ok(HWND(lp.0 as _)) => {
            update_strength(HWND(lp.0 as _));
        }
        WM_COMMAND if wp.0 >> 16 == BN_CLICKED as usize => {
            let id = wp.0 as u16 as i32;
            if (FIRST..FIRST + KINDS.len() as i32).contains(&id) {
                select(panel, (id - FIRST) as usize);
            } else if let Some(&tone) = Tone::ALL.get((id - FIRST_TONE) as usize) {
                panel.draft.tone = tone;
                preview(panel);
                for i in 0..Tone::ALL.len() as i32 {
                    if let Ok(button) = GetDlgItem(hwnd, FIRST_TONE + i) {
                        let _ = InvalidateRect(button, None, false);
                    }
                }
            } else if id == IDCANCEL.0 {
                let _ = DestroyWindow(hwnd);
            } else if id == IDOK.0 {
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
    if let Some(panel) = PANEL.get() {
        match msg {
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

unsafe fn paint(hwnd: HWND, target: HDC, panel: Panel) {
    let mut rect = RECT::default();
    if GetClientRect(hwnd, &mut rect).is_err() || rect.right <= 0 || rect.bottom <= 0 {
        return;
    }
    let (width, height) = (rect.right, rect.bottom);
    let id = GetDlgCtrlID(hwnd);
    let swatch = SWATCHES.get((id - FIRST) as usize);
    let caption = matches!(id, TONE_LABEL | INTENSITY_LABEL | PERCENT);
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
    };
    let button = Button {
        palette: panel.palette,
        selected,
        pressed: state & BST_PUSHED != 0,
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
    if caption {
        let [r, g, b] = panel.palette.background;
        pixels.fill([b, g, r, 255]);
    } else {
        button.draw(pixels, width as usize, swatch);
    }
    let old_bitmap = SelectObject(dc, bitmap);
    let nominal = match id {
        TONE_LABEL | INTENSITY_LABEL => 70,
        PERCENT => 46,
        _ if swatch.is_some() => 180,
        _ if tone.is_some() => 94,
        _ => 86,
    };
    let px = |n: i32| (n * width + nominal / 2) / nominal;
    let font = CreateFontW(
        -px(13),
        0,
        0,
        0,
        FW_MEDIUM.0 as _,
        0,
        0,
        0,
        DEFAULT_CHARSET.0 as _,
        0,
        0,
        CLEARTYPE_QUALITY.0 as _,
        0,
        w!("Segoe UI"),
    );
    let old_font = SelectObject(dc, font);
    let mut text = [0; 128];
    let len = GetWindowTextW(hwnd, &mut text) as usize;
    let label = &mut text[..len];
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(
        dc,
        color_ref(if selected {
            panel.palette.ink
        } else {
            panel.palette.text
        }),
    );
    let flags = DT_NOPREFIX
        | if swatch.is_some() {
            rect.left = px(60);
            rect.right -= px(24);
            DT_WORDBREAK
        } else if id == PERCENT {
            DT_RIGHT
        } else if caption {
            DT_LEFT
        } else {
            DT_CENTER
        };
    let mut measure = rect;
    let lines = DrawTextW(dc, label, &mut measure, flags | DT_CALCRECT);
    rect.top = (height - lines).max(0) / 2;
    DrawTextW(dc, label, &mut rect, flags);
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
    let _ = DeleteObject(font);
    let _ = DeleteObject(bitmap);
    let _ = DeleteDC(dc);
}

#[cfg(test)]
mod tests {
    use super::super::APP;
    use super::*;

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
                assert!(key(2, 0x28)); // Down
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
