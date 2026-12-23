import io
import json
import os
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tempfile
import unittest
import zipfile


ROOT = Path(__file__).resolve().parents[2]
PACKAGER = ROOT / "extension" / "package_upload.py"


def committed(path):
    return subprocess.check_output(["git", "show", f"HEAD:{path}"], cwd=ROOT)


def decode_png(data, directory):
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("icon is not a PNG")
    image = directory / "icon.png"
    image.write_bytes(data)
    if sys.platform == "darwin":
        converted = directory / "decoded.bmp"
        subprocess.run(["sips", "-s", "format", "bmp", str(image), "--out", str(converted)],
                       check=True, capture_output=True)
        if not converted.is_file() or converted.stat().st_size <= 54:
            raise ValueError("system decoder did not produce bitmap pixels")
        result = subprocess.check_output(["sips", "-g", "pixelWidth", "-g", "pixelHeight", str(image)], text=True)
        return tuple(int(re.search(rf"{key}:\s*(\d+)", result).group(1)) for key in ("pixelWidth", "pixelHeight"))
    if sys.platform == "win32":
        script = ("Add-Type -AssemblyName System.Drawing; "
                  "$b = [System.Drawing.Bitmap]::new($env:MATTEPULP_TEST_PNG); try { "
                  "for ($y=0; $y -lt $b.Height; $y++) { for ($x=0; $x -lt $b.Width; $x++) { "
                  "[void]$b.GetPixel($x,$y) } }; Write-Output ($b.Width.ToString() + ',' + $b.Height) "
                  "} finally { $b.Dispose() }")
        output = subprocess.check_output(["powershell.exe", "-NoProfile", "-Command", script], text=True,
                                         env={**os.environ, "MATTEPULP_TEST_PNG": str(image)})
        return tuple(map(int, output.strip().split(",")))
    if sys.platform.startswith("linux"):
        from PIL import Image
        with Image.open(image) as decoded:
            decoded.load()
            return decoded.size
    raise RuntimeError("unsupported platform for PNG decoding")


class HTMLResources(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in ("script", "img") and "src" in attrs:
            self.paths.append(attrs["src"])
        if tag == "link" and "href" in attrs:
            self.paths.append(attrs["href"])


def runtime_dependencies(archive, entries):
    visited = set()
    pending = list(entries)
    while pending:
        name = pending.pop()
        if name in visited:
            continue
        visited.add(name)
        data = archive.read(name)
        suffix = PurePosixPath(name).suffix
        if suffix == ".html":
            parser = HTMLResources()
            parser.feed(data.decode("utf-8"))
            references = parser.paths
        elif suffix == ".js":
            trivia = r"\s*(?:(?:/\*[\s\S]*?\*/|//[^\n]*\n)\s*)*"
            module = r"[\"']([./][^\"']+)[\"']"
            script = data.decode("utf-8")
            references = re.findall(r"(?<![\w$.])from" + trivia + module, script)
            references += re.findall(r"(?<![\w$.])import" + trivia + r"(?:\(" + trivia + r")?" + module, script)
        elif suffix == ".css":
            references = re.findall(r"url\(\s*['\"]?([^)'\"]+)", data.decode("utf-8"))
        else:
            references = []
        for reference in references:
            reference = reference.strip()
            if ":" in reference or reference.startswith(("//", "#")):
                continue
            parts = [] if reference.startswith("/") else list(PurePosixPath(name).parent.parts)
            resource = reference.split("?", 1)[0].split("#", 1)[0].lstrip("/")
            for part in PurePosixPath(resource).parts:
                if part == "..":
                    if not parts:
                        raise ValueError("resource escapes package")
                    parts.pop()
                elif part != ".":
                    parts.append(part)
            pending.append("/".join(parts))


class ChromePackageTest(unittest.TestCase):
    def test_local_package(self):
        with tempfile.TemporaryDirectory() as temporary:
            version = json.loads((ROOT / "extension/manifest.json").read_bytes())["version"]
            output = Path(temporary) / f"matte-pulp-chrome-v{version}.zip"
            subprocess.run([sys.executable, str(PACKAGER), "WORKTREE"], cwd=temporary, check=True)
            self.verify_archive(output, lambda name: (ROOT / name).read_bytes())

    def test_committed_package_is_reproducible_and_preserves_contract(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            outputs = [directory / name for name in ("first.zip", "second.zip")]
            for output in outputs:
                subprocess.run([sys.executable, str(PACKAGER), "HEAD", str(output)], cwd=ROOT, check=True)
            self.assertEqual(outputs[0].read_bytes(), outputs[1].read_bytes())
            self.verify_archive(outputs[0])

    def verify_archive(self, path, source=committed):
        with tempfile.TemporaryDirectory() as temporary, zipfile.ZipFile(path) as archive:
            directory = Path(temporary)
            self.assertIsNone(archive.testzip())
            names = archive.namelist()
            self.assertEqual(len(names), len(set(names)))
            manifest = json.loads(archive.read("manifest.json"))
            self.assertEqual(manifest, json.loads(source("extension/manifest.json")))
            if manifest.get("default_locale"):
                self.assertEqual(manifest["default_locale"], "en")
                for locale in ("en", "zh_CN", "zh_TW", "ja", "ko", "es", "fr", "de"):
                    name = f"_locales/{locale}/messages.json"
                    self.assertEqual(archive.read(name), source(f"extension/{name}"))
            self.assertEqual(archive.read("LICENSE"), source("LICENSE"))
            for forbidden in ("host_permissions", "optional_permissions", "optional_host_permissions", "content_scripts", "options_page", "options_ui"):
                self.assertFalse(manifest.get(forbidden), forbidden)
            runtime_dependencies(archive, [manifest["background"]["service_worker"], manifest["action"]["default_popup"]])
            self.assertIn("128", manifest["icons"])
            for size, name in manifest["icons"].items():
                icon = archive.read(name)
                self.assertEqual(decode_png(icon, directory), (int(size), int(size)))
                self.assertEqual(icon, source(f"extension/{name}"))

    def test_non_import_from_call_is_not_a_dependency(self):
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as package:
            package.writestr("popup.js", "Array.from('./label');")
        with zipfile.ZipFile(data) as package:
            runtime_dependencies(package, ["popup.js"])

    def test_root_relative_resources_are_required(self):
        cases = (
            ("views/popup.html", '<link rel="stylesheet" href="/popup.css">', "popup.css", "body {}"),
            ("styles/popup.css", 'body { background: url(/paper.png ); }', "paper.png", "image"),
            ("scripts/popup.js", 'import { texture } from /* comment */ "/textures.js";', "textures.js", "export const texture = '';"),
            ("scripts/dynamic.js", 'import(/* comment */ "./texture.js");', "scripts/texture.js", "export const texture = '';"),
        )
        for entry, content, dependency, payload in cases:
            with self.subTest(entry=entry):
                for missing in (False, True):
                    data = io.BytesIO()
                    with zipfile.ZipFile(data, "w") as package:
                        package.writestr(entry, content)
                        if not missing:
                            package.writestr(dependency, payload)
                    with zipfile.ZipFile(data) as package:
                        if missing:
                            with self.assertRaisesRegex(KeyError, re.escape(dependency)):
                                runtime_dependencies(package, [entry])
                        else:
                            runtime_dependencies(package, [entry])


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--verify":
        ChromePackageTest().verify_archive(Path(sys.argv[2]))
        print("Chrome ZIP package contract verified")
    else:
        unittest.main()
