mod finish;
pub(crate) mod paper;
mod picker;

use crate::{
    exclusion, instance, locale, login_item, overlay, schedule_clock, schedule_window, settings,
    texture, tray,
};
use std::cell::RefCell;
use std::sync::OnceLock;

use sue_paper::tone::Tone;
use windows::core::PCWSTR;
use windows::Win32::Foundation::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Shell::{NINF_KEY, NIN_SELECT};
use windows::Win32::UI::WindowsAndMessaging::*;

use locale::Visibility;
use schedule_clock::{Clock, ScheduleSettings};
use settings::{Settings, SettingsError};
use sue_paper::finish::Finish;
use texture::{TextureKind, KINDS};

pub const ID_TOGGLE: u16 = 1001;
pub const ID_EXIT: u16 = 1002;
pub const ID_PICKER: u16 = 1003;
pub const ID_VISIBILITY: u16 = 1004;
pub const ID_TEX_BASE: u16 = 1100; // 1100..1107
pub const ID_INT_BASE: u16 = 1200; // 1200..1300
pub const ID_SNOOZE_5: u16 = 1301;
pub const ID_SNOOZE_15: u16 = 1302;
pub const ID_RESUME: u16 = 1303;
pub const ID_EXCLUDE: u16 = 1401;
pub const ID_LANG_ZH: u16 = 1501;
pub const ID_LANG_EN: u16 = 1502;
pub const ID_LANG_SYSTEM: u16 = 1503;
pub const ID_SCHEDULE: u16 = 1601;
pub const ID_TONE_BASE: u16 = 1700; // 1700..1702
pub const ID_LOGIN_ENABLE: u16 = 1801;
pub const ID_LOGIN_DISABLE: u16 = 1802;
pub const ID_LOGIN_STATUS: u16 = 1803;
pub const ID_LOGIN_ERROR: u16 = 1804;

pub const MAX_STRENGTH: u16 = 100;

const TIMER_POLL: usize = 1; // 前台应用轮询
const TIMER_SNOOZE: usize = 2; // 打盹结束
const NIN_KEYSELECT: u32 = NIN_SELECT | NINF_KEY;

struct App {
    settings: Settings,
    overlays: Vec<overlay::Overlay>,
    renderer: finish::Renderer,
    dark: bool,
    preview: Option<Paper>,
    tray_icon: Option<HICON>,
    foreground_hook: Option<HWINEVENTHOOK>,
    snoozed: bool,
    hidden_by_exclusion: bool,
    applied_visibility: Option<bool>,
    login_change_failed: bool,
}

thread_local! {
    static APP: RefCell<App> = RefCell::new(App {
        settings: Settings::default(),
        overlays: Vec::new(),
        renderer: Default::default(),
        dark: false,
        preview: None,
        tray_icon: None,
        foreground_hook: None,
        snoozed: false,
        hidden_by_exclusion: false,
        applied_visibility: None,
        login_change_failed: false,
    });
}

fn tex_idx(kind: TextureKind) -> usize {
    KINDS.iter().position(|k| *k == kind).unwrap_or(0)
}

fn taskbar_created_message() -> u32 {
    static MESSAGE: OnceLock<u32> = OnceLock::new();
    *MESSAGE.get_or_init(|| unsafe { RegisterWindowMessageW(windows::core::w!("TaskbarCreated")) })
}

fn settings_notice(language: locale::Language, zh: &str, en: &str) {
    let message = if language == locale::Language::ZhHans {
        zh
    } else {
        en
    };
    let text: Vec<_> = message.encode_utf16().chain(Some(0)).collect();
    unsafe {
        let _ = MessageBoxW(
            None,
            PCWSTR(text.as_ptr()),
            windows::core::w!("MattePulp"),
            MB_ICONWARNING,
        );
    }
}

pub(crate) fn recovery_notice(language: locale::Language, path: &std::path::Path) {
    settings_notice(language,
        &format!("设置文件发生冲突，无法自动恢复。请在重启前对比当前设置与以下路径中的原文件。\n{}", path.display()),
        &format!("Settings conflict. Automatic recovery failed. Before restarting, compare your current settings with the original at the following path.\n{}", path.display()));
}

fn reload_notice(language: locale::Language) {
    settings_notice(
        language,
        "设置文件已在外部更改。本次更改未保存。请重启柔纸以重新加载设置。",
        "Settings changed on disk. Your edit was not saved. Restart MattePulp to reload settings.",
    );
}

