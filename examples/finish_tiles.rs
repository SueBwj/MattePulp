//! Export native fixtures and measure tile baking separately from scaling/compositing.
use std::{fs, hint::black_box, path::PathBuf, time::Instant};
use sue_paper::{
    finish::{apply, Finish, TileCache},
    texture::{generate_tile, TextureKind},
    tone::Tone,
};

fn main() -> std::io::Result<()> {
    let vectors: serde_json::Value = serde_json::from_str(include_str!("../tests/finish.json"))?;
    let dir = PathBuf::from("target/finish");
    fs::create_dir_all(&dir)?;
    let paper: TextureKind = serde_json::from_value(vectors["paper"].clone())?;
    let raw = generate_tile(paper, 30);
    for (i, row) in vectors["cases"].as_array().unwrap().iter().enumerate() {
        let finish = Finish::read(&row["entry"]);
        let tone: Tone = serde_json::from_value(row["tone"].clone()).unwrap_or_default();
        for dark in [false, true] {
            let mut out = raw.clone();
            let mut times = Vec::new();
            for _ in 0..11 {
                out.copy_from_slice(&raw);
                let start = Instant::now();
                assert!(apply(
                    black_box(&mut out),
                    tone,
                    finish.controls(),
                    finish.dark(dark)
                ));
                times.push(start.elapsed());
            }
            times.sort();
            println!("{:?} dark={dark} median {:?}", finish.preset, times[5]);
            fs::write(dir.join(format!("{i}-{dark}.bgra")), out)?;
        }
    }
    let mut cache = TileCache::default();
    let finish = Finish::read(&vectors["cases"][4]["entry"]);
    cache.tile(paper, Tone::Original, finish, false, || raw);
    let start = Instant::now();
    for _ in 0..100_000 {
        black_box(cache.tile(
            paper,
            Tone::Original,
            black_box(finish),
            false,
            || unreachable!(),
        ));
    }
    println!("100000 cache hits {:?}", start.elapsed());
    Ok(())
}
