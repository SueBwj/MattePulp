"""Exercise the packaged GTK application on composited X11 or layer-shell Wayland."""
from pathlib import Path
import json
import os
import runpy
import subprocess
import sys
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
    def check_pointer_target(self, app):
        # A GDK pass-through flag alone doesn't guarantee that the mapped
        # overlay has an empty X11 input region. Ask the server what is hit.
        screen = app.panel.get_screen()
        if module["backend"](screen) != "x11":
            return
        pointer = app.panel.get_display().get_default_seat().get_pointer()
        panel = app.panel.get_window()
        _, x, y = panel.get_origin()
        pointer.warp(screen, x + 100, y + 100)
        app.panel.get_display().sync()
        target, _, _ = pointer.get_window_at_position()
        self.assertIsNotNone(target)
        self.assertEqual(target.get_toplevel(), panel)

    def check_picker(self, app):
        from gi.repository import Atk

        self.assertEqual(list(app.papers), [
            "ClassicMatte", "WhisperWeave", "Parchment", "VellumMist",
            "RicePaper", "CottonRag", "BambooLaid", "Mulberry",
        ])
        scroll = app.panel.get_child().get_children()[0]
        self.assertLessEqual(app.panel.get_allocated_width(),
                             app.panel.get_display().get_monitor_at_window(app.panel.get_window()).get_workarea().width)
        # GtkGrid relayout follows the first window allocation on narrow displays.
        first, second = list(app.papers.values())[:2]
        settle(lambda: (first.get_allocation().y == second.get_allocation().y) == (app.columns == 2))
        self.assertGreaterEqual(scroll.get_hadjustment().get_upper(), app.grid.get_allocated_width())
        for index, (texture, button) in enumerate(app.papers.items()):
            self.assertEqual(app.grid.get_child_at(index % app.columns, index // app.columns), button)
            self.assertTrue(button.get_can_focus())
            accessible = button.get_accessible()
            self.assertEqual(accessible.get_role(), Atk.Role.RADIO_BUTTON)
            self.assertEqual(accessible.get_name(), module["label"](module["PAPERS"][texture]))
            self.assertEqual(accessible.ref_state_set().contains_state(Atk.StateType.CHECKED),
                             texture == app.settings["texture"])
            self.assertIsNone(button.tick)
            self.assertEqual(button.progress, 1)
            layout = button.create_pango_layout(button.title)
            available = button.get_allocated_width() - 84
            layout.set_width(available * module["Pango"].SCALE)
            width, height = layout.get_pixel_size()
            self.assertLessEqual(width, available)
            self.assertLessEqual(height, button.get_allocated_height() - 14)

            # Independent source-over reference for the top-left crop of a premultiplied tile.
            source = (module["TILES"] / f"{texture}-Original.bgra").read_bytes()
            expected = bytearray()
            for y in range(44):
                for x in range(44):
                    offset = 4 * (512 * y + x)
                    pixel = source[offset:offset + 4]
                    for component, background in zip(pixel, (232, 240, 244, 255)):
                        for _ in range(2):
                            background = component + (background * (255 - pixel[3]) + 127) // 255
                        expected.append(background)
            button.sample.flush()
            self.assertEqual(bytes(button.sample.get_data()), bytes(expected), texture)

    def check_frames(self, button):
        cairo = module["cairo"]
        width, height = button.get_allocated_width(), button.get_allocated_height()

        def frame(progress, scale):
            surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, int(width * scale), int(height * scale))
            context = cairo.Context(surface)
            context.scale(scale, scale)
            button.progress = progress
            button.do_draw(context)
            surface.flush()
            stride = surface.get_stride()
            data = bytes(surface.get_data())

            def strip(left, right):
                return b"".join(data[row + int(left * scale) * 4:row + int(right * scale) * 4]
                                for row in range(0, len(data), stride))

            return strip(4, 55), strip(width - 22, width - 6)

        for scale in (1, 1.25, 2):
            resting, blank = frame(0, scale)
            raised, before = frame(0.30, scale)
            _, first_stroke = frame(0.52, scale)
            settled, check = frame(1, scale)
            self.assertNotEqual(resting, raised)
            self.assertEqual(resting, settled)
            self.assertEqual(blank, before)
            self.assertNotEqual(blank, first_stroke)
            self.assertNotEqual(first_stroke, check)

    def check_selection(self, app):
        prefs = app.panel.get_settings()
        self.addCleanup(prefs.set_property, "gtk-enable-animations", prefs.props.gtk_enable_animations)
        prefs.props.gtk_enable_animations = True
        first, second = list(app.papers.values())[:2]
        self.check_frames(first)
        app.panel.get_window().focus(module["Gdk"].CURRENT_TIME)
        first.grab_focus()
        settle(first.has_focus)
        direction = Gtk.DirectionType.RIGHT if app.columns == 2 else Gtk.DirectionType.DOWN
        self.assertTrue(first.child_focus(direction))
        self.assertEqual(app.panel.get_focus(), second)
        self.assertTrue(second.get_active())
        self.assertEqual(app.settings["texture"], second.texture)
        self.assertIsNotNone(second.tick)
        first.clicked()
        second.clicked()
        self.assertIsNone(first.tick)
        self.assertEqual(first.progress, 1)
        self.assertIsNotNone(second.tick)
        settle(lambda: second.tick is None)
        self.assertEqual(second.progress, 1)
        second.clicked()
        self.assertIsNone(second.tick)
        first.clicked()
        prefs.props.gtk_enable_animations = False
        settle(lambda: first.tick is None)
        second.clicked()
        self.assertTrue(second.get_active())
        self.assertIsNone(second.tick)
        self.assertEqual(second.progress, 1)
        first.clicked()
        prefs.props.gtk_enable_animations = True

    def test_settings_recovery(self):
        # Each launch needs its own application bus name.
        for document in (b'{"broken":', b'[]', b'\xff', b'{"enabled":false,"intensity":20,'
                         b'"texture":[],"tone":"WarmPaper","extra":{"v":42}}'):
            with self.subTest(document=document), tempfile.TemporaryDirectory() as scratch:
                path = Path(scratch) / "MattePulp/settings.json"
                path.parent.mkdir()
                path.write_bytes(document)
                case = "check_damaged"
                if b"extra" in document:
                    if os.geteuid() == 0:
                        continue  # root bypasses the permission checks
                    path.chmod(0)
                    case = "check_permissions"
                subprocess.run(["dbus-run-session", "--", sys.executable, __file__, "LinuxDesktop." + case],
                               env=dict(os.environ, XDG_CONFIG_HOME=scratch), check=True)

    def open_panel(self):
        app = Paper()
        self.assertTrue(app.register(None))
        app.activate()
        self.addCleanup(app.panel.destroy)
        settle(app.panel.get_mapped)
        self.assertTrue(app.notice.get_visible())
        return app

    def check_damaged(self):
        path = Path(os.environ["XDG_CONFIG_HOME"]) / "MattePulp/settings.json"
        original = path.read_bytes()
        app = self.open_panel()
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(app.slider.get_value(), 67)
        app.tone.set_active_id("WarmPaper")
        self.assertEqual([p.read_bytes() for p in path.parent.glob("*.bak")], [original])
        self.assertFalse(app.notice.get_visible())
        app.papers["Parchment"].clicked()
        saved = json.loads(path.read_bytes())
        self.assertEqual(saved["tone"], "WarmPaper")
        self.assertEqual(saved["intensity"], 20)
        self.assertEqual(saved["texture"], "Parchment")
        self.assertEqual(len(list(path.parent.iterdir())), 2)

    def check_permissions(self):
        app = self.open_panel()
        self.assertFalse(app.enabled.get_sensitive())
        self.assertTrue(app.retry.get_visible())
        app.retry.clicked()
        self.assertTrue(app.notice.get_visible())
        app.path.chmod(0o444)
        original = app.path.read_bytes()
        app.retry.clicked()
        self.assertFalse(app.notice.get_visible())
        self.assertFalse(app.enabled.get_active())
        self.assertEqual(app.tone.get_active_id(), "WarmPaper")
        self.assertTrue(app.papers["ClassicMatte"].get_active())
        app.enabled.set_active(True)
        self.assertFalse(app.enabled.get_active())
        self.assertTrue(app.retry.get_visible())
        self.assertEqual(app.path.read_bytes(), original)
        app.path.chmod(0o600)
        app.retry.clicked()
        self.assertTrue(app.enabled.get_active())
        self.assertFalse(app.retry.get_visible())
        self.assertFalse(app.notice.get_visible())
        saved = json.loads(app.path.read_bytes())
        self.assertEqual(saved["extra"], {"v": 42})
        self.assertEqual(saved["intensity"], 20)
        self.assertTrue(saved["enabled"])
        app.path.parent.chmod(0o500)
        try:
            app.slider.set_value(50)
            self.assertEqual(app.slider.get_value(), 67)
            self.assertEqual(app.settings, saved)
            self.assertEqual(json.loads(app.path.read_bytes()), saved)
        finally:
            app.path.parent.chmod(0o700)
        app.retry.clicked()
        self.assertEqual(app.slider.get_value(), 50)
        self.assertEqual(json.loads(app.path.read_bytes())["intensity"], 15)

    def check_pause(self, app):
        original = app.path.read_bytes()
        short, long = app.durations.get_children()
        short.clicked()
        self.assertIn(app.remaining(), (299, 300))
        self.assertEqual(app.pause_controls.get_visible_child(), app.resume)
        self.assertTrue(app.enabled.get_active())
        self.assertEqual(app.path.read_bytes(), original)
        self.assertFalse(any(layer.get_visible() for layer in app.layers))
        app.activate()
        app.rebuild(app.panel.get_screen())
        app.slider.set_value(50)
        self.assertFalse(any(layer.get_visible() for layer in app.layers))
        app.resume.clicked()
        self.assertTrue(all(layer.get_visible() for layer in app.layers))
        self.assertIsNone(app.timer)
        long.clicked()
        self.assertIn(app.remaining(), (899, 900))
        app.enabled.set_active(False)
        app.resume.clicked()
        self.assertFalse(any(layer.get_visible() for layer in app.layers))
        self.assertFalse(app.durations.is_sensitive())
        app.enabled.set_active(True)
        app.pause(None, 0.05)
        app.enabled.set_active(False)
        settle(lambda: app.timer is None)
        self.assertFalse(any(layer.get_visible() for layer in app.layers))
        self.assertFalse(json.loads(app.path.read_bytes())["enabled"])
        app.enabled.set_active(True)
        app.pause(None, 0.05)
        settle(lambda: all(layer.get_mapped() for layer in app.layers))
        self.assertIsNone(app.timer)
        self.assertEqual(app.pause_controls.get_visible_child(), app.durations)

    def check_unsupported(self):
        # Run separately under Xvfb without xcompmgr.
        with tempfile.TemporaryDirectory() as scratch:
            os.environ["XDG_CONFIG_HOME"] = scratch
            app = Paper()
            self.assertTrue(app.register(None))
            app.activate()
            self.addCleanup(app.panel.destroy)
            settle(app.panel.get_mapped)
            self.assertTrue(app.unsupported.get_visible())
            self.assertIn("X11", app.unsupported.get_text())
            self.assertFalse(app.enabled.is_sensitive())
            self.assertFalse(app.pause_controls.is_sensitive())
            self.assertFalse(app.finish.is_sensitive())
            self.assertFalse(app.advanced.is_sensitive())
            self.assertFalse(app.layers)
            self.assertFalse(app.path.exists())

    def test_finish_pixels(self):
        vectors = json.loads(Path(__file__).with_name("finish.json").read_text())
        paper = vectors["paper"]
        for case in vectors["cases"]:
            values = dict(texture=paper, tone=case.get("tone", "Original"),
                          paperFinishes={paper: case["entry"]})
            finish = module["Finish"].read(values)
            self.assertEqual(list(finish.controls), case["controls"])
            for dark, expected in enumerate(case["bgra"]):
                surface = module["tile"](values, finish, bool(dark))
                pixels = bytes(surface.get_data())
                offsets = [4 * (512 * y + x) for x, y in vectors["points"]]
                self.assertEqual(b"".join(pixels[i:i+4] for i in offsets).hex(), expected)
        for entry in vectors["fallbacks"] + [{"preset": [], "appearance": {}}]:
            values = dict(texture=paper, paperFinishes={paper: entry})
            self.assertEqual(module["Finish"].read(values), module["Finish"]())
        for texture in module["PAPERS"]:
            for tone in module["TONES"]:
                values = dict(texture=texture, tone=tone)
                original = module["tile"](values)
                self.assertEqual(bytes(original.get_data()),
                                 (module["TILES"] / f"{texture}-{tone}.bgra").read_bytes())
                scaled = module["Finish"]("custom", "dark", (250, 100, 100, 0, 0, 0))
                self.assertIs(module["tile"](values, scaled, True), original)

    def test_finish_edits(self):
        with tempfile.TemporaryDirectory() as scratch:
            env = dict(os.environ, XDG_CONFIG_HOME=scratch)
            for case in ("check_edits", "check_saved_finish"):
                subprocess.run(["dbus-run-session", "--", sys.executable, __file__,
                                "LinuxDesktop." + case], env=env, check=True)

    def check_edits(self):
        app = Paper()
        path = app.path
        path.parent.mkdir(parents=True, exist_ok=True)
        initial = dict(enabled=True, texture="ClassicMatte", intensity=20, tone="WarmPaper",
                       schedule={"future": True}, exclusions=["keep"],
                       paperFinishes={"Unknown": {}, "ClassicMatte": {"extra": 1}})
        path.write_text(json.dumps(initial))
        app.read_settings()
        self.assertTrue(app.register(None))
        app.activate()
        self.addCleanup(app.panel.destroy)
        settle(lambda: app.layers and app.panel.get_mapped())
        self.assertFalse(app.advanced.get_expanded())
        self.assertEqual(app.finish.get_active_id(), "original")
        original = app.surface
        app.advanced.set_expanded(True)
        scroll = app.panel.get_child().get_children()[0]
        adjustment = scroll.get_vadjustment()
        settle(lambda: app.knobs[-1].get_mapped() and
               adjustment.get_value() + adjustment.get_page_size() >= adjustment.get_upper())
        app.finish.set_active_id("fine")
        app.appearance.set_active_id("dark")
        settle(lambda: app.preview_id is None)
        self.assertNotEqual(bytes(app.surface.get_data()), bytes(original.get_data()))
        self.assertEqual(app.scale_percent, 85)
        self.assertEqual(json.loads(path.read_bytes()), initial)
        app.cancel.clicked()
        self.assertEqual(bytes(app.surface.get_data()), bytes(original.get_data()))
        app.finish.set_active_id("fiber")
        event = module["Gdk"].Event.new(module["Gdk"].EventType.KEY_PRESS)
        event.keyval = module["Gdk"].KEY_Escape
        self.assertTrue(app.panel.emit("key-press-event", event))
        self.assertIsNone(app.preview_id)
        self.assertEqual(app.finish.get_active_id(), "original")
        app.finish.set_active_id("adaptive")
        app.appearance.set_active_id("light")
        settle(lambda: app.preview_id is None)
        light = app.surface
        app.appearance.set_active_id("dark")
        settle(lambda: app.preview_id is None)
        self.assertIsNot(app.surface, light)
        custom = [150, 137, 89, 46, 53, 88]
        for knob, value in zip(app.knobs, custom):
            knob.set_value(value)
        self.assertEqual(app.finish.get_active_id(), "custom")
        settle(lambda: app.preview_id is None)
        self.assertEqual(app.scale_percent, 150)
        surface = module["cairo"].ImageSurface(module["cairo"].FORMAT_ARGB32, 1536, 8)
        layer = app.layers[0]
        surface.set_device_scale(layer.get_scale_factor(), layer.get_scale_factor())
        app.draw(layer, module["cairo"].Context(surface))
        row = bytes(surface.get_data())[:1536 * 4]
        self.assertEqual(row[:768 * 4], row[768 * 4:])
        self.assertNotEqual(row[:512 * 4], row[512 * 4:1024 * 4])
        self.assertEqual(json.loads(path.read_text()), initial)
        app.papers["RicePaper"].clicked()
        self.assertEqual(app.finish.get_active_id(), "original")
        self.assertEqual(json.loads(path.read_text())["paperFinishes"], initial["paperFinishes"])
        app.finish.set_active_id("coarse")
        app.papers["ClassicMatte"].clicked()
        self.assertEqual([k.get_value() for k in app.knobs], custom)
        app.confirm.clicked()
        self.assertTrue(app.notice.get_visible())
        self.assertFalse(app.confirm.is_sensitive())
        saved = json.loads(path.read_text())
        self.assertEqual(saved["intensity"], 20)
        self.assertEqual(saved["paperFinishes"]["ClassicMatte"]["custom"], custom)
        self.assertEqual(saved["paperFinishes"]["RicePaper"]["preset"], "coarse")
        app.durations.get_children()[0].clicked()
        app.finish.set_active_id("fiber")
        app.confirm.clicked()
        app.reset.clicked()
        app.confirm.clicked()
        self.assertIsNotNone(app.timer)
        self.assertFalse(any(layer.get_visible() for layer in app.layers))
        saved["paperFinishes"]["ClassicMatte"].update(preset="original", appearance="auto")
        self.assertEqual(json.loads(path.read_text()), saved)
        self.assertEqual(saved["paperFinishes"]["ClassicMatte"]["extra"], 1)
        self.assertEqual(saved["paperFinishes"]["ClassicMatte"]["custom"], custom)
        app.resume.clicked()
        app.finish.set_active_id("custom")
        self.assertEqual([k.get_value() for k in app.knobs], custom)
        settle(lambda: app.preview_id is None)
        self.assertNotEqual(bytes(app.surface.get_data()), bytes(original.get_data()))
        path.chmod(0o444)
        try:
            if os.geteuid() != 0:
                app.confirm.clicked()
                self.assertEqual(json.loads(path.read_text()), saved)
                self.assertEqual(app.settings, saved)
                self.assertEqual(app.finish.get_active_id(), "original")
                self.assertEqual(app.scale_percent, 100)
                self.assertTrue(app.retry.get_visible())
                self.assertTrue(app.notice.get_visible())
        finally:
            path.chmod(0o600)
        (app.retry if app.pending else app.confirm).clicked()
        self.assertFalse(app.retry.get_visible())
        self.assertEqual(app.finish.get_active_id(), "custom")
        self.assertEqual(app.slider.get_value(), 67)
        app.finish.set_active_id("fine")
        app.panel.destroy()
        self.assertIsNone(app.preview_id)

    def check_saved_finish(self):
        app = Paper()
        self.assertEqual(app.current().preset, "custom")
        self.assertEqual(app.current().controls, (150, 137, 89, 46, 53, 88))
        self.assertEqual(app.settings["intensity"], 20)
        self.assertEqual(app.settings["tone"], "WarmPaper")
        self.assertEqual(app.settings["schedule"], {"future": True})
        self.assertEqual(app.settings["exclusions"], ["keep"])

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
            self.check_pointer_target(app)
            self.assertEqual(len(app.layers), app.panel.get_display().get_n_monitors())
            self.assertEqual(app.slider.get_value(), 67)
            self.check_picker(app)
            self.check_selection(app)
            self.assertEqual(json.loads(app.path.read_bytes())["intensity"], 20)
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
            self.assertFalse(layer.get_visible())
            self.assertEqual(sum(pixels()[3::4]), 0)
            self.assertEqual(json.loads(app.path.read_bytes())["intensity"], 0)
            app.slider.set_value(50)
            self.assertEqual(json.loads(app.path.read_bytes())["intensity"], 15)
            self.assertLess(sum(pixels()[3::4]), sum(initial[3::4]))
            app.slider.set_value(100)
            self.assertEqual(json.loads(app.path.read_bytes())["intensity"], 30)
            self.assertGreater(sum(pixels()[3::4]), sum(initial[3::4]))
            self.check_pause(app)
            layer = app.layers[0]
            self.assertIsNone(app.papers["ClassicMatte"].tick)
            app.enabled.set_active(False)
            self.assertFalse(layer.get_visible())
            for texture in module["PAPERS"]:
                app.papers[texture].clicked()
                self.assertEqual(app.settings["texture"], texture)
                for tone in module["TONES"]:
                    app.tone.set_active_id(tone)
                    self.assertEqual(app.settings["tone"], tone)
                    self.assertEqual(app.surface.get_width(), 512)
                    self.assertFalse(layer.get_visible())
            app.slider.set_value(17)
            app.enabled.set_active(True)
            self.assertTrue(layer.get_visible())
            self.check_pointer_target(app)
            saved = json.loads(app.path.read_bytes())
            self.assertEqual(saved, dict(enabled=True, texture="Mulberry", tone="WarmPaper", intensity=5.1))
            app.path = app.path / "not-a-directory"
            old_surface = app.surface
            app.papers["Parchment"].clicked()
            self.assertIs(app.surface, old_surface)
            self.assertTrue(app.papers["Mulberry"].get_active())
            self.assertFalse(app.papers["Parchment"].get_active())
            self.assertTrue(all(button.tick is None for button in app.papers.values()))
            app.tone.set_active_id("Original")
            self.assertEqual(app.tone.get_active_id(), "WarmPaper")
            app.slider.set_value(100)
            self.assertEqual(app.slider.get_value(), 17)
            self.assertEqual(app.settings, saved)
            self.assertTrue(app.notice.get_visible())
            app.rebuild(app.panel.get_screen())
            self.assertFalse(layer.get_visible())
            self.assertTrue(app.layers[0].get_visible())
            app.durations.get_children()[0].clicked()
            app.panel.destroy()
            self.assertIsNone(app.timer)
            self.assertFalse(app.layers)

            # Start a fresh process with the same XDG settings and a free application bus name.
            subprocess.run(["dbus-run-session", "--", sys.executable, __file__,
                            "LinuxDesktop.check_restore"], check=True)

    def check_restore(self):
        restored = Paper()
        self.assertTrue(restored.register(None))
        restored.activate()
        self.addCleanup(restored.panel.destroy)
        settle(lambda: restored.layers and restored.panel.get_mapped())
        self.assertEqual(restored.settings, dict(enabled=True, texture="Mulberry",
                                                 tone="WarmPaper", intensity=5.1))
        self.assertEqual(restored.tone.get_active_id(), "WarmPaper")
        self.assertEqual(restored.slider.get_value(), 17)
        self.assertIsNone(restored.timer)
        self.assertTrue(all(layer.get_visible() for layer in restored.layers))
        self.check_picker(restored)


if __name__ == "__main__":
    unittest.main()
