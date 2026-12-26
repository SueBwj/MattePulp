//! Exercise the Windows rasterizer and animation clock even on non-Windows CI.
#[path = "../src/windows_app/paper.rs"]
mod paper;

use paper::{Button, Selection, DARK, LIGHT};
use std::time::{Duration, Instant};
use sue_paper::texture::{generate_tile, TextureKind::*, KINDS, TILE};

#[test]
fn swatches_match_two_passes_of_the_original_top_left_crop() {
    let expected = [
        ClassicMatte,
        WhisperWeave,
        Parchment,
        VellumMist,
        RicePaper,
        CottonRag,
        BambooLaid,
        Mulberry,
    ];
    assert_eq!(KINDS, expected);
    for (kind, swatch) in expected.into_iter().zip(paper::swatches()) {
        assert_eq!(swatch.len(), 108 * 48);
        let tile = generate_tile(kind, 30);
        for (index, rgb) in swatch.iter().enumerate() {
            let offset = 4 * (index / 108 * TILE + index % 108);
            let remainder = 1. - f64::from(tile[offset + 3]) / 255.;
            for (channel, base) in [244., 240., 232.].into_iter().enumerate() {
                let over = |under: f64| {
                    (f64::from(tile[offset + 2 - channel]) + remainder * under).round()
                };
                assert_eq!(rgb[channel], over(over(base)) as u8, "{kind:?} at {index}");
            }
        }
    }
}

#[test]
fn restore_reduce_motion_and_rapid_changes_use_one_clock() {
    let start = Instant::now();
    let at = |ms| start + Duration::from_millis(ms);
    let mut choice = Selection::restored(2);
    assert_eq!(choice.progress(start), 1.);
    choice.select(7, true, at(10));
    choice.select(7, true, at(90));
    assert_eq!(choice.progress(at(180)), 0.5);
    choice.select(2, true, at(180));
    assert_eq!(choice.index, 2);
    assert_eq!(choice.progress(at(180)), 0.);
    assert_eq!(choice.progress(at(350)), 0.5);
    assert_eq!(choice.progress(at(520)), 1.);
    choice.select(1, false, at(530));
    assert_eq!(choice.progress(at(530)), 1.);
}

#[test]
fn selected_border_lift_and_two_strokes_at_desktop_scales() {
    let contrast = paper::Palette {
        background: [0; 3],
        surface: [0; 3],
        ink: [255; 3],
        text: [255; 3],
        edge: [255; 3],
        high_contrast: true,
    };
    for palette in [LIGHT, DARK, contrast] {
        assert_ne!(palette.text, palette.background);
        let bgra = |[r, g, b]: [u8; 3]| [b, g, r, 255];
        for dpi in [96, 120, 144, 168, 192] {
            let w = paper::CARD_WIDTH as usize * dpi / 96;
            let h = paper::CARD_HEIGHT as usize * dpi / 96;
            let swatch = vec![[211, 202, 190]; 108 * 48];
            let render_state = |progress, selected, hovered, pressed| {
                let mut pixels = vec![[0; 4]; w * h];
                Button {
                    palette,
                    selected,
                    hovered,
                    pressed,
                    progress,
                }
                .draw(&mut pixels, w, dpi as f32 / 96., Some(&swatch));
                pixels
            };
            let render = |p, s| render_state(p, s, false, false);
            let at = |x: usize, y: usize| (y * h / 100) * w + x * w / 120;
            let rest = render(1., true);
            let lift = render(0.39, true);
            assert_eq!(rest[at(60, 0)], bgra(palette.ink));
            assert_eq!(rest[at(60, 1)], bgra(palette.ink));
            assert_eq!(rest[at(25, 20)], bgra(swatch[0]));
            assert_ne!(rest[at(94, 4)], lift[at(94, 4)]);
            assert_eq!(lift[at(94, 4)], bgra(swatch[0]));
            assert_ne!(lift[at(15, 4)], bgra(swatch[0]));
            let normal = render(1., false);
            assert_eq!(render(0.39, false), normal);
            let start = render(0.32, true);
            let down = render(0.52, true);
            assert_ne!(start[at(97, 21)], down[at(97, 21)]);
            assert_eq!(start[at(102, 19)], down[at(102, 19)]);
            assert_ne!(down[at(102, 19)], rest[at(102, 19)]);
            assert_eq!(render(0.78, true)[at(94, 4)], rest[at(94, 4)]);
            let hover = render_state(1., false, true, false);
            let press = render_state(1., false, true, true);
            assert_ne!(hover[at(60, 5)], normal[at(60, 5)]);
            if palette.high_contrast {
                assert_eq!(hover[at(60, 55)], bgra(palette.ink));
                assert_eq!(normal[at(60, 55)], bgra(palette.background));
            }
            assert_ne!(press[at(60, 7)], normal[at(60, 7)]);
            assert_eq!(hover[at(100, 20)], bgra(swatch[0]));
            assert_ne!(hover[at(100, 20)], rest[at(100, 20)]);
            assert_eq!(
                render_state(1., true, true, false)[at(100, 20)],
                rest[at(100, 20)]
            );
        }
    }
}

