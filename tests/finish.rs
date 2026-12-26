use serde_json::{json, Value};
use sue_paper::{
    finish::{apply, matte_apply_finish, Finish, Preset, TileCache, ORIGINAL},
    texture::{generate_tile, TextureKind, KINDS},
    tone::Tone,
};

fn vectors() -> Value {
    serde_json::from_str(include_str!("finish.json")).unwrap()
}

#[test]
fn old_path_is_exact_for_all_papers_and_tones() {
    for paper in KINDS {
        let raw = generate_tile(paper, 30);
        for tone in Tone::ALL {
            let mut expected = raw.clone();
            tone.apply(&mut expected);
            let mut tile = raw.clone();
            assert!(apply(&mut tile, tone, ORIGINAL, true));
            assert_eq!(tile, expected);
        }
    }
}

#[test]
fn native_bridge_matches_shared_vectors() {
    let fixture = vectors();
    let raw = generate_tile(
        serde_json::from_value(fixture["paper"].clone()).unwrap(),
        30,
    );
    for row in fixture["cases"].as_array().unwrap() {
        let finish = Finish::read(&row["entry"]);
        let tone: Tone = serde_json::from_value(row["tone"].clone()).unwrap_or_default();
        let knobs = finish.controls();
        assert_eq!(json!(knobs), row["controls"]);
        for dark in [false, true] {
            let mut tile = raw.clone();
            assert!(unsafe {
                matte_apply_finish(
                    tile.as_mut_ptr(),
                    tile.len(),
                    tone as u8,
                    &knobs,
                    finish.dark(dark),
                )
            });
            let mut sample = String::new();
            for point in fixture["points"].as_array().unwrap() {
                let [x, y]: [usize; 2] = serde_json::from_value(point.clone()).unwrap();
                let i = 4 * (y * 512 + x);
                for byte in &tile[i..i + 4] {
                    use std::fmt::Write;
                    write!(sample, "{byte:02x}").unwrap();
                }
            }
            assert_eq!(sample, row["bgra"][dark as usize]);
        }
    }
    let mut tile = raw.clone();
    assert!(!apply(&mut tile, Tone::WarmPaper, [0; 6], true));
    assert_eq!(tile, raw);
}

#[test]
fn damaged_entries_are_local_and_drafts_preserve_custom_and_legacy_values() {
    let fixture = vectors();
    for bad in fixture["fallbacks"].as_array().unwrap() {
        assert_eq!(Finish::read(bad).preset, Preset::Original);
    }
    assert_eq!(
        Finish::read(&json!({"preset":"custom","custom":[100.0,100,100,0,0,0]})).preset,
        Preset::Custom
    );
    let custom = &fixture["cases"][5]["entry"];
    for intensity in [15., 20., 30., 17.3] {
        let mut settings = json!({"intensity":intensity,"enabled":false,"tone":"WarmPaper","schedule":{"enabled":true},
            "exclusions":["reader"],"paperFinishes":{"ClassicMatte":{"future":1},"RicePaper":custom}});
        let old = settings.clone();
        let map = settings["paperFinishes"].as_object_mut().unwrap();
        for finish in [
            Finish::read(custom),
            Finish {
                preset: Preset::Fine,
                ..Finish::default()
            },
            Finish::default(),
        ] {
            assert!(finish.store(map, TextureKind::ClassicMatte));
            assert_eq!(map["ClassicMatte"]["custom"], custom["custom"]);
            assert_eq!(map["ClassicMatte"]["future"], 1);
        }
        assert_eq!(Finish::read(&map["ClassicMatte"]).preset, Preset::Original);
        settings["paperFinishes"]["ClassicMatte"] = old["paperFinishes"]["ClassicMatte"].clone();
        assert_eq!(settings, old);
    }
}

#[test]
fn scale_and_unneeded_dark_changes_reuse_cached_tile() {
    let mut cache = TileCache::default();
    let paper = TextureKind::RicePaper;
    let mut finish = Finish {
        preset: Preset::Coarse,
        ..Finish::default()
    };
    assert!(cache
        .tile(paper, Tone::Original, finish, false, Vec::new)
        .is_none());
    cache
        .tile(paper, Tone::Original, finish, false, || {
            generate_tile(paper, 30)
        })
        .unwrap();
    finish.preset = Preset::Custom;
    finish.custom = Some([50, 150, 100, 0, 0, 0]);
    cache
        .tile(paper, Tone::Original, finish, true, || unreachable!())
        .unwrap();
    assert!(cache
        .tile(paper, Tone::WarmPaper, finish, true, Vec::new)
        .is_none());
}