// MessageBox runs a nested message loop. Release APP and roll back any
// outstanding preview before showing it.
fn report_save(result: Result<bool, SettingsError>) -> bool {
    match result {
        Ok(changed) => changed,
        Err(SettingsError::ChangedOnDisk) => {
            reload_notice(
                APP.with(|app| locale::effective_language(app.borrow().settings.language)),
            );
            false
        }
        Err(SettingsError::RecoveryRequired(path)) => {
            recovery_notice(
                APP.with(|app| locale::effective_language(app.borrow().settings.language)),
                &path,
            );
            false
        }
        Err(SettingsError::Io(error)) => {
            let language =
                APP.with(|app| locale::effective_language(app.borrow().settings.language));
            settings_notice(language,
                &format!("无法保存设置，已恢复原设置。请检查设置目录的写入权限后重试。\n{}\n{error}", settings::settings_dir().display()),
                &format!("Could not save settings. Previous settings restored. Check folder permissions and try again.\n{}\n{error}", settings::settings_dir().display()));
            false
        }
    }
}

fn update_settings(edit: impl FnOnce(&mut Settings)) -> bool {
    report_save(APP.with(|app| app.borrow_mut().settings.update(edit)))
}

fn shell_product() -> &'static str {
    let language = APP.with(|app| locale::effective_language(app.borrow().settings.language));
    locale::menu_copy(language).product
}

fn apply_shell_language(hwnd: HWND) {
    let product = shell_product();
    unsafe {
        tray::set_window_title(hwnd, product);
        tray::set_tray_tip(hwnd, product);
    }
}