#[test]
fn paper_grid_has_two_rows_of_four_complete_hit_targets() {
    for i in 0..8 {
        let (x, y) = paper::card_origin(i);
        assert_eq!((x, y), (16 + (i % 4) * 128, 40 + (i / 4) * 108));
        assert!(x + paper::CARD_WIDTH <= paper::WIDTH - 16);
        assert!(y + paper::CARD_HEIGHT <= 248);
    }
}

#[test]
fn layout_fits_short_work_areas_and_follows_larger_system_text() {
    assert_eq!(paper::layout_dpi(96, 13, 1904, 1000, false), 96);
    assert_eq!(paper::layout_dpi(120, 15, 1200, 900, false), 120);
    assert_eq!(paper::layout_dpi(96, 20, 1904, 1000, false), 147);
    // 1280x720 at 200%, excluding the taskbar and window frame.
    let dpi = paper::layout_dpi(192, 26, 1248, 562, false);
    assert!(dpi < 192);
    assert!((paper::HEIGHT * dpi + 48) / 96 <= 562);
    assert!((paper::WIDTH * dpi + 48) / 96 <= 1248);
}

#[test]
fn early_enter_waits_and_reselection_cancels_pending_save() {
    let now = Instant::now();
    let mut choice = Selection::restored(0);
    choice.select(1, true, now);
    assert!(!choice.request_confirm(now));
    assert!(choice.confirming);
    choice.select(0, true, now);
    assert!(!choice.confirming);
    assert!(!choice.request_confirm(now));
    choice.stop_motion();
    assert!(choice.confirming);
    assert_eq!(choice.progress(now), 1.);
    assert!(choice.request_confirm(now));
    choice.select(3, true, now);
    assert!(choice.request_confirm(now + Duration::from_millis(340)));
}

#[test]
fn legacy_opacity_rounds_for_display_and_each_slider_step_round_trips() {
    assert_eq!([150, 200, 300].map(paper::percent), [50, 67, 100]);
    for step in 0..=100 {
        assert_eq!(paper::percent(step * 3), step);
    }
}

#[test]
fn unchanged_slider_events_keep_every_legacy_tenth() {
    for saved in 0..=300 {
        let mut value = saved;
        let position = paper::percent(saved);
        assert!(!paper::move_slider(&mut value, position));
        assert_eq!(value, saved);
        let next = if position < 100 { position + 1 } else { 99 };
        assert!(paper::move_slider(&mut value, next));
        assert_eq!(value, next * 3);
    }
}

#[path = "../src/windows_app/finish.rs"]
mod finish;

