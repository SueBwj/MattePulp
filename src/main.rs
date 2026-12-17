//! MattePulp：Windows 屏幕纸张纹理覆盖工具（界面名称为柔纸 / MattePulp）
//! 核心功能包括全屏程序生成纸张纹理、鼠标键盘穿透、
//! 托盘控制、简体中文或英文菜单、应用排除列表、打盹、多显示器。
//! 可执行文件名仍是 sue-paper。

#![windows_subsystem = "windows"]

#[cfg(windows)]
mod exclusion;
#[cfg(windows)]
mod instance;
#[cfg(windows)]
mod locale;
#[cfg(windows)]
mod login_item;
#[cfg(windows)]
mod monitor;
#[cfg(windows)]
mod overlay;
#[cfg(windows)]
mod schedule_clock;
#[cfg(windows)]
mod schedule_window;
#[cfg(windows)]
mod settings;
#[cfg(windows)]
use sue_paper::texture;
#[cfg(windows)]
mod tray;

#[cfg(windows)]
mod windows_app;
#[cfg(windows)]
use windows_app::*;

#[cfg(windows)]
fn main() {
    if let Err(error) = run() {
        eprintln!("MattePulp failed: {error}");
    }
}

#[cfg(not(windows))]
fn main() -> Result<(), &'static str> {
    Err("Use ./build-macos.sh on macOS or ./build-linux.sh on Linux.")
}
