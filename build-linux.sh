#!/bin/sh
set -eu
cd "$(dirname "$0")"
# Package only fresh outputs. The local run directory can contain earlier builds
# and user files, so never archive it or delete it to clean a build.
mkdir -p target
stage=$(mktemp -d target/.linux-build.XXXXXX)
trap 'rm -rf "$stage"' EXIT
out="$stage/linux"
cargo run --locked --release --bin export_textures -- "$out/Textures" --base-tones
cp linux/mattepulp.py "$out/matte-pulp"
chmod +x "$out/matte-pulp"
cp LICENSE assets/app-icon.png "$out/"
# Ship the same native renderer as the other desktops, built for this host.
# macOS runs the archive regression too. Never label its fixture as Linux.
case "$(uname -s)" in
    Linux) lib=libsue_paper.so; archive=matte-pulp-linux-$(uname -m).tar.gz ;;
    Darwin) lib=libsue_paper.dylib; archive=matte-pulp-darwin-test-$(uname -m).tar.gz ;;
    *) echo "Build on Linux." >&2; exit 1 ;;
esac
cargo rustc --release --locked --lib --crate-type cdylib
cp "${CARGO_TARGET_DIR:-target}/release/$lib" "$out/"
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$stage/$archive" -C "$stage" linux
cp -R "$out" target/
mv "$stage/$archive" target/
echo "Built target/$archive"