#[test]
fn draft_restores_only_this_paper_and_keeps_custom_on_restart() {
    use finish::{Draft, BACKGROUNDS, LIMITS, PRESETS};
    use serde_json::json;
    use sue_paper::finish::{Appearance, Preset, ORIGINAL};
    let mut papers = json!({"ClassicMatte":{"future":true}, "RicePaper":{"preset":"coarse"},
        "WhisperWeave":{"preset":"custom","custom":[0]}, "NewPaper":{"version":3}});
    let map = papers.as_object_mut().unwrap();
    let saved = Draft::read(map);
    assert_eq!(saved.0[1].controls(), ORIGINAL);
    let mut draft = saved;
    draft.choose(0, Preset::Fine);
    draft.choose(0, Preset::Custom);
    assert_eq!(draft.0[0].controls(), [85, 80, 80, 0, 18, 78]);
    for (k, (lo, hi)) in LIMITS.into_iter().enumerate() {
        draft.adjust(0, k, 0);
        assert_eq!(draft.0[0].controls()[k], lo);
        draft.adjust(0, k, 255);
        assert_eq!(draft.0[0].controls()[k], hi);
    }
    let custom = draft.0[0].controls();
    draft.store(map); // Confirm Custom before exercising the other presets.
    for mode in BACKGROUNDS {
        draft.0[0].appearance = mode;
        for preset in PRESETS {
            draft.choose(0, preset);
            draft.store(map);
            let restarted =
                Draft::read(&serde_json::from_slice(&serde_json::to_vec(map).unwrap()).unwrap());
            assert_eq!(draft, restarted);
            assert_eq!(restarted.0[0].custom, Some(custom));
            assert_eq!(map["ClassicMatte"]["future"], true);
        }
    }
    draft.restore(0);
    draft.store(map);
    assert_eq!(draft.0[0].appearance, Appearance::Auto);
    assert_eq!(draft.0[0].controls(), ORIGINAL);
    assert_eq!(map["RicePaper"], json!({"preset":"coarse"}));
    assert_eq!(map["WhisperWeave"], json!({"preset":"custom","custom":[0]}));
    assert_eq!(map["NewPaper"], json!({"version":3}));
    let mut reopened = Draft::read(map);
    reopened.choose(0, Preset::Custom);
    assert_eq!(reopened.0[0].controls(), custom);
}

#[test]
fn draft_preserves_unedited_number_tokens_and_unknown_fields() {
    use finish::Draft;
    use sue_paper::finish::Appearance;

    // Without arbitrary_precision on non-Windows CI this rounds to 115.0,
    // which still serializes differently from the slider's integer 115.
    let mut papers: serde_json::Value = serde_json::from_str(
        r#"{
        "ClassicMatte": {"preset":"custom","custom":[115.000000000000000001,90,88,24,30,8]},
        "RicePaper": {"preset":"future","extra":true}
    }"#,
    )
    .unwrap();
    let mut expected = papers.clone();
    let map = papers.as_object_mut().unwrap();
    let mut draft = Draft::read(map);
    draft.0[0].appearance = Appearance::Dark;
    draft.0[4].appearance = Appearance::Light;
    draft.store(map);
    expected["ClassicMatte"]["appearance"] = "dark".into();
    expected["RicePaper"]["appearance"] = "light".into();
    assert_eq!(serde_json::to_string(&map).unwrap(), expected.to_string());
    draft.adjust(0, 1, 95);
    draft.store(map);
    expected["ClassicMatte"]["custom"][1] = 95.into();
    assert_eq!(serde_json::to_string(&map).unwrap(), expected.to_string());
}

