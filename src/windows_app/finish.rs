//! Settings drafts and composition shared by the picker and tray previews.
use super::paper;
use serde_json::{Map, Value};
use sue_paper::{
    finish::{Appearance, Finish, Preset, TileCache},
    texture::{TextureKind, KINDS, TILE},
    tone::Tone,
};

pub const PRESETS: [Preset; 6] = [
    Preset::Original,
    Preset::Adaptive,
    Preset::Fine,
    Preset::Coarse,
    Preset::Fiber,
    Preset::Custom,
];
pub const BACKGROUNDS: [Appearance; 3] = [Appearance::Auto, Appearance::Light, Appearance::Dark];
pub const LIMITS: [(u8, u8); 6] = [(50, 250), (0, 200), (0, 100), (0, 100), (0, 100), (0, 100)];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Draft(pub [Finish; KINDS.len()]);

impl Draft {
    pub fn read(papers: &Map<String, Value>) -> Self {
        Self(KINDS.map(|kind| {
            let Value::String(id) = serde_json::json!(kind) else {
                return Finish::default();
            };
            papers.get(&id).map(Finish::read).unwrap_or_default()
        }))
    }

    pub fn store(self, papers: &mut Map<String, Value>) {
        for (kind, finish) in KINDS.into_iter().zip(self.0) {
            let Value::String(id) = serde_json::json!(kind) else {
                continue;
            };
            let previous = papers.get(&id).map(Finish::read).unwrap_or_default();
            // A slider trial may remain in the draft after switching presets.
            let edited = finish
                .custom
                .filter(|_| finish.preset == Preset::Custom && finish.custom != previous.custom);
            if finish.preset == previous.preset
                && finish.appearance == previous.appearance
                && edited.is_none()
            {
                continue;
            }

            let entry = papers.entry(id).or_insert(Value::Null);
            if !entry.is_object() {
                *entry = Value::Object(Map::new());
            }
            if finish.preset != previous.preset {
                entry["preset"] = serde_json::json!(finish.preset);
            }
            if finish.appearance != previous.appearance {
                entry["appearance"] = serde_json::json!(finish.appearance);
            }
            if let Some(controls) = edited {
                // The UI reads rounded numbers. Keep the original JSON tokens
                // for every slider whose displayed value did not change.
                if let Some(saved) = previous.custom {
                    for (i, value) in controls.into_iter().enumerate() {
                        if value != saved[i] {
                            entry["custom"][i] = value.into();
                        }
                    }
                } else {
                    entry["custom"] = controls.into();
                }
            }
        }
    }

    pub fn choose(&mut self, i: usize, preset: Preset) {
        let finish = &mut self.0[i];
        if preset == Preset::Custom && finish.custom.is_none() {
            finish.custom = Some(finish.controls());
        }
        finish.preset = preset;
    }

    pub fn adjust(&mut self, i: usize, knob: usize, value: u8) {
        let finish = &mut self.0[i];
        let mut controls = finish.controls();
        let (min, max) = LIMITS[knob];
        controls[knob] = value.clamp(min, max);
        finish.custom = Some(controls);
        finish.preset = Preset::Custom;
    }

    pub fn restore(&mut self, i: usize) {
        self.choose(i, Preset::Original);
        self.0[i].appearance = Appearance::Auto;
    }
}

#[derive(Default)]
pub struct Renderer {
    cache: TileCache,
    pub pixels: Vec<u8>,
    pub period: usize,
    pub sample: paper::Swatch,
}

impl Renderer {
    // The caller only requests another composition when the effective pixels change.
    pub fn render(
        &mut self,
        kind: TextureKind,
        tone: Tone,
        finish: Finish,
        dark: bool,
    ) -> Option<()> {
        let i = KINDS.iter().position(|k| *k == kind)?;
        let tile = self
            .cache
            .tile(kind, tone, finish, dark, || paper::neutral(i).to_vec())?;
        self.period = (TILE * usize::from(finish.controls()[0]) + 50) / 100;
        if self.period == TILE {
            self.pixels.clear();
            self.pixels.extend_from_slice(tile);
        } else {
            scale(tile, self.period, &mut self.pixels);
        }
        self.sample = paper::swatch(&self.pixels, self.period);
        Some(())
    }
}

// Bilinear interpolation in premultiplied BGRA, wrapping both neighbours at
// the seam. Scale one period once, never the desktop or the text beneath it.
fn scale(tile: &[u8], period: usize, out: &mut Vec<u8>) {
    let axis: Vec<_> = (0..period)
        .map(|x| {
            let pos = (x as f64 + 0.5) * TILE as f64 / period as f64 - 0.5;
            let left = (pos.floor() as isize).rem_euclid(TILE as isize) as usize;
            (
                left,
                (left + 1) % TILE,
                ((pos - pos.floor()) * 256.).round() as u32,
            )
        })
        .collect();
    let src = tile.as_chunks::<4>().0;
    out.resize(period * period * 4, 0);
    for (row, &(y, next_y, fy)) in out.chunks_exact_mut(period * 4).zip(&axis) {
        for (pixel, &(x, next_x, fx)) in row.as_chunks_mut::<4>().0.iter_mut().zip(&axis) {
            for (c, channel) in pixel.iter_mut().enumerate() {
                let horizontal = |j: usize| {
                    u32::from(src[j * TILE + x][c]) * (256 - fx)
                        + u32::from(src[j * TILE + next_x][c]) * fx
                };
                *channel =
                    ((horizontal(y) * (256 - fy) + horizontal(next_y) * fy + 32768) >> 16) as u8;
            }
        }
    }
}
