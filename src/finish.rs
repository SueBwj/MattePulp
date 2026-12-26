//! Per-paper surface finish. Input is always a neutral, premultiplied 30% tile.
//! Scale and the existing strength belong to the compositor.
use crate::{
    texture::{TextureKind, TILE},
    tone::Tone,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::f64::consts::PI;

const N: usize = TILE * TILE;
pub type Controls = [u8; 6];
pub const ORIGINAL: Controls = [100, 100, 100, 0, 0, 0];

pub fn valid([scale, grain, base, fiber, adapt, soften]: Controls) -> bool {
    (50..=250).contains(&scale)
        && grain <= 200
        && [base, fiber, adapt, soften].iter().all(|&v| v <= 100)
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Preset {
    #[default]
    Original,
    Adaptive,
    Fine,
    Coarse,
    Fiber,
    Custom,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Appearance {
    #[default]
    Auto,
    Light,
    Dark,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Serialize)]
pub struct Finish {
    pub preset: Preset,
    pub appearance: Appearance,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom: Option<Controls>,
}

impl Finish {
    /// Read one entry from paperFinishes. Invalid fields cannot invalidate other papers.
    pub fn read(entry: &Value) -> Self {
        let custom = entry["custom"].as_array().and_then(|values| {
            // JSON writers can spell a whole slider value as 100 or 100.0.
            let mut knobs = [0; 6];
            if values.len() != knobs.len() {
                return None;
            }
            for (dst, value) in knobs.iter_mut().zip(values) {
                let n = value.as_f64()?;
                if n != f64::from(n as u8) {
                    return None;
                }
                *dst = n as u8;
            }
            valid(knobs).then_some(knobs)
        });
        let mut preset = entry["preset"]
            .as_str()
            .and_then(|s| Preset::deserialize(Value::from(s)).ok())
            .unwrap_or_default();
        if preset == Preset::Custom && custom.is_none() {
            preset = Preset::Original;
        }
        Self {
            preset,
            appearance: entry["appearance"]
                .as_str()
                .and_then(|s| Appearance::deserialize(Value::from(s)).ok())
                .unwrap_or_default(),
            custom,
        }
    }

    /// Merge only this paper into the caller's local draft. Omitted custom keeps the
    /// previously saved controls, including when returning to the original look.
    pub fn store(self, papers: &mut Map<String, Value>, paper: TextureKind) -> bool {
        if self.custom.is_some_and(|v| !valid(v)) {
            return false;
        }
        let Value::String(id) = serde_json::json!(paper) else {
            return false;
        };
        let mut entry = papers
            .get(&id)
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let Value::Object(fields) = serde_json::json!(self) else {
            return false;
        };
        entry.extend(fields);
        let next = Value::Object(entry);
        if Self::read(&next).preset != self.preset {
            return false;
        }
        papers.insert(id, next);
        true
    }

    pub fn controls(self) -> Controls {
        match self.preset {
            Preset::Original => ORIGINAL,
            Preset::Adaptive => [100, 110, 85, 0, 80, 0],
            Preset::Fine => [85, 80, 80, 0, 18, 78],
            Preset::Coarse => [175, 150, 100, 0, 0, 0],
            Preset::Fiber => [130, 125, 92, 65, 10, 0],
            Preset::Custom => self.custom.filter(|v| valid(*v)).unwrap_or(ORIGINAL),
        }
    }

    pub fn dark(self, system_dark: bool) -> bool {
        match self.appearance {
            Appearance::Auto => system_dark,
            Appearance::Light => false,
            Appearance::Dark => true,
        }
    }
}

// The lab draws bent threads into a wrapping Float32 plane with bilinear coverage.
fn threads(density: u8) -> Vec<f32> {
    let mut seed = 937u32;
    let mut random = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        f64::from(seed) / 4294967296.
    };
    let mut field = vec![0f32; N];
    for _ in 0..usize::from(density) * 35 {
        let (x, y) = (random() * TILE as f64, random() * TILE as f64);
        let (v, u) = (random() * PI).sin_cos();
        let len = 12 + (38. * random()) as usize;
        let bend = 8. * random() - 4.;
        let ink = (random() - 0.53) * 280.;
        for i in 0..len {
            let f = (PI * i as f64 / len as f64).sin();
            let px = x + i as f64 * u - v * bend * f;
            let py = y + i as f64 * v + u * bend * f;
            let (dx, dy) = (px - px.floor(), py - py.floor());
            for (a, wx) in [1. - dx, dx].into_iter().enumerate() {
                for (b, wy) in [1. - dy, dy].into_iter().enumerate() {
                    let wrap = |p: f64, d: usize| {
                        (p.floor() as isize + d as isize).rem_euclid(TILE as isize) as usize
                    };
                    let slot = &mut field[wrap(py, b) * TILE + wrap(px, a)];
                    *slot = (f64::from(*slot) + ink * f * wx * wy) as f32;
                }
            }
        }
    }
    field
}

fn byte(v: f64) -> u8 {
    v.round_ties_even() as u8
}

/// Apply once, in place, to a fresh copy of the neutral tile. Invalid input is untouched.
pub fn apply(bgra: &mut [u8], tone: Tone, controls: Controls, dark: bool) -> bool {
    if bgra.len() != 4 * N || !valid(controls) {
        return false;
    }
    if controls[1..] == ORIGINAL[1..] {
        tone.apply(bgra);
        return true;
    }
    let [_, grain, base, fiber, adapt, soften] = controls;
    let (grain, base, adapt, soften) = (
        grain as f64 / 100.,
        base as f64 / 100.,
        adapt as f64 / 100.,
        soften as f64 / 100.,
    );
    let pixels = bgra.as_chunks_mut::<4>().0;
    let mut sums = [0u32; 3];
    let raw: Vec<_> = pixels
        .iter()
        .map(|p| {
            std::array::from_fn::<_, 3, _>(|c| {
                let value = if p[3] == 0 {
                    0
                } else {
                    byte(p[c] as f64 * 255. / p[3] as f64)
                };
                sums[c] += u32::from(value);
                value
            })
        })
        .collect();
    let mean = sums.map(|v| v as f64 / N as f64);
    let offset = match tone {
        Tone::Original => [0., 0., 0.],
        Tone::LightWarm => [-18., 3., 14.],
        Tone::WarmPaper => [-38., 6., 30.],
    };
    let floor: [f64; 3] = std::array::from_fn(|c| {
        let m = mean[c];
        m + offset[c] + adapt * if dark { 36. - m } else { (230. - m) * 0.55 }
    });
    let field = (fiber != 0).then(|| threads(fiber));
    for (i, p) in pixels.iter_mut().enumerate() {
        let x = i % TILE;
        let row = i - x;
        let ink = field.as_ref().map_or(0., |f| f64::from(f[i]));
        let alpha = byte(p[3] as f64 * base);
        p[3] = alpha;
        for c in 0..3 {
            let value = raw[i][c] as f64;
            let smooth = if soften == 0. {
                value
            } else {
                let sum = 4. * value
                    + raw[row + (x + TILE - 1) % TILE][c] as f64
                    + raw[row + (x + 1) % TILE][c] as f64
                    + raw[(i + TILE) % N][c] as f64
                    + raw[(i + N - TILE) % N][c] as f64;
                value + soften * ((sum / 8.).round_ties_even() - value)
            };
            let color = byte(floor[c] + (smooth - mean[c]) * grain + ink);
            p[c] = ((u16::from(color) * u16::from(alpha) + 127) / 255) as u8;
        }
    }
    true
}

/// One active tile per renderer. Callers retain the original path for unmodified papers.
#[derive(Default)]
pub struct TileCache {
    key: Option<(TextureKind, Tone, Controls, bool)>,
    pixels: Vec<u8>,
}

impl TileCache {
    pub fn tile(
        &mut self,
        paper: TextureKind,
        tone: Tone,
        finish: Finish,
        system_dark: bool,
        neutral: impl FnOnce() -> Vec<u8>,
    ) -> Option<&[u8]> {
        let mut controls = finish.controls();
        controls[0] = 100;
        let dark = controls[4] != 0 && finish.dark(system_dark);
        let key = (paper, tone, controls, dark);
        if self.key != Some(key) {
            let mut tile = neutral();
            if !apply(&mut tile, tone, controls, dark) {
                return None;
            }
            self.pixels = tile;
            self.key = Some(key);
        }
        Some(&self.pixels)
    }
}

/// # Safety
/// pixels must point to len exclusively writable bytes. knobs must point to six
/// readable bytes, disjoint from pixels. Both buffers remain owned by the caller.
#[no_mangle]
pub unsafe extern "C" fn matte_apply_finish(
    pixels: *mut u8,
    len: usize,
    tone: u8,
    knobs: *const Controls,
    dark: bool,
) -> bool {
    let Some(&tone) = Tone::ALL.get(usize::from(tone)) else {
        return false;
    };
    if pixels.is_null() || knobs.is_null() || len != 4 * N {
        return false;
    }
    unsafe {
        apply(
            std::slice::from_raw_parts_mut(pixels, len),
            tone,
            *knobs,
            dark,
        )
    }
}