#[test]
fn only_confirmed_custom_controls_survive_reopening_each_paper() {
    use finish::Draft;
    use serde_json::json;
    use sue_paper::finish::{Appearance, Preset};

    let original = json!({
        "ClassicMatte": {"preset":"custom", "appearance":"dark",
            "custom":[115,90,88,24,30,8], "future":true},
        "RicePaper": {"preset":"custom", "custom":[130,125,92,65,10,0]}
    });
    for preset in [Preset::Fine, Preset::Original, Preset::Custom] {
        let mut papers = original.clone();
        let map = papers.as_object_mut().unwrap();
        let saved = Draft::read(map);
        let mut draft = saved;
        draft.adjust(0, 0, 155);
        draft.adjust(4, 1, 140);
        draft.choose(4, Preset::Fiber);
        if preset == Preset::Original {
            draft.restore(0);
        } else {
            draft.choose(0, preset);
        }
        assert_eq!(Draft::read(map), saved);
        draft.store(map);
        let mut reopened =
            Draft::read(&serde_json::from_slice(&serde_json::to_vec(map).unwrap()).unwrap());
        assert_eq!(reopened.0[0].preset, preset);
        if preset == Preset::Original {
            assert_eq!(reopened.0[0].appearance, Appearance::Auto);
        }
        assert_eq!(map["ClassicMatte"]["future"], true);
        reopened.choose(0, Preset::Custom);
        reopened.choose(4, Preset::Custom);
        let scale = if preset == Preset::Custom { 155 } else { 115 };
        assert_eq!(reopened.0[0].controls(), [scale, 90, 88, 24, 30, 8]);
        assert_eq!(reopened.0[4].controls(), [130, 125, 92, 65, 10, 0]);
    }
}

#[test]
fn windows_compositor_is_exact_at_native_scale_and_wraps_both_axes() {
    use sue_paper::{
        finish::{Appearance, Finish, Preset},
        tone::Tone,
    };
    let mut renderer = finish::Renderer::default();
    for (i, kind) in KINDS.into_iter().enumerate() {
        for tone in Tone::ALL {
            let mut expected = paper::neutral(i).to_vec();
            tone.apply(&mut expected);
            renderer
                .render(kind, tone, Finish::default(), true)
                .unwrap();
            assert_eq!(renderer.period, TILE);
            assert!(renderer.pixels == expected);
            assert_eq!(renderer.sample, paper::swatch(&expected, TILE));
        }
    }
    let mut f = Finish {
        preset: Preset::Adaptive,
        ..Finish::default()
    };
    renderer
        .render(RicePaper, Tone::WarmPaper, f, true)
        .unwrap();
    let dark = renderer.pixels.clone();
    renderer
        .render(RicePaper, Tone::WarmPaper, f, false)
        .unwrap();
    assert!(renderer.pixels != dark);
    f.appearance = Appearance::Dark;
    renderer
        .render(RicePaper, Tone::WarmPaper, f, false)
        .unwrap();
    assert!(renderer.pixels == dark);
    f.preset = Preset::Custom;
    for (scale, period) in [
        (50, 256),
        (85, 435),
        (130, 666),
        (175, 896),
        (200, 1024),
        (250, 1280),
    ] {
        f.custom = Some([scale, 100, 100, 0, 0, 0]);
        renderer
            .render(ClassicMatte, Tone::Original, f, false)
            .unwrap();
        assert_eq!(renderer.period, period);
        assert_eq!(renderer.pixels.len(), period * period * 4);
        if scale == 200 {
            let tile = paper::neutral(0).as_chunks::<4>().0;
            for c in 0..4 {
                let sum = |i: usize| u32::from(tile[i][c]);
                let expected = (sum(0) * 9
                    + sum(TILE - 1) * 3
                    + sum(TILE * (TILE - 1)) * 3
                    + sum(TILE * TILE - 1)
                    + 8)
                    / 16;
                assert_eq!(renderer.pixels[c], expected as u8);
            }
        }
    }
}

#[test]
fn expanded_layout_fits_short_and_portrait_work_areas() {
    for (dpi, w, h) in [
        (96, 1200, 800),
        (144, 1340, 700),
        (192, 1248, 562),
        (288, 970, 1710),
    ] {
        let scale = paper::layout_dpi(dpi, 13 * dpi / 96, w, h, true);
        assert!(((paper::WIDTH + paper::EXTRA) * scale + 48) / 96 <= w);
        assert!((paper::HEIGHT * scale + 48) / 96 <= h);
        assert!(scale >= 96);
    }
}
