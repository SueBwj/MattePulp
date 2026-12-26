#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")" && pwd)"
output="${1:-$root/target/macos}"
if [[ $# -gt 2 || ( $# -eq 2 && "$2" != --distribute ) || "${1:-}" == --distribute ]]; then
    echo "Usage: $0 [OUTPUT_DIRECTORY [--distribute]]" >&2
    exit 2
fi
if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
    echo "Build on an Apple Silicon Mac with Xcode command line tools and Rust stable." >&2
    exit 1
fi
command -v cargo >/dev/null || { echo "Rust stable (cargo) is required." >&2; exit 1; }
if [[ "${2:-}" == --distribute ]]; then
    # Use a single valid Developer ID Application identity, never an ad-hoc fallback.
    identities="$(security find-identity -v -p codesigning |
        awk -v wanted="${MATTEPULP_SIGNING_IDENTITY:-}" '/"Developer ID Application: / && (!length(wanted) || $2 == wanted) {print $2}')"
    if [[ -z "$identities" || "$identities" == *$'\n'* ]]; then
        echo "Expected one valid Developer ID Application identity. Install it with its private key or select its hash with MATTEPULP_SIGNING_IDENTITY." >&2
        exit 1
    fi
    profile="${MATTEPULP_NOTARY_PROFILE:-matte-pulp}"
fi
mkdir -p "$output"
output="$(cd "$output" && pwd)"
bundle="matte-pulp.app"
archive="matte-pulp-macos-arm64.zip"
if [[ -e "$output/download" || -e "$output/$bundle" || -e "$output/$archive" ]]; then
    echo "Output already contains a download directory, app or archive; choose a fresh output directory." >&2
    exit 1
fi
stage="$(mktemp -d "$output/.matte-pulp-build.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
app="$stage/$bundle"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$output/rust-target}"
export CLANG_MODULE_CACHE_PATH="${CLANG_MODULE_CACHE_PATH:-$output/module-cache}"

cargo run --locked --release --manifest-path "$root/Cargo.toml" --bin export_textures -- \
    "$app/Contents/Resources/Textures"
cargo build --locked --release --manifest-path "$root/Cargo.toml" --lib
xcrun clang -target arm64-apple-macosx12.0 -fobjc-arc -Wall -Wextra -Werror \
    -c "$root/macos/LoginItemLegacy.m" -o "$stage/login-item.o"
xcrun swiftc -swift-version 6 -warnings-as-errors -O -target arm64-apple-macosx12.0 \
    -module-cache-path "$CLANG_MODULE_CACHE_PATH" -framework AppKit -framework CoreServices \
    -import-objc-header "$root/macos/NativeBridge.h" "$CARGO_TARGET_DIR/release/libsue_paper.a" \
    "$stage/login-item.o" "$root/macos/LoginItem.swift" \
    "$root/macos/Schedule.swift" "$root/macos/ScheduleWindow.swift" \
    "$root/macos/PaperFinish.swift" "$root/macos/Settings.swift" "$root/macos/Locale.swift" "$root/macos/Overlay.swift" \
    "$root/macos/FinishEditor.swift" "$root/macos/IntensitySlider.swift" "$root/macos/LanguagePicker.swift" \
    "$root/macos/AppController.swift" "$root/macos/main.swift" \
    -o "$app/Contents/MacOS/matte-pulp"
cp "$root/macos/Info.plist" "$app/Contents/Info.plist"
cp "$root/LICENSE" "$app/Contents/Resources/LICENSE"
iconset="$stage/SuePaper.iconset"
mkdir -p "$iconset"
for size in 16 32 128 256 512; do
    sips -z "$size" "$size" "$root/assets/app-icon.png" --out "$iconset/icon_${size}x${size}.png" >/dev/null
    double=$((size * 2))
    sips -z "$double" "$double" "$root/assets/app-icon.png" --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$app/Contents/Resources/SuePaper.icns"
plutil -lint "$app/Contents/Info.plist"
mkdir "$stage/download"
if [[ "${2:-}" == --distribute ]]; then
    codesign --force --sign "$identities" --timestamp --options runtime "$app"
else
    codesign --force --sign - "$app"
fi
codesign --verify --strict "$app"
if [[ "${2:-}" == --distribute ]]; then
    version="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
    identifier="$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")"
    image="matte-pulp-v${version}-macos-arm64.dmg"
    dmg="$stage/download/$image"
    mkdir "$stage/disk"
    ln -s /Applications "$stage/disk/Applications"
    ditto "$app" "$stage/disk/$bundle"
    hdiutil create -quiet -format UDZO -volname MattePulp -srcfolder "$stage/disk" "$dmg"
    codesign --sign "$identities" --timestamp --identifier "$identifier.dmg" "$dmg"
    codesign --verify --strict "$dmg"

    # Submit only the outer container. Keep the download private until all checks pass.
    xcrun notarytool submit "$dmg" --keychain-profile "$profile" --wait --output-format json |
        tee "$stage/notary.json"
    if [[ "$(plutil -extract status raw "$stage/notary.json")" != Accepted ]]; then
        echo "Apple did not accept the disk image. Check the submission ID above with notarytool log." >&2
        exit 1
    fi
    xcrun stapler staple "$dmg"
    xcrun stapler validate "$dmg"
    spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"
    spctl --assess --type execute --verbose=2 "$app"
    sed -e "s|download aria-disabled=\"true\"|download href=\"$image\"|" \
        -e 's|>DMG · Unavailable</a>|>Download .dmg</a>|' \
        -e 's|id="install">The new installer is not available yet.|id="install">Open the disk image and drag MattePulp to Applications.|' \
        "$root/download/index.html" > "$stage/download/index.html"
    grep -Fq "href=\"$image\"" "$stage/download/index.html"
else
    cp "$root/download/index.html" "$stage/download/index.html"
    ditto -c -k --keepParent "$app" "$stage/$archive"
    mv "$stage/$archive" "$output/$archive"
    echo "Local archive only: $output/$archive"
fi
mv "$app" "$output/$bundle"
mv "$stage/download" "$output/download"
echo "Built: $output/$bundle"
echo "Guide: $output/download/index.html"