fn foreground_is_excluded(exclusions: &[String], foreground: Option<&str>) -> bool {
    match foreground {
        Some(name) => exclusions.iter().any(|entry| entry == name),
        None => false,
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Paper {
    texture: TextureKind,
    opacity_tenths: u32,
    tone: Tone,
    finishes: finish::Draft,
}

impl From<&Settings> for Paper {
    fn from(settings: &Settings) -> Self {
        Self {
            texture: settings.texture,
            opacity_tenths: settings.opacity_tenths,
            tone: settings.tone,
            finishes: finish::Draft::read(&settings.paper_finishes),
        }
    }
}

impl Paper {
    fn finish(self) -> Finish {
        self.finishes.0[tex_idx(self.texture)]
    }

    fn alpha(self) -> u8 {
        ((self.opacity_tenths * 255 + 150) / 300) as u8
    }

    fn select(mut self, command: u16) -> Option<Self> {
        let choice = |base| usize::from(command.wrapping_sub(base));
        if let Some(&texture) = KINDS.get(choice(ID_TEX_BASE)) {
            self.texture = texture;
        } else if (ID_INT_BASE..=ID_INT_BASE + MAX_STRENGTH).contains(&command) {
            paper::move_slider(&mut self.opacity_tenths, u32::from(command - ID_INT_BASE));
        } else if let Some(&tone) = Tone::ALL.get(choice(ID_TONE_BASE)) {
            self.tone = tone;
        } else {
            return None;
        }
        Some(self)
    }
}

// Highlighting a tray choice previews it. Only the returned command writes settings.
// Each highlight starts from the committed paper, even when switching submenus.
fn show_choice(command: u16, commit: bool) {
    let choice = APP.with(|app| Paper::from(&app.borrow().settings).select(command));
    if commit {
        report_save(commit_paper(choice));
    } else {
        preview_paper(choice);
    }
}

fn preview_paper(choice: Option<Paper>) {
    let (before, after) = APP.with(|app| {
        let mut app = app.borrow_mut();
        let saved = Paper::from(&app.settings);
        let before = app.preview.unwrap_or(saved);
        app.preview = choice.filter(|paper| *paper != saved);
        (before, app.preview.unwrap_or(saved))
    });
    refresh_paper(before, after);
}

fn commit_paper(choice: Option<Paper>) -> Result<bool, SettingsError> {
    let (before, after, result) = APP.with(|app| {
        let mut app = app.borrow_mut();
        let before = app
            .preview
            .take()
            .unwrap_or_else(|| Paper::from(&app.settings));
        let result = choice.map_or(Ok(false), |paper| {
            app.settings.update(|s| {
                s.texture = paper.texture;
                s.opacity_tenths = paper.opacity_tenths;
                s.tone = paper.tone;
                paper.finishes.store(&mut s.paper_finishes);
            })
        });
        (before, Paper::from(&app.settings), result)
    });
    refresh_paper(before, after);
    result
}

fn refresh_paper(before: Paper, after: Paper) {
    let dark = APP.with(|app| app.borrow().dark);
    let key = |paper: Paper| {
        let f = paper.finish();
        let controls = f.controls();
        (
            paper.texture,
            paper.tone,
            controls,
            controls[4] != 0 && f.dark(dark),
        )
    };
    let rebuild = key(before) != key(after);
    if rebuild || before.alpha() != after.alpha() {
        refresh_textures(rebuild);
    }
    if (before.opacity_tenths == 0) != (after.opacity_tenths == 0) {
        apply_visibility();
    }
}

fn update_appearance() {
    let dark = unsafe { picker::system_dark() };
    let changed = APP.with(|app| {
        let mut app = app.borrow_mut();
        let finish = app
            .preview
            .unwrap_or_else(|| Paper::from(&app.settings))
            .finish();
        let previous = std::mem::replace(&mut app.dark, dark);
        finish.controls()[4] != 0 && finish.dark(previous) != finish.dark(dark)
    });
    if changed {
        refresh_textures(true);
    }
}

/// Strength-only previews reuse the same tile and change the window blend alpha.
fn refresh_textures(rebuild_tile: bool) {
    APP.with(|app| {
        let mut app = app.borrow_mut();
        let paper = app.preview.unwrap_or_else(|| Paper::from(&app.settings));
        let dark = app.dark;
        if (rebuild_tile || app.renderer.pixels.is_empty())
            && app
                .renderer
                .render(paper.texture, paper.tone, paper.finish(), dark)
                .is_none()
        {
            eprintln!("invalid paper texture");
            return;
        }
        let renderer = &app.renderer;
        unsafe {
            for overlay in &app.overlays {
                if let Err(error) = overlay::apply_texture(
                    overlay,
                    &renderer.pixels,
                    renderer.period,
                    paper.alpha(),
                ) {
                    eprintln!("apply overlay texture failed: {error}");
                }
            }
        }
    });
    if rebuild_tile {
        picker::refresh_sample();
    }
}

fn apply_visibility() {
    let clock = Clock::now();
    let visibility = APP.with(|app| {
        let mut app = app.borrow_mut();
        let manual = app.settings.enabled;
        let snoozed = app.snoozed;
        let excluded = app.hidden_by_exclusion;
        let rules = &app.settings.schedule;
        let result = rules.evaluate(&clock, true, false, false);
        let paper = app.preview.unwrap_or_else(|| Paper::from(&app.settings));
        let visibility = Visibility::resolve(
            manual,
            snoozed,
            excluded,
            result.visible != 0,
            paper.opacity_tenths,
        );
        let visible = visibility == Visibility::Visible;
        unsafe { schedule_window::refresh(result, rules, &clock, visibility) };
        if app.applied_visibility != Some(visible) {
            app.applied_visibility = Some(visible);
            for o in &app.overlays {
                unsafe { overlay::set_visible(o, visible) };
            }
        }
        visibility
    });
    tray::refresh_visibility(visibility);
}

fn ensure_overlays_topmost() {
    APP.with(|app| {
        let app = app.borrow();
        if app.applied_visibility != Some(true) {
            return;
        }
        for overlay in &app.overlays {
            if let Err(error) = unsafe { overlay::ensure_topmost(overlay) } {
                eprintln!("restore overlay z-order failed: {error}");
            }
        }
    });
}

/// 轮询前台应用，命中排除列表时隐藏纹理
fn poll_exclusion() {
    let fg = exclusion::foreground_process_name();
    APP.with(|app| {
        let mut app = app.borrow_mut();
        app.hidden_by_exclusion = foreground_is_excluded(&app.settings.exclusions, fg.as_deref());
    });
    apply_visibility();
}

unsafe extern "system" fn foreground_changed(
    _hook: HWINEVENTHOOK,
    _event: u32,
    _hwnd: HWND,
    _object_id: i32,
    _child_id: i32,
    _event_thread: u32,
    _event_time: u32,
) {
    poll_exclusion();
    ensure_overlays_topmost();
}

/// 显示器变化时重建覆盖层
fn rebuild_overlays() {
    let hinst = match unsafe { GetModuleHandleW(PCWSTR::null()) } {
        Ok(module) => HINSTANCE(module.0),
        Err(error) => {
            eprintln!("get module handle failed: {error}");
            return;
        }
    };
    match unsafe { overlay::spawn_all(hinst) } {
        Ok(mut new_overlays) => {
            let prepared = APP.with(|app| {
                let app = app.borrow();
                let paper = app.preview.unwrap_or_else(|| Paper::from(&app.settings));
                new_overlays.iter().try_for_each(|new_overlay| unsafe {
                    overlay::apply_texture(
                        new_overlay,
                        &app.renderer.pixels,
                        app.renderer.period,
                        paper.alpha(),
                    )
                })
            });
            if let Err(error) = prepared {
                unsafe { overlay::destroy_all(&mut new_overlays) };
                eprintln!("prepare replacement overlays failed: {error}");
                return;
            }
            APP.with(|app| {
                let mut app = app.borrow_mut();
                let mut old_overlays = std::mem::replace(&mut app.overlays, new_overlays);
                app.applied_visibility = None;
                unsafe { overlay::destroy_all(&mut old_overlays) };
            });
            apply_visibility();
        }
        Err(error) => eprintln!("rebuild overlays failed: {error}"),
    }
}

pub(crate) fn save_schedule(rules: ScheduleSettings) -> Result<(), SettingsError> {
    // The schedule dialog reports errors inline and keeps its draft.
    APP.with(|app| app.borrow_mut().settings.update(|s| s.schedule = rules))?;
    poll_exclusion();
    Ok(())
}

fn handle_command(hwnd: HWND, cmd: u32, fg_name: Option<String>) {
    let cmd = cmd as u16;
    match cmd {
        ID_TOGGLE => {
            if update_settings(|s| s.enabled = !s.enabled) {
                apply_visibility();
            }
        }
        ID_EXIT => unsafe {
            let _ = DestroyWindow(hwnd);
        },
        ID_PICKER => {
            let (language, paper) = APP.with(|app| {
                let app = app.borrow();
                (
                    locale::effective_language(app.settings.language),
                    Paper::from(&app.settings),
                )
            });
            if let Err(error) = unsafe { picker::open(hwnd, language, paper) } {
                settings_notice(
                    language,
                    &format!("无法打开选纸器，请使用托盘快捷菜单。\n{error}"),
                    &format!("Cannot open the paper picker. Use the tray shortcuts.\n{error}"),
                );
            }
        }
        ID_LOGIN_ENABLE | ID_LOGIN_DISABLE => {
            let changed = login_item::change(cmd == ID_LOGIN_ENABLE);
            APP.with(|app| app.borrow_mut().login_change_failed = !changed);
        }
        ID_SCHEDULE => {
            let (language, rules) = APP.with(|app| {
                let app = app.borrow();
                (
                    locale::effective_language(app.settings.language),
                    app.settings.schedule.clone(),
                )
            });
            match unsafe { schedule_window::open(hwnd, language, &rules) } {
                Ok(()) => poll_exclusion(),
                Err(error) => eprintln!("open schedule settings failed: {error}"),
            }
        }
        ID_SNOOZE_5 | ID_SNOOZE_15 => {
            let mins = if cmd == ID_SNOOZE_5 { 5 } else { 15 };
            APP.with(|app| app.borrow_mut().snoozed = true);
            apply_visibility();
            unsafe {
                if SetTimer(hwnd, TIMER_SNOOZE, mins * 60_000, None) == 0 {
                    APP.with(|app| app.borrow_mut().snoozed = false);
                    apply_visibility();
                    eprintln!(
                        "create snooze timer failed: {}",
                        windows::core::Error::from_win32()
                    );
                }
            }
        }
        ID_RESUME => {
            unsafe {
                let _ = KillTimer(hwnd, TIMER_SNOOZE);
            }
            APP.with(|app| app.borrow_mut().snoozed = false);
            apply_visibility();
        }
        ID_EXCLUDE => {
            if let Some(name) = fg_name {
                let own = std::env::current_exe()
                    .ok()
                    .and_then(|p| p.file_name().map(|s| s.to_string_lossy().to_lowercase()));
                if update_settings(|s| {
                    s.toggle_exclusion(&name, own.as_deref());
                }) {
                    APP.with(|app| {
                        let mut app = app.borrow_mut();
                        app.hidden_by_exclusion =
                            foreground_is_excluded(&app.settings.exclusions, Some(&name));
                    });
                    apply_visibility();
                }
            }
        }
        ID_LANG_SYSTEM | ID_LANG_ZH | ID_LANG_EN => {
            let selected = match cmd {
                ID_LANG_ZH => Some(locale::Language::ZhHans),
                ID_LANG_EN => Some(locale::Language::En),
                _ => None,
            };
            if update_settings(|s| s.language = selected) {
                apply_shell_language(hwnd);
            }
        }
        _ => {}
    }
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let taskbar_created = taskbar_created_message();
    if taskbar_created != 0 && msg == taskbar_created {
        let product = shell_product();
        APP.with(|app| {
            if let Some(icon) = app.borrow().tray_icon {
                if let Err(error) = tray::add_icon(hwnd, icon, product) {
                    eprintln!("restore tray icon failed: {error}");
                }
            }
        });
        return LRESULT(0);
    }

    match msg {
        WM_MENUSELECT => {
            let flags = (wparam.0 >> 16) as u32;
            // The closing notification precedes TrackPopupMenu's return. Avoid a
            // flash of the old paper until we know whether the user committed.
            if flags != 0xffff {
                let id = if flags & MF_POPUP.0 == 0 {
                    wparam.0 as u16
                } else {
                    0
                };
                show_choice(id, false);
            }
            LRESULT(0)
        }
        tray::WM_TRAY => {
            let event = lparam.0 as u32 & 0xffff;
            if matches!(event, WM_RBUTTONUP | WM_LBUTTONUP | NIN_KEYSELECT) {
                // 必须在弹菜单之前捕获前台应用（弹菜单会切前台）
                let fg = exclusion::foreground_process_name();
                // Only one surface may own a temporary preview at a time.
                if let Some(dialog) = picker::handle() {
                    SendMessageW(dialog, WM_CLOSE, WPARAM(0), LPARAM(0));
                }
                let login_item = login_item::status();
                let request = APP.with(|app| {
                    let app = app.borrow();
                    locale::MenuRequest {
                        language: app.settings.language,
                        schedule_visible: app
                            .settings
                            .schedule
                            .evaluate(&Clock::now(), true, false, false)
                            .visible
                            != 0,
                        enabled: app.settings.enabled,
                        texture_index: tex_idx(app.settings.texture),
                        opacity_tenths: app.settings.opacity_tenths,
                        tone: app.settings.tone,
                        foreground: fg.as_deref(),
                        snoozed: app.snoozed,
                        foreground_excluded: foreground_is_excluded(
                            &app.settings.exclusions,
                            fg.as_deref(),
                        ),
                        login_item,
                        login_change_failed: app.login_change_failed,
                    }
                });
                let cmd = tray::show_menu(hwnd, &request);
                show_choice(cmd as u16, true);
                if cmd != 0 {
                    handle_command(hwnd, cmd, fg);
                }
            }
            LRESULT(0)
        }
        WM_TIMER => match wparam.0 {
            TIMER_POLL => {
                poll_exclusion();
                ensure_overlays_topmost();
                LRESULT(0)
            }
            TIMER_SNOOZE => {
                let _ = KillTimer(hwnd, TIMER_SNOOZE);
                APP.with(|app| app.borrow_mut().snoozed = false);
                apply_visibility();
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        },
        WM_DISPLAYCHANGE => {
            rebuild_overlays();
            LRESULT(0)
        }
        WM_THEMECHANGED | WM_SYSCOLORCHANGE => {
            update_appearance();
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_TIMECHANGE | WM_SETTINGCHANGE => {
            if msg == WM_SETTINGCHANGE {
                update_appearance();
            }
            if msg == WM_SETTINGCHANGE && APP.with(|app| app.borrow().settings.language.is_none()) {
                apply_shell_language(hwnd);
            }
            poll_exclusion();
            LRESULT(0)
        }
        WM_POWERBROADCAST if wparam.0 == PBT_APMRESUMEAUTOMATIC as usize => {
            poll_exclusion();
            LRESULT(1)
        }
        WM_DESTROY => {
            let _ = KillTimer(hwnd, TIMER_POLL);
            let _ = KillTimer(hwnd, TIMER_SNOOZE);
            tray::remove_icon(hwnd);
            APP.with(|app| {
                let mut app = app.borrow_mut();
                overlay::destroy_all(&mut app.overlays);
                if let Some(icon) = app.tray_icon.take() {
                    let _ = DestroyIcon(icon);
                }
                if let Some(hook) = app.foreground_hook.take() {
                    let _ = UnhookWinEvent(hook);
                }
            });
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

pub(crate) fn run() -> windows::core::Result<()> {
    // 单实例身份 = 现有设置目录：同目录已有实例时安静退出，其余锁错误
    // 按启动失败处理。锁持有到 run() 结束，早期初始化失败同样释放。
    let _instance_lock =
        match instance::acquire(&settings::settings_dir()).inspect_err(|error| {
            settings_notice(
                locale::system_language(),
                &format!(
                    "无法锁定设置目录。请检查权限后重新启动。\n{}\n{error}",
                    settings::settings_dir().display()
                ),
                &format!(
                    "Cannot lock the settings folder. Check permissions and restart.\n{}\n{error}",
                    settings::settings_dir().display()
                ),
            );
        })? {
            instance::Acquired::Held(lock) => lock,
            instance::Acquired::AlreadyRunning => return Ok(()),
        };

    unsafe {
        // 多显示器不同 DPI 时保证拿到物理像素坐标
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

        let (loaded, repaired) = match Settings::load() {
            Ok(loaded) => loaded,
            Err(SettingsError::ChangedOnDisk) => {
                reload_notice(locale::system_language());
                return Ok(());
            }
            Err(SettingsError::RecoveryRequired(path)) => {
                recovery_notice(locale::system_language(), &path);
                return Ok(());
            }
            Err(SettingsError::Io(error)) => {
                settings_notice(locale::system_language(),
                    &format!("无法读取或迁移设置。请检查目录权限后重新启动。\n{}\n{error}", settings::settings_dir().display()),
                    &format!("Cannot read or migrate settings. Check folder permissions and restart.\n{}\n{error}", settings::settings_dir().display()));
                return Ok(());
            }
        };
        if repaired {
            settings_notice(locale::effective_language(loaded.language),
                "部分设置无法读取。有效设置已保留，其他项使用默认值。保存前会保留原文件（settings.recovery-*.json 或原迁移文件）。",
                "Some settings could not be read. Valid values were kept and others reset. The original will be preserved before saving (settings.recovery-*.json or the legacy file).");
        }
        APP.with(|app| app.borrow_mut().settings = loaded);
        let _ = taskbar_created_message();

        let hinst = HINSTANCE(GetModuleHandleW(PCWSTR::null())?.0);
        overlay::register_class(hinst)?;
        let icon = tray::create_app_icon()
            .or_else(|_| LoadIconW(HINSTANCE::default(), IDI_APPLICATION))?;
        let product = shell_product();
        let hwnd = match tray::create_control_window(Some(wndproc), icon, hinst, product) {
            Ok(hwnd) => hwnd,
            Err(error) => {
                let _ = DestroyIcon(icon);
                return Err(error);
            }
        };
        if let Err(error) = tray::add_icon(hwnd, icon, product) {
            let _ = DestroyWindow(hwnd);
            let _ = DestroyIcon(icon);
            return Err(error);
        }
        APP.with(|app| app.borrow_mut().tray_icon = Some(icon));

        let overlays = match overlay::spawn_all(hinst) {
            Ok(overlays) => overlays,
            Err(error) => {
                let _ = DestroyWindow(hwnd);
                return Err(error);
            }
        };
        APP.with(|app| {
            let mut app = app.borrow_mut();
            app.overlays = overlays;
            app.dark = picker::system_dark();
        });
        refresh_textures(true);
        poll_exclusion();

        let hook = SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            HMODULE::default(),
            Some(foreground_changed),
            0,
            0,
            WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
        );
        let poll_interval = if hook.0.is_null() {
            500
        } else {
            APP.with(|app| app.borrow_mut().foreground_hook = Some(hook));
            2_000
        };
        if SetTimer(hwnd, TIMER_POLL, poll_interval, None) == 0 {
            let _ = DestroyWindow(hwnd);
            return Err(windows::core::Error::from_win32());
        }

        let mut msg = MSG::default();
        loop {
            let status = GetMessageW(&mut msg, HWND::default(), 0, 0).0;
            if status == -1 {
                let error = windows::core::Error::from_win32();
                let _ = DestroyWindow(hwnd);
                return Err(error);
            }
            if status == 0 {
                break;
            }
            if picker::translate(&msg)
                || schedule_window::handle()
                    .is_some_and(|dialog| IsDialogMessageW(dialog, &msg).as_bool())
            {
                continue;
            }
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picker_saves_only_edited_finish_values_across_restarts() {
        use std::fs;
        use sue_paper::finish::{Appearance, Preset};

        const INITIAL: &str = r#"{"paperFinishes":{
            "ClassicMatte":{"preset":"custom","custom":[115.000000000000000001,90,88,24,30,8],"future":1.000000000000000001},
            "RicePaper":{"preset":"fine","future":0.123456789123456789}
        }}"#;
        let dir = settings::settings_dir();
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        fs::write(&path, INITIAL).unwrap();
        let reopen = || {
            let (settings, repaired) = Settings::load().unwrap();
            assert!(!repaired);
            let draft = Paper::from(&settings);
            APP.with(|app| app.borrow_mut().settings = settings);
            draft
        };
        let save = |draft| {
            preview_paper(Some(draft));
            assert!(commit_paper(Some(draft)).unwrap());
            reopen()
        };
        let mut draft = reopen();
        draft.finishes.adjust(0, 0, 155);
        preview_paper(Some(draft));
        assert!(!commit_paper(None).unwrap());
        assert_eq!(fs::read_to_string(&path).unwrap(), INITIAL);
        draft = reopen();
        let mut expected = Settings::load().unwrap().0.paper_finishes;
        for mode in [Appearance::Dark, Appearance::Light] {
            draft.finishes.0[0].appearance = mode;
            draft = save(draft);
            expected["ClassicMatte"]["appearance"] = serde_json::json!(mode);
            assert_eq!(Settings::load().unwrap().0.paper_finishes, expected);
        }
        draft.finishes.adjust(0, 0, 155);
        draft.finishes.choose(0, Preset::Fine);
        draft = save(draft);
        draft.finishes.choose(0, Preset::Custom);
        assert_eq!(draft.finish().controls()[0], 115);
        draft.finishes.adjust(0, 1, 95);
        draft = save(draft);
        expected["ClassicMatte"]["custom"][1] = 95.into();
        assert_eq!(Settings::load().unwrap().0.paper_finishes, expected);
        assert!(fs::read_to_string(&path)
            .unwrap()
            .contains("115.000000000000000001"));
        draft.finishes.adjust(0, 0, 155);
        draft = save(draft);
        expected["ClassicMatte"]["custom"][0] = 155.into();
        assert_eq!(draft.finish().controls()[0], 155);
        assert_eq!(Settings::load().unwrap().0.paper_finishes, expected);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn finish_and_zero_strength_roll_back_together_on_conflict_then_retry() {
        use std::fs;
        use sue_paper::finish::Preset;

        const EXTERNAL: &str = r#"{"intensity":15.7,"paperFinishes":{"ClassicMatte":{"preset":"custom","custom":[115,90,88,24,30,8]},"RicePaper":{"preset":"coarse","future":0.123456789123456789}}}"#;
        let initial = EXTERNAL.replace("coarse", "fine");
        let dir = settings::settings_dir();
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        fs::write(&path, &initial).unwrap();
        let reopen = || {
            let (saved, repaired) = Settings::load().unwrap();
            assert!(!repaired);
            APP.with(|app| app.borrow_mut().settings = saved.clone());
            apply_visibility();
            saved
        };
        let trial = |saved: &Settings| {
            let mut paper = Paper::from(saved);
            paper.finishes.adjust(0, 0, 155);
            paper.tone = Tone::LightWarm;
            paper.opacity_tenths = 0;
            preview_paper(Some(paper));
            APP.with(|app| assert_eq!(app.borrow().applied_visibility, Some(false)));
            paper
        };
        let check_rollback = |saved: &Settings, bytes: &str| {
            assert_eq!(fs::read_to_string(&path).unwrap(), bytes);
            APP.with(|app| {
                let app = app.borrow();
                assert_eq!(&app.settings, saved);
                assert!(app.preview.is_none());
                assert_eq!(app.applied_visibility, Some(true));
                assert_eq!(app.renderer.period, (texture::TILE * 115 + 50) / 100);
            });
        };
        let saved = reopen();
        trial(&saved);
        assert!(!commit_paper(None).unwrap());
        check_rollback(&saved, &initial);

        let draft = trial(&saved);
        let blocker = path.with_extension(format!("{}.tmp", std::process::id()));
        fs::write(&blocker, "busy").unwrap();
        assert!(matches!(
            commit_paper(Some(draft)),
            Err(SettingsError::Io(_))
        ));
        check_rollback(&saved, &initial);
        fs::remove_file(blocker).unwrap();

        for at_install in [false, true] {
            preview_paper(Some(draft));
            if at_install {
                fs::write(&path, &initial).unwrap();
                settings::BEFORE_INSTALL.set(Some(|path| fs::write(path, EXTERNAL).unwrap()));
            } else {
                fs::write(&path, EXTERNAL).unwrap();
            }
            assert!(matches!(
                commit_paper(Some(draft)),
                Err(SettingsError::ChangedOnDisk)
            ));
            check_rollback(&saved, EXTERNAL);
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        }

        let restored = reopen();
        let draft = trial(&restored);
        assert!(commit_paper(Some(draft)).unwrap());
        let restarted = Settings::load().unwrap().0;
        assert_eq!(Paper::from(&restarted), draft);
        assert_eq!(draft.finishes.0[4].preset, Preset::Coarse);
        assert_eq!(
            restarted.paper_finishes["RicePaper"],
            restored.paper_finishes["RicePaper"]
        );
        assert!(fs::read_to_string(&path)
            .unwrap()
            .contains("0.123456789123456789"));
        APP.with(|app| {
            let app = app.borrow();
            assert_eq!(app.settings, restarted);
            assert_eq!(app.applied_visibility, Some(false));
        });
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn preview_recomposes_effective_finish_but_reuses_pixels_across_zero() {
        use sue_paper::finish::{Appearance, Preset};
        let mut draft = Paper::from(&Settings::default());
        let pixels = || APP.with(|app| app.borrow().renderer.pixels.clone());
        draft.finishes.choose(0, Preset::Adaptive);
        preview_paper(Some(draft));
        let light = pixels();
        draft.finishes.0[0].appearance = Appearance::Dark;
        preview_paper(Some(draft));
        let dark = pixels();
        assert!(dark != light);
        draft.tone = Tone::WarmPaper;
        preview_paper(Some(draft));
        let warm = pixels();
        assert!(warm != dark);
        // A full composition would repopulate the sample even on a cache hit.
        APP.with(|app| app.borrow_mut().renderer.sample.clear());
        for strength in [17, 0, 100] {
            preview_paper(draft.select(ID_INT_BASE + strength));
            assert!(pixels() == warm);
            APP.with(|app| assert!(app.borrow().renderer.sample.is_empty()));
        }
        preview_paper(None);
        assert!(pixels() == paper::neutral(0));
        APP.with(|app| assert!(!app.borrow().renderer.sample.is_empty()));
    }

    #[test]
    fn open_tray_tracks_zero_preview_cancel_commit_and_return_to_nonzero() {
        use locale::{Language, MenuRequest, Visibility::*};
        let language = Language::En;
        unsafe {
            let (panel, status) =
                schedule_window::test_panel(language, &ScheduleSettings::default());
            apply_visibility();
            for (strength, commit, expected) in [
                (0, false, Visible),
                (0, true, ZeroIntensity),
                (17, false, ZeroIntensity),
                (17, true, Visible),
            ] {
                let (settings, _) = Settings::load().unwrap();
                let request = MenuRequest {
                    language: Some(language),
                    schedule_visible: true,
                    enabled: true,
                    texture_index: 0,
                    opacity_tenths: settings.opacity_tenths,
                    tone: settings.tone,
                    foreground: None,
                    snoozed: false,
                    foreground_excluded: false,
                    login_item: login_item::State::Off,
                    login_change_failed: false,
                };
                let check = |state: Visibility| {
                    assert!(status().starts_with(state.label(language)));
                    APP.with(|app| {
                        assert_eq!(app.borrow().applied_visibility, Some(state == Visible))
                    });
                };
                let command = ID_INT_BASE + strength;
                let result = tray::with_menu(&request, |root| {
                    let row = || {
                        let mut text = [0; 64];
                        let id = u32::from(ID_VISIBILITY);
                        assert_ne!(GetMenuState(root, id, MF_BYCOMMAND) & MF_GRAYED.0, 0);
                        let len = GetMenuStringW(root, id, Some(&mut text), MF_BYCOMMAND);
                        String::from_utf16_lossy(&text[..len as usize])
                    };
                    assert_eq!(row(), request.visibility().label(language));
                    wndproc(
                        HWND::default(),
                        WM_MENUSELECT,
                        WPARAM(usize::from(command)),
                        LPARAM(0),
                    );
                    let preview = if strength == 0 {
                        ZeroIntensity
                    } else {
                        Visible
                    };
                    check(preview);
                    assert_eq!(row(), preview.label(language));
                    assert_eq!(Settings::load().unwrap().0, settings);
                    wndproc(
                        HWND::default(),
                        WM_MENUSELECT,
                        WPARAM(0xffff0000),
                        LPARAM(0),
                    );
                    assert_eq!(row(), preview.label(language));
                    if commit {
                        u32::from(command)
                    } else {
                        0
                    }
                });
                assert_eq!(result, if commit { u32::from(command) } else { 0 });
                assert_eq!(
                    commit_paper(Paper::from(&settings).select(result as u16)).unwrap(),
                    commit
                );
                check(expected);
                let saved = Settings::load().unwrap().0;
                APP.with(|app| assert_eq!(app.borrow().settings, saved));
            }
            SendMessageW(panel, WM_CLOSE, WPARAM(0), LPARAM(0));
        }
        std::fs::remove_dir_all(settings::settings_dir()).unwrap();
    }

    #[test]
    fn preview_is_non_cumulative_and_cancel_restores_saved_settings() {
        let saved = APP.with(|app| app.borrow().settings.clone());
        show_choice(ID_TEX_BASE + 7, false);
        APP.with(|app| assert_eq!(app.borrow().preview.unwrap().texture, TextureKind::Mulberry));
        show_choice(ID_INT_BASE, false);
        APP.with(|app| {
            let app = app.borrow();
            let preview = app.preview.unwrap();
            assert_eq!(preview.texture, saved.texture);
            assert_eq!(preview.alpha(), 0);
            assert_eq!(app.applied_visibility, Some(false));
            assert_eq!(app.settings, saved);
        });
        show_choice(ID_TONE_BASE + 1, false);
        APP.with(|app| assert_eq!(app.borrow().preview.unwrap().tone, Tone::LightWarm));
        show_choice(0, true);
        APP.with(|app| {
            let app = app.borrow();
            assert_eq!(app.preview, None);
            assert_eq!(app.applied_visibility, Some(true));
            assert_eq!(app.settings, saved);
            assert_eq!(
                app.renderer.pixels,
                texture::generate_tile(saved.texture, 30)
            );
        });
    }

    #[test]
    fn tray_highlight_uses_that_papers_finish_then_rolls_back_without_writing() {
        let saved = APP.with(|app| {
            let mut app = app.borrow_mut();
            app.settings
                .paper_finishes
                .insert("RicePaper".into(), serde_json::json!({"preset":"coarse"}));
            app.settings.enabled = false;
            app.snoozed = true;
            app.hidden_by_exclusion = true;
            app.settings.clone()
        });
        show_choice(ID_TEX_BASE + 4, false);
        APP.with(|app| {
            let app = app.borrow();
            assert_eq!(app.renderer.period, 896);
            assert_eq!(app.preview.unwrap().opacity_tenths, 200);
        });
        show_choice(0, true);
        APP.with(|app| {
            let app = app.borrow();
            assert!(app.preview.is_none());
            assert_eq!(app.renderer.period, texture::TILE);
            assert_eq!(app.settings, saved);
            assert!(app.snoozed && app.hidden_by_exclusion);
        });
    }

    #[test]
    fn intensity_steps_stay_fixed() {
        let paper = Paper::from(&Settings::default());
        for (percent, alpha) in [(0, 0), (1, 3), (50, 128), (100, 255)] {
            assert_eq!(paper.select(ID_INT_BASE + percent).unwrap().alpha(), alpha);
        }
        assert_eq!(paper.opacity_tenths, 200);
        assert_eq!(paper.select(ID_INT_BASE + 67), Some(paper));
        assert_eq!(paper.select(ID_SNOOZE_5), None);
    }

    #[test]
    fn foreground_exclusion_matches_the_process_name_only() {
        let exclusions = vec!["photos.exe".to_string()];
        assert!(foreground_is_excluded(&exclusions, Some("photos.exe")));
        assert!(!foreground_is_excluded(&exclusions, Some("notes.exe")));
        assert!(!foreground_is_excluded(&exclusions, None));
    }
}
