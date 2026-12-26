# Cross-platform verification

Run from the repository root with Rust stable, Node.js 22+, Python 3.9+ and Git. On Linux install Pillow for the ZIP icon check. The [Checks workflow](../.github/workflows/checks.yml) runs the shared suite and OS-specific journeys independently on Windows, Apple Silicon macOS and Ubuntu.

```sh
cargo fmt -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked --all-targets
python3 tests/package/test_linux_archive.py
node --test tests/paper.test.mjs
npm --prefix extension test
node studio/build.mjs
```

The Linux archive contains a Python/GTK launcher, the native Rust finish library and little-endian BGRA assets. Build on the target Linux architecture. On macOS the archive test produces a Darwin-only test fixture with a dylib. It seeds a reused output directory with unrelated files, checks they stay out of the archive, and checks the native export and verifies the launcher, license, icon and all 24 tiles. On Windows replace the Linux archive test with `cargo run --release --locked --bin export_textures -- target/linux/Textures --base-tones`. On non-Windows systems Cargo omits the Win32 backend and process tests. A Windows target check on a Mac does not launch Windows.

| Surface | Additional verification |
| --- | --- |
| Windows | Run `./build-release.ps1`. Highlight a paper, tone and intensity in turn. Verify each preview is independent, Esc restores the saved paper and clicking 17% survives a restart. Check clicks pass through on a second monitor. |
| macOS | Build into a fresh directory with `./build-macos.sh target/mac`. Run `./test-macos.sh target/mac` from an unlocked desktop. CI uses `--fixtures-only`. See [AppKit test coverage](../macos/README.md). |
| Linux | With Ubuntu packages `python3-gi python3-gi-cairo gir1.2-gtk-3.0 librsvg2-common shared-mime-info adwaita-icon-theme xvfb xauth xcompmgr dbus-x11 at-spi2-core`, run `xvfb-run -a dbus-run-session -- sh -c 'xcompmgr -a & exec env G_DEBUG=fatal-warnings /usr/bin/python3 tests/linux.py'`. Xvfb covers X11. Separately verify a layer-shell Wayland session, real click-through, mixed DPI and monitor hot-plug. |
| Studio | Pass `target/MattePulp.html` to the Chrome journey below. It tests paper selection, all 101 slider positions, tone shifts, dark and split modes, reload, mobile layout, legacy file import, invalid-file rollback, reset and the downloaded JSON including unknown fields. Review paper appearance at normal reading distance separately. |
| Chrome | Use the command below with a recent Chrome executable. It opens an isolated profile, starts a loopback fixture server, renders the unpacked ZIP, and saves synthetic screenshots. The final HTML argument enables studio checks. |

```sh
mkdir -p target/lab/extension
python3 extension/package_upload.py WORKTREE target/lab/upload.zip
cd target/lab
python3 -m zipfile -e upload.zip extension
MATTEPULP_HEADLESS=1 node ../../tests/windows-chrome/extension.mjs "$CHROME" evidence ../MattePulp.html
```

## GitHub Pages showcase

Build with Node.js 22+ and run the browser journey with the path to Chrome:

```sh
node pages/build.mjs
CHROME="/path/to/chrome" node --test tests/pages.test.mjs
python3 -m http.server 8000 --bind 127.0.0.1 --directory target/pages
```

Open `http://127.0.0.1:8000/MattePulp/`. Drag the divider and change intensity with the mouse, touch and arrow keys. Switch languages and check the dark sample and download links at desktop and phone widths. The automated journey compares rendered pixels with the extension assets, checks the release guidance and exercises unavailable textures and disabled JavaScript.

The GitHub Pages workflow checks pull requests without publishing. Before a release, review the latest public assets and their tags against `pages/build.mjs`, the version descriptions and the compatibility rules in `pages/preview.js`. Run `node pages/build.mjs --verify-releases` to compare the listed attachments and prerelease flags with GitHub. For publication, select GitHub Actions as the Pages source and manually run the workflow from `main`. Only `target/pages/MattePulp/` is published, not the offline studio or settings. Check the returned URL, preview and links after deployment.

## Generate the four fiber maps and extension assets

The generator uses seeded noise, wrapped fibers and directional relief. The four original recipes remain in Rust. Run the following from the root when changing the fiber recipes. The pixel test decodes all eight extension PNGs and compares every channel against the exported native reference at 30%. All platforms scale the 30% base tile at draw time. The UI shows 0% to 100% strength. The `intensity` setting stores actual opacity from 0 to 30 in percent, with one decimal place when needed.

```sh
node tools/paper.mjs
./build-linux.sh
for id in RicePaper CottonRag BambooLaid Mulberry; do
  python3 extension/export_texture.py "target/linux/Textures/$id-Original.bgra" "extension/texture-$id.js"
done
node --test tests/paper.test.mjs
node studio/build.mjs
```
