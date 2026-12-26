import argparse
import hashlib
import io
import json
from pathlib import Path
import struct
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parent.parent
ICON = "icon-128.png"
RUNTIME_FILES = (
    "background.js",
    ICON,
    "manifest.json",
    "overlay.js",
    "popup.css",
    "popup.html",
    "popup.js",
    "texture.js",
    "texture-Parchment.js",
    "texture-VellumMist.js",
    "texture-WhisperWeave.js",
    "textures.js",
)
FIBER_FILES = (
    "texture-RicePaper.js",
    "texture-CottonRag.js",
    "texture-BambooLaid.js",
    "texture-Mulberry.js",
)


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def main():
    parser = argparse.ArgumentParser(description="Build a Chrome Web Store ZIP from a Git commit.")
    parser.add_argument("revision", help="Git revision or WORKTREE for an uncommitted local preview")
    parser.add_argument("output", nargs="?", type=Path, help="Path to the output ZIP (default: matte-pulp-chrome-v<VERSION>.zip)")
    args = parser.parse_args()
    try:
        commit = args.revision
        if commit != "WORKTREE":
            commit = git("rev-parse", "--verify", "--end-of-options", f"{commit}^{{commit}}").decode().strip()

        def read(path):
            return (ROOT / path).read_bytes() if commit == "WORKTREE" else git("show", f"{commit}:{path}")

        files = {"LICENSE": read("LICENSE")}
        manifest_bytes = read("extension/manifest.json")
        manifest = json.loads(manifest_bytes)
        if manifest.get("icons", {}).get("128") != ICON:
            parser.error(f"manifest.json must declare {ICON} as the 128×128 icon")
        for name in RUNTIME_FILES:
            files[name] = manifest_bytes if name == "manifest.json" else read(f"extension/{name}")
        if b"./finish-editor.js" in files["popup.js"]:
            for name in ("finish.js", "finish-editor.js", "finish-editor.css"):
                files[name] = read(f"extension/{name}")
        if manifest.get("default_locale"):
            for locale in ("en", "zh_CN", "zh_TW", "ja", "ko", "es", "fr", "de"):
                name = f"_locales/{locale}/messages.json"
                files[name] = read(f"extension/{name}")
        # Keep earlier builds reproducible, including the original four-paper popup.
        if b"./catalog.js" in files["textures.js"]:
            files["catalog.js"] = read("extension/catalog.js")
        if any(name.encode() in files["textures.js"] for name in FIBER_FILES):
            for name in FIBER_FILES:
                files[name] = read(f"extension/{name}")
        if (manifest.get("options_page") or manifest.get("options_ui") or manifest.get("content_scripts")
                or manifest.get("host_permissions") or manifest.get("optional_permissions")
                or manifest.get("optional_host_permissions")
                or manifest.get("permissions") != ["activeTab", "scripting", "storage"]
                or manifest.get("background", {}).get("service_worker") != "background.js"
                or manifest.get("action", {}).get("default_popup") != "popup.html"):
            parser.error("revision is incompatible with the popup package whitelist")
    except subprocess.CalledProcessError:
        parser.error("could not read the requested commit or all required files")

    icon = files[ICON]
    if not icon.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR") or icon[16:24] != struct.pack(">II", 128, 128):
        parser.error(f"{ICON} must be a 128×128 PNG")

    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as package:
        for name, data in files.items():
            # Fixed metadata and stored entries make the bytes independent of the OS and deflate version.
            entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            package.writestr(entry, data, compress_type=zipfile.ZIP_STORED)
    payload = archive.getvalue()
    output = args.output or Path(f"matte-pulp-chrome-v{manifest['version']}.zip")
    output.write_bytes(payload)
    print(f"ZIP: {output}")
    print(f"MattePulp Chrome {manifest['version']}  source {commit}")
    print(f"SHA-256 {hashlib.sha256(payload).hexdigest()}  ({len(payload)} bytes)")


if __name__ == "__main__":
    main()
