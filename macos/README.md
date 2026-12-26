# Native Mac build

The Mac app is a Swift/AppKit menu bar process. `build-macos.sh` runs the existing Rust texture engine to generate one premultiplied BGRA tile at 30% opacity for each of the eight papers. The Rust engine in `src/texture.rs` incorporates the fiber maps from `tools/paper.mjs`. The translucent paper artwork supplies the app icon, and the native menu bar uses a readable S in the system text color. On first launch, preview a language and confirm to save it. The Language menu can switch between system preferences and `zh-Hans`, `zh-Hant`, `en`, `ja`, `ko`, `es`, `fr` and `de`. With no saved language, the first supported system preference wins, falling back to English. Clicking Paper Settings opens a scrollable nonactivating panel with paper, tone, finish and intensity controls (`IntensityPanel`). Intensity spans 0% to 100% in 1% steps (initial 67%, corresponding to the original 20% opacity). The build produces `matte-pulp.app` and `matte-pulp-macos-arm64.zip`. The same build copies `LICENSE` into `Contents/Resources`. That MIT text covers repository source and documentation. It does not license the icon, screenshots, or other media.

## Build and run

The Tone menu saves an independent `tone` setting. The shared Rust engine applies tone once to a neutral paper tile. The renderer caches the current neutral tile and up to six processed tiles. AppKit draws it with a multiplier from 0 to 1. JSON `intensity` remains actual opacity in percent (0 to 30), so existing values survive without rounding. Files from older installs open in Original tone.

Paper Settings previews the selected finish on visible overlays. Choose Original, Adaptive, Fine grain, Coarse grain or Natural long fibers. Advanced opens the six controls and the background choice. Automatic adaptation follows the app appearance. It never samples screen content. Dragging a control creates a Custom draft. Save finish stores the selection for this paper in local `paperFinishes`. Cancel, Esc, closing the panel or switching paper discards the pending finish. Paper, tone and common intensity retain their independent immediate saves. Restore original previews Original with automatic appearance for the current paper and keeps its last saved custom controls available. Confirm with Save finish.

