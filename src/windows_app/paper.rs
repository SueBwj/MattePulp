//! Device-independent drawing for the Windows paper buttons. GDI adds the
//! localized text and keyboard focus cue to the same top-down DIB.
use std::sync::OnceLock;
use std::time::Instant;
use sue_paper::texture::{generate_tile, KINDS, TILE};

pub fn neutral(index: usize) -> &'static [u8] {
    static TILES: [OnceLock<Vec<u8>>; KINDS.len()] = [const { OnceLock::new() }; KINDS.len()];
    TILES[index].get_or_init(|| generate_tile(KINDS[index], 30))
}

pub const COLUMNS: i32 = 4;
pub const CARD_WIDTH: i32 = 120;
pub const CARD_HEIGHT: i32 = 100;
pub const INSET: i32 = 6;
pub const SAMPLE_WIDTH: usize = (CARD_WIDTH - 2 * INSET) as usize;
pub const SAMPLE_HEIGHT: usize = 48;

pub fn card_origin(index: i32) -> (i32, i32) {
    (
        16 + index % COLUMNS * (CARD_WIDTH + 8),
        40 + index / COLUMNS * (CARD_HEIGHT + 8),
    )
}

type Rgb = [u8; 3];
pub type Swatch = Vec<Rgb>;

pub fn swatches() -> [Swatch; KINDS.len()] {
    std::array::from_fn(|i| swatch(neutral(i), TILE))
}

pub fn swatch(tile: &[u8], period: usize) -> Swatch {
    tile.chunks_exact(4 * period)
        .take(SAMPLE_HEIGHT)
        .flat_map(|row| row.as_chunks::<4>().0.iter().take(SAMPLE_WIDTH))
        .map(|pixel| {
            // The tile is already premultiplied BGRA. Round at each pass.
            let mut rgb = [244, 240, 232];
            for _ in 0..2 {
                for (i, value) in rgb.iter_mut().enumerate() {
                    let rest = u16::from(255 - pixel[3]) * u16::from(*value);
                    *value = pixel[2 - i] + ((rest + 127) / 255) as u8;
                }
            }
            rgb
        })
        .collect()
}

pub fn percent(opacity_tenths: u32) -> u32 {
    (opacity_tenths + 1) / 3
}

// Native focus and end-track notifications can repeat the initial position.
// Keep the exact legacy opacity until the user moves to another step.
pub fn move_slider(opacity_tenths: &mut u32, position: u32) -> bool {
    if position > 100 || percent(*opacity_tenths) == position {
        return false;
    }
    *opacity_tenths = position * 3;
    true
}

pub const HEIGHT: i32 = 486;
pub const WIDTH: i32 = 536;
pub const EXTRA: i32 = 320;

// Scale raster, text and input bounds together on short high-DPI displays.
pub fn layout_dpi(dpi: i32, message_height: i32, width: i32, height: i32, expanded: bool) -> i32 {
    dpi.max(message_height * 96 / 13)
        .min(width * 96 / if expanded { WIDTH + EXTRA } else { WIDTH })
        .min(height * 96 / HEIGHT)
        .max(1)
}

#[derive(Clone, Copy)]
pub struct Selection {
    pub index: usize,
    started: Option<Instant>,
    pub confirming: bool,
}

impl Selection {
    pub fn restored(index: usize) -> Self {
        Self {
            index,
            started: None,
            confirming: false,
        }
    }

    pub fn select(&mut self, index: usize, animate: bool, now: Instant) {
        if self.index != index {
            self.confirming = false;
            self.index = index;
            self.started = animate.then_some(now);
        }
    }

    pub fn stop_motion(&mut self) {
        self.started = None;
    }

    pub fn request_confirm(&mut self, now: Instant) -> bool {
        self.confirming = self.progress(now) < 1.;
        !self.confirming
    }

    pub fn progress(self, now: Instant) -> f32 {
        self.started.map_or(1., |start| {
            (now.duration_since(start).as_secs_f32() / 0.34).min(1.)
        })
    }
}

#[derive(Clone, Copy)]
pub struct Palette {
    pub background: Rgb,
    pub ink: Rgb,
    pub text: Rgb,
    pub surface: Rgb,
    pub edge: Rgb,
    pub high_contrast: bool,
}

pub const LIGHT: Palette = Palette {
    background: [245, 245, 242],
    ink: [33, 84, 69],
    text: [30, 30, 30],
    surface: [255; 3],
    edge: [218, 220, 217],
    high_contrast: false,
};
pub const DARK: Palette = Palette {
    background: [30, 31, 30],
    ink: [156, 219, 191],
    text: [245; 3],
    surface: [44, 45, 44],
    edge: [76, 79, 77],
    high_contrast: false,
};

fn mix(a: Rgb, b: Rgb, t: f32) -> Rgb {
    if t <= 0. {
        return a;
    }
    if t >= 1. {
        return b;
    }
    std::array::from_fn(|i| (a[i] as f32 * (1. - t) + b[i] as f32 * t).round() as u8)
}

