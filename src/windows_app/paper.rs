//! Device-independent drawing for the Windows paper buttons. GDI adds the
//! localized text and keyboard focus cue to the same top-down DIB.
use std::sync::OnceLock;
use std::time::Instant;
use sue_paper::texture::{generate_tile, KINDS, TILE};

pub fn neutral(index: usize) -> &'static [u8] {
    static TILES: [OnceLock<Vec<u8>>; KINDS.len()] = [const { OnceLock::new() }; KINDS.len()];
    TILES[index].get_or_init(|| generate_tile(KINDS[index], 30))
}

const SIZE: usize = 44;
type Rgb = [u8; 3];
pub type Swatch = Vec<Rgb>;

pub fn swatches() -> [Swatch; KINDS.len()] {
    std::array::from_fn(|i| swatch(neutral(i), TILE))
}

pub fn swatch(tile: &[u8], period: usize) -> Swatch {
    tile.chunks_exact(4 * period)
        .take(SIZE)
        .flat_map(|row| row.as_chunks::<4>().0.iter().take(SIZE))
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

pub const HEIGHT: i32 = 520;
pub const WIDTH: i32 = 400;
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
}

pub const LIGHT: Palette = Palette {
    background: [245, 245, 242],
    ink: [33, 84, 69],
    text: [30, 30, 30],
    surface: [255; 3],
    edge: [218, 220, 217],
};
pub const DARK: Palette = Palette {
    background: [30, 31, 30],
    ink: [156, 219, 191],
    text: [245; 3],
    surface: [44, 45, 44],
    edge: [76, 79, 77],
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
    let x = (x + 21.5).clamp(0., 43.);
    let y = (y + 21.5).clamp(0., 43.);
    let row = |j: usize| {
        let i = x as usize;
        let start = j * SIZE;
        mix(
            swatch[start + i],
            swatch[start + (i + 1).min(SIZE - 1)],
            x.fract(),
        )
    };
    mix(
        row(y as usize),
        row((y as usize + 1).min(SIZE - 1)),
        y.fract(),
    )
}

pub struct Button {
    pub palette: Palette,
    pub selected: bool,
    pub pressed: bool,
    pub progress: f32,
}

impl Button {
    pub fn draw(&self, pixels: &mut [[u8; 4]], width: usize, swatch: Option<&Swatch>) {
        let height = pixels.len() / width;
        let w = if swatch.is_some() { 180. } else { 86. };
        let scale = width as f32 / w;
        // The height rounds up at 125% DPI. Keep the sample square.
        let h = height as f32 / scale;
        let colors = self.palette;
        let edge = if self.selected {
            colors.ink
        } else {
            colors.edge
        };
        let tint = if self.pressed {
            0.20
        } else if self.selected {
            0.11
        } else {
            0.02
        };
        let fill = mix(colors.surface, colors.ink, tint);
        let p = self.progress;
        let lift = if self.selected && p < 0.78 {
            (std::f32::consts::PI * p / 0.78).sin().powi(2)
        } else {
            0.
        };
        // Inverse rotation around the lifted sample center.
        let (sin, cos) = (0.10 * lift).sin_cos();
        for (j, row) in pixels.chunks_exact_mut(width).enumerate() {
            let y = (j as f32 + 0.5) / scale - h * 0.5;
            for (i, pixel) in row.iter_mut().enumerate() {
                let x = (i as f32 + 0.5) / scale;
                let d = rounded(x - w * 0.5, y, w * 0.5, h * 0.5, 9.);
                let border = mix(colors.background, edge, 0.5 - scale * d);
                let mut color = mix(border, fill, 0.5 - scale * (d + 1.));
                if let Some(swatch) = swatch {
                    if x < 59. {
                        let u = (x - 29.) * cos - (y + 3. * lift) * sin;
                        let v = (x - 29.) * sin + (y + 3. * lift) * cos;
                        if lift > 0.01 {
                            let shadow = rounded(u, v - 2., 22., 22., 5.);
                            color = mix(
                                color,
                                [0; 3],
                                0.25 * lift * (0.5 - shadow / 8.).clamp(0., 1.),
                            );
                        }
                        let alpha = 0.5 - scale * rounded(u, v, 22., 22., 5.);
                        if alpha > 0. {
                            color = mix(color, sample(swatch, u, v), alpha);
                        }
                    } else if self.selected && x > w - 21. && p > 0.32 {
                        let a = stroke(x - w + 19., y, 3., 4., (p - 0.32) / 0.20);
                        let b = stroke(x - w + 16., y - 4., 6., -8., (p - 0.52) / 0.48);
                        color = mix(color, colors.ink, 0.5 - scale * a.min(b));
                    }
                }
                *pixel = [color[2], color[1], color[0], 255];
            }
        }
    }
}