See the [main README](../README.md#macos-apple-silicon) for build and launch instructions. Local execution evidence below is for macOS 26.4.1 only; Intel and universal binaries are not produced.

Local builds use an ad-hoc signature. Launch `matte-pulp.app` directly from the build directory. The ZIP is for local testing only. The guide has no download link. Set `CARGO_TARGET_DIR` and `CLANG_MODULE_CACHE_PATH` to reuse build caches.

## Distribution

Install a [Developer ID Application identity](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) with its private key in the build user's keychain. If multiple identities exist, set `MATTEPULP_SIGNING_IDENTITY` to the desired hash from `security find-identity -v -p codesigning`. Configure the notary profile once with `xcrun notarytool store-credentials matte-pulp` in a private terminal, or set `MATTEPULP_NOTARY_PROFILE` to an existing profile name.

Run `./build-macos.sh target/distribution --distribute` from the repository root with a fresh output directory. This signs the hardened app and disk image, sends the DMG to Apple for notarization, staples and validates the ticket, then checks Gatekeeper acceptance. The build does not publish anything. Keep the resulting `download/index.html` and DMG together.

Before publishing, serve that directory locally and use the download button in a browser. Keep quarantine intact. On a clean Mac user account with default security settings, mount the downloaded image, drag the app to Applications and launch it from Finder. Preview another language, confirm, then relaunch and check the menu language.

The source build reads each setting and exclusion independently. Missing fields use defaults. If saving would discard values, the menu warns you and the first edit saves an exact copy as `settings-original-<UUID>.json` next to `settings.json`. Startup alone never rewrites the file.

If the file is unreadable or the JSON is damaged, the app uses read-only defaults. Choose Open Settings Folder, fix permissions or repair or move `settings.json`, then relaunch. A failed atomic save keeps the active settings. Retry after restoring write access. If another editor changed the file, relaunch to load its changes. A file lock prevents two instances sharing the same settings directory. Snooze is intentionally session-only.

The menu and schedule window show the same visibility reason. Manual off takes priority, followed by snooze, foreground exclusion, inactive scheduled hours, then zero opacity. Daily and sunset rules share the existing union logic. If neither rule is usable, the manual switch applies. The menu updates during slider previews and when snooze expires.

For a short launch/exit check without writing normal user settings:

```sh
scratch=$(mktemp -d)
/tmp/mattepulp-build/matte-pulp.app/Contents/MacOS/matte-pulp --smoke-test "$scratch"
rm -rf "$scratch"
```

Normal operation needs neither Accessibility nor Screen Recording permission. It uses the frontmost application's identity, never window titles or input contents. There are no accounts, network services or telemetry.

## Display behavior

Each `NSScreen` gets a borderless nonactivating panel covering its full frame in AppKit points, including screens with negative origins. Panels ignore mouse events, cannot become key/main, do not appear in window cycling, and remain below the menu bar. Texture drawing converts points to backing pixels, keeping each source pixel at one physical pixel at the original scale. The scale control changes only the repeated tile period. AppKit screen-parameter notifications rebuild panels; backing changes redraw the texture. Old panels close after replacements are prepared.

The panels request all Spaces and fullscreen auxiliary behavior, with `canJoinAllApplications` on macOS 13+. Workspace activation, Space changes and wake notifications refresh visibility. These are window-manager requests, not a promise to cover protected video, system security surfaces, every game or every fullscreen implementation. See Apple's [window collection behaviors](https://developer.apple.com/documentation/appkit/nswindow/collectionbehavior-swift.struct) and [backing coordinate guidance](https://developer.apple.com/documentation/appkit/nsscreen/backingscalefactor).

## Validation and limits

`test-macos.sh BUILD_OUTPUT_DIRECTORY` compiles production Swift sources into a behavioral test executable, runs Rust texture tests and lint, then starts and exits the actual packaged app. It keeps settings in a temporary directory. The full journey needs an unlocked, logged-in macOS desktop with a display, and temporarily switches focus between test windows. Run it without interacting with the desktop until it finishes. The journey fails if it detects a locked or unavailable desktop; a later timeout identifies the failed foreground transition or overlay update.

Both modes check the shared finish vectors, per-paper storage, preview rollback and small-screen scrolling. The finish panel snapshots in `test-results/finish-*.png` use synthetic settings and AppKit view rendering. The full journey posts local sleep and wake notifications without putting the computer to sleep. Both modes check every bundled ICNS representation and the system-read app icon against the product source.

The slider journey uses the native track and knob size to calculate pointer coordinates, and rejects drags that send no horizontal movement. `--fixtures-only` runs the offscreen checks, including the native tone menu actions and light and dark texture composites under `BUILD_OUTPUT_DIRECTORY/test-results`, without presenting the app or inspecting the desktop. It does not verify foreground switching.

Earlier validation of the original 15% to 30% scale on an Apple Silicon Mac running macOS 26.4.1, Swift 6.3.3 and Rust 1.100.0:

- Native arm64 app build, menu bar creation, launch and termination passed.
- All 64 texture/intensity combinations (4 textures x 16 levels) loaded; intensity increases opacity monotonically. Offscreen 1x and 2x rendering produced identical physical pixels and repeated seamlessly.
- Real display frame was 1470 × 956 points at 2x backing scale. Overlay frame matched it; the synthetic fixture retained keyboard focus.
- Native menu actions changed enabled state, texture and intensity and persisted them. Clicking Paper Settings opens a compact nonactivating panel with texture, tone and intensity controls (`IntensityPanel`); process-local key events (no global input injection) and native accessibility actions drove arrow-key steps and accessibility increment/decrement across endpoints (15% and 30%) and interior values (17%). On macOS 26 (where `NSSlider` uses `NSControlGestureRecognizer`), process-local `NSEvent` mouse-down/drag/release dispatch drove continuous drag preview and release persistence; on macOS 15 runners where `NSCell.trackMouse` ends immediately at mouse-down when no physical mouse button is held (`pressedMouseButtons == 0`), the test verifies mouse-down hit-testing and drives preview/release/cancel assertions programmatically through `NSSliderCell` (`startTracking`/`continueTracking`/`stopTracking`) with an explicit `LIMIT` line. Each drag tick previewed from preloaded tiles without touching storage, release and each keyboard/accessibility adjustment saved immediately, cancellation and storage failures reverted overlays and UI to the persisted value, hidden states (disabled, snoozed, excluded) stayed hidden during adjustment, and persisted interior values survived restart. Defaults, normalization (including the full 15...30 range and legacy values), corrupt settings, atomic replacement, duplicate-instance refusal and restart were exercised.
- Snooze hid immediately; timer expiry and explicit resume restored overlays. Exclusion of the actual frontmost synthetic test process hid overlays on startup; clearing the exclusion and restarting restored them.
- A second task-owned synthetic process exercised exclude/include menu actions and real foreground switches. Activation notifications hid the overlay when the excluded fixture came forward and restored it when switching back. Tests wait for asynchronous notification handling, and production uses the notification's activated-app identity.
- Posting the AppKit display-change notification rebuilt the current one-display topology and closed old overlays. This is not physical hot-plug evidence.
- A synthetic native fullscreen window entered a separate Space; overlay visibility and active-Space membership stayed true and the fixture retained focus. Returning from fullscreen and cleanup passed. If a runner cannot enter fullscreen, the test prints a `LIMIT` instead of claiming that observation.

Still requiring hardware/manual checks: external monitor connect/disconnect, multiple displays with mixed scaling or negative origins, independent desktop switching and Stage Manager, fullscreen in unrelated applications, and physical pointer/keyboard interaction through the overlay. Input transparency is configured and checked through the native panel properties and focus observations; the test does not inject global input. No desktop screenshot, private window-title enumeration, system permission change or Windows runtime test was performed locally. Windows all-target checking passed using `cargo check --locked --all-targets --target x86_64-pc-windows-gnu`; native Windows build/tests are included in the Checks workflow for validation on a Windows runner.