// Signed distance from the edge, negative inside. Blend across one physical
// pixel so corners and the two round-ended strokes stay smooth at any DPI.
fn rounded(x: f32, y: f32, half_w: f32, half_h: f32, radius: f32) -> f32 {
    let x = x.abs() - half_w + radius;
    let y = y.abs() - half_h + radius;
    x.max(y).min(0.) + (x.max(0.).powi(2) + y.max(0.).powi(2)).sqrt() - radius
}

fn stroke(x: f32, y: f32, dx: f32, dy: f32, fraction: f32) -> f32 {
    if fraction <= 0. {
        return f32::INFINITY;
    }
    let t = ((x * dx + y * dy) / (dx * dx + dy * dy)).clamp(0., fraction.min(1.));
    ((x - t * dx).powi(2) + (y - t * dy).powi(2)).sqrt() - 1.
}

fn sample(swatch: &Swatch, x: f32, y: f32) -> Rgb {
    let x = (x + (SAMPLE_WIDTH - 1) as f32 * 0.5).clamp(0., (SAMPLE_WIDTH - 1) as f32);
    let y = (y + (SAMPLE_HEIGHT - 1) as f32 * 0.5).clamp(0., (SAMPLE_HEIGHT - 1) as f32);
    let row = |j: usize| {
        let i = x as usize;
        let start = j * SAMPLE_WIDTH;
        mix(
            swatch[start + i],
            swatch[start + (i + 1).min(SAMPLE_WIDTH - 1)],
            x.fract(),
        )
    };
    mix(
        row(y as usize),
        row((y as usize + 1).min(SAMPLE_HEIGHT - 1)),
        y.fract(),
    )
}

pub struct Button {
    pub palette: Palette,
    pub selected: bool,
    pub pressed: bool,
    pub hovered: bool,
    pub progress: f32,
}

impl Button {
    pub fn draw(&self, pixels: &mut [[u8; 4]], width: usize, scale: f32, swatch: Option<&Swatch>) {
        let height = pixels.len() / width;
        let w = width as f32 / scale;
        let h = height as f32 / scale;
        let colors = self.palette;
        let edge = if self.selected || self.hovered || self.pressed {
            colors.ink
        } else {
            colors.edge
        };
        let thickness = if self.pressed {
            3.
        } else if self.selected {
            2.
        } else {
            1.
        };
        let tint = if colors.high_contrast {
            0.
        } else if self.pressed {
            0.24
        } else if self.hovered {
            0.16
        } else if self.selected {
            0.10
        } else {
            0.
        };
        let fill = mix(colors.surface, colors.ink, tint);
        let p = self.progress;
        let lift = if self.selected && p < 0.78 {
            (std::f32::consts::PI * p / 0.78).sin().powi(2)
        } else {
            0.
        };
        // Keep the sample inside the outline even at the peak of the lift.
        let (sin, cos) = (0.03 * lift).sin_cos();
        let shift = if self.pressed {
            2.
        } else if self.hovered {
            -2.
        } else {
            0.
        };
        let half_w = SAMPLE_WIDTH as f32 * 0.5;
        let half_h = SAMPLE_HEIGHT as f32 * 0.5;
        let cy = INSET as f32 + half_h + shift * (1. - lift) - 2. * lift;
        for (j, row) in pixels.chunks_exact_mut(width).enumerate() {
            let y = (j as f32 + 0.5) / scale;
            for (i, pixel) in row.iter_mut().enumerate() {
                let x = (i as f32 + 0.5) / scale;
                let dx = x - w * 0.5;
                let d = rounded(dx, y - h * 0.5, w * 0.5, h * 0.5, 8.);
                let border = mix(colors.background, edge, 0.5 - scale * d);
                let mut color = mix(border, fill, 0.5 - scale * (d + thickness));
                if let Some(swatch) = swatch {
                    let u = dx * cos - (y - cy) * sin;
                    let v = dx * sin + (y - cy) * cos;
                    let sd = rounded(u, v, half_w, half_h, 5.);
                    if sd * scale < 0.5 {
                        let rgb = mix(
                            sample(swatch, u, v),
                            colors.text,
                            0.24 * (1. + sd * scale).clamp(0., 1.),
                        );
                        color = mix(color, rgb, 0.5 - scale * sd);
                    }
                    // With system contrast colors the normal and hot edges
                    // can be identical. Mark hover below the lifted sample.
                    if colors.high_contrast && self.hovered && !self.pressed {
                        let line = rounded(dx, y - (INSET as f32 + 2. * half_h + 1.), 16., 1., 1.);
                        color = mix(color, colors.ink, 0.5 - scale * line);
                    }
                    if self.selected {
                        // Keep the check fixed while the paper moves beneath it.
                        let bx = dx - half_w + 14.;
                        let by = y - INSET as f32 - 14.;
                        let disk = bx.hypot(by);
                        color = mix(color, colors.background, 0.5 - scale * (disk - 11.5));
                        color = mix(color, colors.ink, 0.5 - scale * (disk - 10.));
                        let a = stroke(bx + 4., by, 3., 3., (p - 0.32) / 0.20);
                        let b = stroke(bx + 1., by - 3., 5., -6., (p - 0.52) / 0.48);
                        color = mix(color, colors.background, 0.5 - scale * a.min(b));
                    }
                }
                *pixel = [color[2], color[1], color[0], 255];
            }
        }
    }
}
