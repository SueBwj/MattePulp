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
archive=matte-pulp-linux.tar.gz
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$stage/$archive" -C "$stage" linux
cp -R "$out" target/
mv "$stage/$archive" target/
echo "Run target/linux/matte-pulp on a Linux desktop with GTK 3 and PyGObject."
