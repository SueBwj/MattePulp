"""Exercise the packaged GTK application on Xvfb with an X11 compositor."""
from pathlib import Path
import os
import runpy
import tempfile
import time
import unittest

launcher = Path(__file__).resolve().parents[1] / "target/linux/matte-pulp"
# PyGObject derives the registered GType from the module name.
module = runpy.run_path(str(launcher), run_name="mattepulp")
Gtk = module["Gtk"]
Paper = module["Paper"]


def settle(predicate):
    deadline = time.monotonic() + 4
    while not predicate():
        if time.monotonic() > deadline:
            raise AssertionError("GTK did not settle")
        Gtk.main_iteration_do(False)
        time.sleep(0.01)


class LinuxDesktop(unittest.TestCase):
    def test_overlay(self):
        with tempfile.TemporaryDirectory() as scratch:
            os.environ["XDG_CONFIG_HOME"] = scratch
            app = Paper()
            self.assertTrue(app.register(None))
            app.activate()
            self.addCleanup(app.panel.destroy)
            settle(lambda: app.layers and all(layer.get_mapped() for layer in app.layers))
            layer = app.layers[0]
            self.assertFalse(layer.get_accept_focus())
            self.assertTrue(layer.get_window().get_pass_through())
            self.assertEqual(len(app.layers), app.panel.get_display().get_n_monitors())
            # Render the actual drawing callback into an isolated surface. The
            # layer must repeat at 512 physical pixels and respond to the slider.
            cairo = module["cairo"]
            surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 1024, 16)

            def pixels():
                app.draw(layer, cairo.Context(surface))
                surface.flush()
                return bytes(surface.get_data())

            initial = pixels()
            self.assertEqual(initial[:2048], initial[2048:4096])
            app.slider.set_value(0)
            self.assertEqual(sum(pixels()[3::4]), 0)
            self.assertEqual(module["load"](app.path)["intensity"], 0)
            app.slider.set_value(50)
            self.assertEqual(module["load"](app.path)["intensity"], 15)
            self.assertLess(sum(pixels()[3::4]), sum(initial[3::4]))
            app.slider.set_value(100)
            self.assertGreater(sum(pixels()[3::4]), sum(initial[3::4]))
            app.enabled.set_active(False)
            self.assertFalse(layer.get_visible())
            for texture in module["PAPERS"]:
                app.selectors["texture"].set_active_id(texture)
                for tone in module["TONES"]:
                    app.selectors["tone"].set_active_id(tone)
                    self.assertEqual(app.surface.get_width(), 512)
                    self.assertFalse(layer.get_visible())
            app.slider.set_value(17)
            app.enabled.set_active(True)
            self.assertTrue(layer.get_visible())
            saved = module["load"](app.path)
            self.assertEqual(saved, dict(enabled=True, texture="Mulberry", tone="WarmPaper", intensity=5.1))
            app.path = app.path / "not-a-directory"
            app.slider.set_value(100)
            self.assertEqual(app.slider.get_value(), 17)
            self.assertTrue(app.notice.get_visible())
            app.rebuild(app.panel.get_screen())
            self.assertFalse(layer.get_visible())
            self.assertTrue(app.layers[0].get_visible())


if __name__ == "__main__":
    unittest.main()
