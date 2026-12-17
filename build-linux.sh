#!/bin/sh
set -eu
cd "$(dirname "$0")"
out=target/linux
mkdir -p "$out"
cargo run --locked --release --bin export_textures -- "$out/Textures" --base-tones
cp linux/mattepulp.py "$out/mattepulp"
chmod +x "$out/mattepulp"
cp LICENSE assets/app-icon.png "$out/"
tar -czf target/MattePulp-Linux.tar.gz -C target linux
echo "Run $out/mattepulp on a Linux desktop with GTK 3 and PyGObject."
