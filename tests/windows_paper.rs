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
        assert_eq!(swatch.len(), 44 * 44);
        let tile = generate_tile(kind, 30);
        for (index, rgb) in swatch.iter().enumerate() {
            let offset = 4 * (index / 44 * TILE + index % 44);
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
    for palette in [LIGHT, DARK] {
        assert_ne!(palette.text, palette.background);
        let bgra = |[r, g, b]: [u8; 3]| [b, g, r, 255];
        for (w, h) in [(180, 58), (225, 73), (360, 116)] {
            let swatch = vec![[211, 202, 190]; 44 * 44];
            let render = |progress, selected| {
                let mut pixels = vec![[0; 4]; w * h];
                Button {
                    palette,
                    selected,
                    pressed: false,
                    progress,
                }
                .draw(&mut pixels, w, Some(&swatch));
                pixels
            };
            let at = |x: usize, y: usize| (y * h / 58) * w + x * w / 180;
            let rest = render(1., true);
            let lift = render(0.39, true);
            assert_eq!(rest[at(80, 0)], bgra(palette.ink));
            assert_eq!(rest[at(25, 20)], bgra(swatch[0]));
            assert_ne!(rest[at(40, 4)], lift[at(40, 4)]);
            assert_eq!(lift[at(40, 4)], bgra(swatch[0]));
            assert_ne!(lift[at(15, 4)], bgra(swatch[0]));
            assert_eq!(render(0.39, false), render(1., false));
            let start = render(0.32, true);
            let down = render(0.52, true);
            assert_ne!(start[at(162, 31)], down[at(162, 31)]);
            assert_eq!(start[at(168, 27)], down[at(168, 27)]);
            assert_ne!(down[at(168, 27)], rest[at(168, 27)]);
            assert_eq!(render(0.78, true)[at(40, 4)], rest[at(40, 4)]);
        }
    }
}

#[test]
fn layout_fits_short_work_areas_and_follows_larger_system_text() {
    assert_eq!(paper::layout_dpi(96, 13, 1904, 1000), 96);
    assert_eq!(paper::layout_dpi(120, 15, 1200, 900), 120);
    assert_eq!(paper::layout_dpi(96, 20, 1904, 1000), 147);
    // 1280x720 at 200%, excluding the taskbar and window frame.
    let dpi = paper::layout_dpi(192, 26, 1248, 562);
    assert!(dpi < 192);
    assert!((paper::HEIGHT * dpi + 48) / 96 <= 562);
    assert!((400 * dpi + 48) / 96 <= 1248);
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
