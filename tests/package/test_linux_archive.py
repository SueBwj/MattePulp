"""Verify the Linux distribution after building into a reused output directory."""
import ctypes
import json
import platform
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
TARGET = ROOT / "target"


class LinuxArchive(unittest.TestCase):
    def test_clean_distribution_from_reused_output(self):
        output = TARGET / "linux"
        (output / "Textures").mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=output, suffix=".json") as settings, \
             tempfile.NamedTemporaryFile(dir=output / "Textures", suffix=".bgra") as old_tile:
            subprocess.run(["./build-linux.sh"], cwd=ROOT, check=True)
            self.assertTrue(Path(settings.name).exists())
            self.assertTrue(Path(old_tile.name).exists())

        darwin = platform.system() == "Darwin"
        system = "darwin-test" if darwin else "linux"
        lib = "libsue_paper.dylib" if darwin else "libsue_paper.so"
        ctypes.CDLL(str(output / lib)).matte_apply_finish
        with tarfile.open(TARGET / f"matte-pulp-{system}-{platform.machine()}.tar.gz", "r:gz") as archive:
            catalog = json.load(archive.extractfile("linux/Textures/catalog.json"))
            self.assertEqual(len({paper["id"] for paper in catalog}), 8)
            tiles = {f"linux/Textures/{paper['id']}-{tone}.bgra"
                     for paper in catalog for tone in ("Original", "LightWarm", "WarmPaper")}
            sources = {f"linux/{lib}": f"target/linux/{lib}",
                       "linux/matte-pulp": "linux/mattepulp.py", "linux/LICENSE": "LICENSE",
                       "linux/app-icon.png": "assets/app-icon.png"}
            if not darwin and not hasattr(ctypes.CDLL(None), "renameat2"):
                ctypes.CDLL(str(output / "libmatte_rename.so")).renameat2
                sources["linux/libmatte_rename.so"] = "target/linux/libmatte_rename.so"
            files = [item for item in archive if not item.isdir()]
            self.assertCountEqual([item.name for item in files],
                                  [*sources, "linux/Textures/catalog.json", *tiles])
            self.assertTrue(all(item.isfile() for item in files))
            self.assertTrue(archive.getmember("linux/matte-pulp").mode & 0o100)
            for name, path in sources.items():
                self.assertEqual(archive.extractfile(name).read(), (ROOT / path).read_bytes())
            for name in tiles:
                self.assertEqual(archive.getmember(name).size, 512 * 512 * 4, name)
                self.assertEqual(archive.extractfile(name).read(), (TARGET / name).read_bytes(), name)


if __name__ == "__main__":
    unittest.main()
