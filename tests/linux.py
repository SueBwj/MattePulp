"""Exercise the packaged GTK application on composited X11 or layer-shell Wayland."""
from pathlib import Path
import ctypes
import errno
import fcntl
import json
import os
import runpy
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

launcher = Path(__file__).resolve().parents[1] / "target/linux/matte-pulp"
# PyGObject derives the registered GType from the module name.
module = runpy.run_path(str(launcher), run_name="mattepulp")
Gtk = module["Gtk"]
Paper = module["Paper"]
EXTERNAL = (b'{"texture":"RicePaper","intensity":15,"extra":{"v":99},'
            b'"paperFinishes":{"RicePaper":{"preset":"adaptive"},"Unknown":{"preset":"future"}}}\r\n')
THIRD = b'{"intensity":7,"external":3}'
PARTIAL_FINISHES = (
    b'{"texture":"FuturePaper","tone":"LightWarm","enabled":true,"intensity":20,\r\n'
    b' "extra":{"v":42},"paperFinishes":{"ClassicMatte":{"preset":"fine","extra":1},'
    b'"RicePaper":{"preset":"custom","custom":[150,137,89,46,53,88]},'
    b'"FuturePaper":{"preset":"future"}}}\r\n')


def at_commit(*actions):
    """Interleave external writes at the renameat2 boundary, including rollback."""
    rename_api = module["rename_api"]
    rename = rename_api.renameat2
    steps = iter(actions)

    def intercept(*args):
        action = next(steps, None)
        if action:
            action()
        return rename(*args)

    return patch.object(rename_api, "renameat2", intercept)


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
        settle(lambda: (first.get_allocation().y == second.get_allocation().y) == (app.columns > 1))
        self.assertIn(app.columns, (1, 2, 4))
        if scroll.get_allocated_width() >= 572:
            self.assertEqual(app.columns, 4)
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
            available = button.get_allocated_width() - 12
            layout.set_width(available * module["Pango"].SCALE)
            layout.set_wrap(module["Pango"].WrapMode.WORD_CHAR)
            width, height = layout.get_pixel_size()
            self.assertLessEqual(width, available)
            self.assertLessEqual(height, button.get_allocated_height() - 52 - 20)
            self.assertGreaterEqual(button.get_allocated_width(), 112 + 16)
            scale = button.get_scale_factor()
            self.assertEqual(button.sample.get_device_scale(), (scale, scale))
            self.assertEqual(button.sample.get_width(), 112 * scale)
            self.assertEqual(button.sample.get_height(), 52 * scale)

            # Independent source-over reference for the top-left crop of a premultiplied tile.
            source = (module["TILES"] / f"{texture}-Original.bgra").read_bytes()
            expected = bytearray()
            for y in range(52 * scale):
                for x in range(112 * scale):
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

            def region(left, right, top=0, bottom=height):
                return b"".join(data[row + int(left * scale) * 4:row + int(right * scale) * 4]
                                for row in range(int(top * scale) * stride, int(bottom * scale) * stride, stride))

            center = (width - 112) // 2 + 97
            badge = region(center - 7, center + 7, 16, 30)
            return region(4, width // 2), badge, region(0, width, 64)

        for scale in (1, 1.25, 2):
            resting, _, caption = frame(0, scale)
            raised, _, _ = frame(0.30, scale)
            settled, _, final_caption = frame(1, scale)
            self.assertNotEqual(resting, raised)
            self.assertEqual(resting, settled)
            # The badge must never draw a line back to the caption origin.
            self.assertEqual(caption, final_caption)
            # Isolate the check strokes from the moving grain underneath.
            with patch.object(button, "sample", None):
                _, blank, _ = frame(0, scale)
                _, before, _ = frame(0.30, scale)
                _, first_stroke, _ = frame(0.52, scale)
                _, check, _ = frame(1, scale)
            self.assertEqual(blank, before)
            self.assertNotEqual(blank, first_stroke)
            self.assertNotEqual(first_stroke, check)

    def check_selection(self, app):
        prefs = app.panel.get_settings()
        self.addCleanup(prefs.set_property, "gtk-enable-animations", prefs.props.gtk_enable_animations)
        prefs.props.gtk_enable_animations = True
        first, second = list(app.papers.values())[:2]
        self.check_frames(first)
        display = app.panel.get_display()
        if "Wayland" in type(display).__name__:
            # GDK still exposes a master keyboard on a seat with no input devices.
            keyboards = display.get_default_seat().get_slaves(module["Gdk"].SeatCapabilities.KEYBOARD)
            self.assertTrue(keyboards, "No Wayland keyboard. Run nested Sway with WLR_BACKENDS=x11.")
        app.panel.get_window().focus(module["Gdk"].CURRENT_TIME)
        first.grab_focus()
        settle(first.has_focus)
        direction = Gtk.DirectionType.RIGHT if app.columns > 1 else Gtk.DirectionType.DOWN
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
        partial = (b'{"texture":"FuturePaper", "tone":"LightWarm", "enabled":false,\r\n'
                   b' "intensity":20, "extra":{"v":42}}\r\n')
        cases = [
            (b'{"broken":', "check_damaged"),
            (b'[]', "check_damaged"),
            (b'\xff', "check_damaged"),
            (b'{"intensity":20}', "check_legacy"),
            (partial, "check_partial"),
            (partial, "check_replaced"),
            (partial, "check_replaced_during_backup"),
            (partial, "check_last_write"),
            (partial, "check_commit_retry"),
            (partial, "check_missing_at_commit"),
            (partial, "check_rollback_race"),
            (partial, "check_rollback_failure"),
            (partial, "check_lease_retry"),
            (partial, "check_open_writer"),
            (PARTIAL_FINISHES, "check_rollback_writer"),
            (PARTIAL_FINISHES, "check_finish_rollback"),
            (PARTIAL_FINISHES, "check_preview_and_tone"),
            (PARTIAL_FINISHES, "check_first_finish"),
            (PARTIAL_FINISHES, "check_finish_retry"),
            (PARTIAL_FINISHES, "check_finish_replaced"),
            (b'{"intensity":20}', "check_last_write"),
            (None, "check_last_write"),
            (None, "check_create_retry"),
            (b'{"enabled":false,"intensity":20,"texture":[],"tone":"WarmPaper","extra":{"v":42}}',
             "check_permissions"),
        ]
        for document, case in cases:
            with self.subTest(case=case, document=document), tempfile.TemporaryDirectory() as scratch:
                path = Path(scratch) / "MattePulp/settings.json"
                path.parent.mkdir()
                if document is not None:
                    path.write_bytes(document)
                if case == "check_permissions":
                    if os.geteuid() == 0:
                        continue  # root bypasses the permission checks
                    path.chmod(0)
                subprocess.run(["dbus-run-session", "--", sys.executable, __file__, "LinuxDesktop." + case],
                               env=dict(os.environ, XDG_CONFIG_HOME=scratch), check=True)

    def test_invalid_fields(self):
        for invalid in (dict(texture=[], tone=None, intensity=True, enabled=1),
                        dict(texture="Unknown", tone="Cold", intensity=30.1, enabled="false"),
                        dict(intensity=10.01), dict(intensity=-1)):
            with self.subTest(invalid=invalid):
                settings, repaired = module["decode"](json.dumps(invalid))
                self.assertCountEqual(repaired, invalid)
                self.assertEqual(settings, module["DEFAULTS"])

    def open_panel(self, notice=True):
        app = Paper()
        self.assertTrue(app.register(None))
        app.activate()
        self.addCleanup(app.panel.destroy)
        settle(app.panel.get_mapped)
        self.assertEqual(app.notice.get_visible(), notice)
        return app

    def check_legacy(self):
        app = self.open_panel(notice=False)
        self.assertEqual(app.slider.get_value(), 67)
        self.assertEqual(app.path.read_bytes(), b'{"intensity":20}')
        app.tone.set_active_id("WarmPaper")
        self.assertEqual(json.loads(app.path.read_bytes())["intensity"], 20)
        self.assertFalse(list(app.path.parent.glob("*.bak")))

    def check_preview_and_tone(self):
        app = self.open_panel()
        expected = dict(json.loads(PARTIAL_FINISHES), texture="ClassicMatte")
        self.assertEqual(app.settings, expected)
        self.assertEqual(app.repaired, ["texture"])
        self.assertEqual(app.finish.get_active_id(), "fine")
        self.assertEqual(app.slider.get_value(), 67)
        for escape in (False, True):
            app.finish.set_active_id("coarse")
            settle(lambda: app.preview_id is None)
            self.assertEqual(app.scale_percent, 175)
            if escape:
                event = module["Gdk"].Event.new(module["Gdk"].EventType.KEY_PRESS)
                event.keyval = module["Gdk"].KEY_Escape
                self.assertTrue(app.panel.emit("key-press-event", event))
            else:
                app.cancel.clicked()
            self.assertEqual(app.scale_percent, 85)
            self.assertEqual(app.path.read_bytes(), PARTIAL_FINISHES)
            self.assertEqual(list(app.path.parent.iterdir()), [app.path])
            self.assertIn("texture", app.notice.get_text())
        app.finish.set_active_id("coarse")
        with patch.object(module["rename_api"], "renameat2", side_effect=OSError("write failed")):
            app.tone.set_active_id("WarmPaper")
        settle(lambda: app.preview_id is None)
        self.assertEqual(app.scale_percent, 175)
        self.assertEqual(app.tone.get_active_id(), "LightWarm")
        self.assertTrue(app.retry.get_visible())
        self.assertEqual(app.path.read_bytes(), PARTIAL_FINISHES)
        app.retry.clicked()
        self.assertEqual(app.scale_percent, 175)
        self.assertTrue(app.confirm.is_sensitive())
        self.assertEqual(json.loads(app.path.read_bytes()), dict(expected, tone="WarmPaper"))
        self.assertEqual([p.read_bytes() for p in app.path.parent.glob("*.bak")], [PARTIAL_FINISHES])
        app.cancel.clicked()
        self.assertEqual(app.scale_percent, 85)
        self.assertEqual(app.tone.get_active_id(), "WarmPaper")

    def check_first_finish(self):
        app = self.open_panel()
        app.finish.set_active_id("coarse")
        app.confirm.clicked()
        self.assertFalse(app.retry.get_visible())
        self.assertEqual([p.read_bytes() for p in app.path.parent.glob("*.bak")], [PARTIAL_FINISHES])
        self.assert_saved_finishes(app)

    def check_finish_retry(self):
        app = self.open_panel()
        app.finish.set_active_id("coarse")
        settle(lambda: app.preview_id is None)
        with patch.object(module["rename_api"], "renameat2", side_effect=OSError("write failed")):
            app.confirm.clicked()
        self.assertTrue(app.retry.get_visible())
        self.assertEqual(app.scale_percent, 85)
        self.assertEqual(app.path.read_bytes(), PARTIAL_FINISHES)
        backup, = app.path.parent.glob("*.bak")
        self.assertEqual(backup.read_bytes(), PARTIAL_FINISHES)
        self.assertFalse(backup.samefile(app.path))
        app.retry.clicked()
        self.assertFalse(app.retry.get_visible())
        self.assertFalse(app.confirm.is_sensitive())
        self.assertEqual(app.scale_percent, 175)
        self.assertEqual(list(app.path.parent.glob("*.bak")), [backup])
        self.assertEqual(backup.read_bytes(), PARTIAL_FINISHES)
        app.panel.destroy()
        subprocess.run(["dbus-run-session", "--", sys.executable, __file__,
                        "LinuxDesktop.check_finish_restart"], check=True)

    def check_finish_restart(self):
        app = self.open_panel(notice=False)
        self.assert_saved_finishes(app)
        app.papers["RicePaper"].clicked()
        self.assertEqual(app.current().controls, (150, 137, 89, 46, 53, 88))

    def assert_saved_finishes(self, app):
        expected = dict(json.loads(PARTIAL_FINISHES), texture="ClassicMatte")
        expected["paperFinishes"]["ClassicMatte"].update(preset="coarse", appearance="auto")
        self.assertEqual(json.loads(app.path.read_bytes()), expected)
        self.assertEqual(app.settings, expected)
        self.assertEqual(app.scale_percent, 175)

    def check_finish_replaced(self):
        app = self.open_panel()
        app.finish.set_active_id("coarse")
        other = app.path.with_suffix(".new")
        other.write_bytes(EXTERNAL)
        with at_commit(lambda: other.replace(app.path)):
            app.confirm.clicked()
        self.assertEqual(app.path.read_bytes(), EXTERNAL)
        self.assertTrue(app.retry.get_visible())
        app.retry.clicked()
        self.assertEqual(app.path.read_bytes(), EXTERNAL)
        self.assertEqual(app.scale_percent, 85)
        self.assertEqual([p.read_bytes() for p in app.path.parent.glob("*.bak")], [PARTIAL_FINISHES])
        self.assertFalse(list(app.path.parent.glob("*.conflict")))

    def check_partial(self):
        path = Path(os.environ["XDG_CONFIG_HOME"]) / "MattePulp/settings.json"
        original = path.read_bytes()
        existing = path.with_name("settings.json.previous.bak")
        existing.write_bytes(b"previous")
        app = self.open_panel()
        self.assertIn("texture", app.notice.get_text())
        self.assertEqual(app.repaired, ["texture"])
        self.assertEqual(app.settings, dict(texture="ClassicMatte", tone="LightWarm",
                                            intensity=20, enabled=False, extra={"v": 42}))
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(list(path.parent.glob("*.bak")), [existing])
        with patch.object(os, "fsync", side_effect=OSError("backup failed")):
            app.tone.set_active_id("WarmPaper")
        self.assertIn("backup failed", app.notice.get_text())
        self.assertTrue(app.retry.get_visible())
        self.assertEqual(app.tone.get_active_id(), "LightWarm")
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(list(path.parent.glob("*.bak")), [existing])
        app.retry.clicked()
        self.assertFalse(app.retry.get_visible())
        self.assertFalse(app.notice.get_visible())
        self.assertEqual(existing.read_bytes(), b"previous")
        self.assertCountEqual([p.read_bytes() for p in path.parent.glob("*.bak")], [original, b"previous"])
        app.panel.destroy()
        subprocess.run(["dbus-run-session", "--", sys.executable, __file__,
                        "LinuxDesktop.check_repaired_restart"], check=True)

    def check_repaired_restart(self):
        app = self.open_panel(notice=False)
        self.assertEqual(json.loads(app.path.read_bytes()), app.settings)
        self.assertEqual(app.settings, dict(texture="ClassicMatte", tone="WarmPaper",
                                            intensity=20, enabled=False, extra={"v": 42}))
        app.enabled.set_active(True)
        self.assertTrue(json.loads(app.path.read_bytes())["enabled"])
        self.assertEqual(len(list(app.path.parent.glob("*.bak"))), 2)

    def check_replaced(self):
        app = self.open_panel()
        original = app.path.read_bytes()
        with patch.object(module["rename_api"], "renameat2", side_effect=OSError("write failed")):
            app.tone.set_active_id("WarmPaper")
        self.assertEqual(app.path.read_bytes(), original)
        self.assertTrue(app.retry.get_visible())
        self.assertEqual(app.tone.get_active_id(), "LightWarm")

        replacement = b'{"texture":"RicePaper","intensity":15}'
        other = app.path.with_suffix(".new")
        other.write_bytes(replacement)
        other.replace(app.path)
        app.retry.clicked()
        self.assertTrue(app.notice.get_visible())
        self.assertEqual(app.path.read_bytes(), replacement)
        self.assertEqual([p.read_bytes() for p in app.path.parent.glob("*.bak")], [original])

    def check_replaced_during_backup(self):
        app = self.open_panel()
        original = app.path.read_bytes()
        replacement = b'{"texture":"RicePaper","intensity":15}'
        other = app.path.with_suffix(".new")
        other.write_bytes(replacement)
        with patch.object(os, "fsync", side_effect=lambda _: other.replace(app.path)):
            app.tone.set_active_id("WarmPaper")
        self.assertTrue(app.retry.get_visible())
        self.assertEqual(app.path.read_bytes(), replacement)
        self.assertEqual([p.read_bytes() for p in app.path.parent.glob("*.bak")], [original])

    def check_last_write(self):
        path = Path(os.environ["XDG_CONFIG_HOME"]) / "MattePulp/settings.json"
        original = module["read_document"](path)
        damaged = original is not None and bool(module["decode"](original)[1])
        app = self.open_panel(notice=damaged)
        previous = app.settings.copy()
        surface = app.surface

        def write_external():
            if damaged:
                path.write_bytes(EXTERNAL)
            else:
                other = path.with_suffix(".new")
                other.write_bytes(EXTERNAL)
                other.replace(path)

        with at_commit(write_external):
            app.tone.set_active_id("WarmPaper")
        self.assertEqual(path.read_bytes(), EXTERNAL)
        self.assertFalse(list(path.parent.glob("*.conflict")))
        self.assertTrue(app.notice.get_visible())
        self.assertTrue(app.retry.get_visible())
        self.assertEqual(app.settings, previous)
        self.assertIs(app.surface, surface)
        self.assertEqual(app.tone.get_active_id(), previous["tone"])
        app.retry.clicked()
        self.assertTrue(app.retry.get_visible())
        self.assertEqual(path.read_bytes(), EXTERNAL)
        self.assertEqual([p.read_bytes() for p in path.parent.glob("*.bak")], [original] if damaged else [])
        app.panel.destroy()
        subprocess.run(["dbus-run-session", "--", sys.executable, __file__,
                        "LinuxDesktop.check_external_restart"], check=True)

    def check_external_restart(self):
        app = self.open_panel(notice=False)
        self.assertEqual(app.path.read_bytes(), EXTERNAL)
        self.assertEqual(app.slider.get_value(), 50)
        app.tone.set_active_id("WarmPaper")
        saved = json.loads(app.path.read_bytes())
        self.assertEqual(saved["tone"], "WarmPaper")
        self.assertEqual(saved["intensity"], 15)
        self.assertEqual(saved["extra"], {"v": 99})
        self.assertEqual(saved["paperFinishes"], json.loads(EXTERNAL)["paperFinishes"])

    def check_create_retry(self):
        app = self.open_panel(notice=False)
        with patch.object(module["rename_api"], "renameat2", side_effect=OSError("create failed")):
            app.tone.set_active_id("WarmPaper")
        self.assertTrue(app.retry.get_visible())
        self.assertFalse(list(app.path.parent.iterdir()))
        app.retry.clicked()
        self.assertFalse(app.notice.get_visible())
        self.assertEqual(list(app.path.parent.iterdir()), [app.path])
        self.assertEqual(json.loads(app.path.read_bytes())["tone"], "WarmPaper")

    def check_commit_retry(self):
        app = self.open_panel()
        original = app.path.read_bytes()

        def unsupported(*_):
            ctypes.set_errno(errno.EOPNOTSUPP)
            return -1

        with patch.object(module["rename_api"], "renameat2", unsupported):
            app.tone.set_active_id("WarmPaper")
            app.retry.clicked()
        self.assertTrue(app.retry.get_visible())
        self.assertEqual(app.path.read_bytes(), original)
        self.assertIn("renameat2", app.notice.get_text())
        self.assertEqual(len(list(app.path.parent.iterdir())), 2)
        app.panel.destroy()
        subprocess.run(["dbus-run-session", "--", sys.executable, __file__,
                        "LinuxDesktop.check_retry_restart"], check=True)

    def check_retry_restart(self):
        app = self.open_panel()
        original = app.path.read_bytes()
        with patch.object(module["rename_api"], "renameat2", side_effect=OSError("write failed")):
            app.tone.set_active_id("WarmPaper")
        self.assertTrue(app.retry.get_visible())
        app.retry.clicked()
        self.assertFalse(app.notice.get_visible())
        self.assertEqual(json.loads(app.path.read_bytes())["tone"], "WarmPaper")
        self.assertEqual([p.read_bytes() for p in app.path.parent.glob("*.bak")], [original])

    def check_missing_at_commit(self):
        app = self.open_panel()
        original = app.path.read_bytes()

        with at_commit(app.path.unlink):
            app.tone.set_active_id("WarmPaper")
        self.assertTrue(app.retry.get_visible())
        app.retry.clicked()
        self.assertFalse(app.path.exists())
        self.assertEqual([p.read_bytes() for p in app.path.parent.iterdir()], [original])

    def check_lease_retry(self):
        app = self.open_panel()
        original = app.path.read_bytes()
        with patch.object(fcntl, "fcntl", side_effect=OSError(errno.EINVAL, "leases unsupported")):
            app.tone.set_active_id("WarmPaper")
            app.retry.clicked()
        self.assertIn("F_SETLEASE", app.notice.get_text())
        self.assertEqual(app.path.read_bytes(), original)
        for code in (errno.EACCES, errno.EPERM):
            with patch.object(fcntl, "fcntl", side_effect=OSError(code, os.strerror(code))):
                app.retry.clicked()
            self.assertIn("所有者和权限" if module["ZH"] else "owner and permissions", app.notice.get_text())
            self.assertTrue(app.retry.get_visible())
            self.assertEqual(app.path.read_bytes(), original)
        with app.path.open("r+b"):
            app.retry.clicked()
            self.assertIn("编辑器" if module["ZH"] else "editor", app.notice.get_text())
            self.assertTrue(app.retry.get_visible())
            self.assertEqual(app.path.read_bytes(), original)
        app.retry.clicked()
        self.assertFalse(app.notice.get_visible())
        self.assertEqual(json.loads(app.path.read_bytes())["tone"], "WarmPaper")
        self.assertEqual([p.read_bytes() for p in app.path.parent.glob("*.bak")], [original])
        self.assertFalse(list(app.path.parent.glob("*.conflict")))

    def check_open_writer(self):
        self.late_write(rollback=False)

    def check_rollback_writer(self):
        self.late_write(rollback=True)

    def late_write(self, rollback):
        app = self.open_panel()
        original = app.path.read_bytes()
        writer = None

        def hold_writer():
            nonlocal writer
            writer = app.path.open("r+b")
            self.addCleanup(writer.close)

        def publish():
            writer.truncate(0)
            writer.write(THIRD)
            writer.close()

        unlink = Path.unlink

        def before_unlink(entry):
            # On the old launcher, write through the real Linux fd between
            # the last comparison and deletion of its only directory entry.
            if writer and not writer.closed and os.path.samestat(entry.stat(), os.fstat(writer.fileno())):
                publish()
            unlink(entry)

        # Open after the last preflight check, immediately before the relevant exchange.
        steps = (lambda: app.path.write_bytes(EXTERNAL), hold_writer) if rollback else (hold_writer,)
        with patch.object(Path, "unlink", before_unlink), at_commit(*steps):
            if rollback:
                app.finish.set_active_id("coarse")
                app.confirm.clicked()
            else:
                app.tone.set_active_id("WarmPaper")
        self.assertIsNotNone(writer)
        if not writer.closed:
            publish()  # A safe launcher left the inode linked.
        if rollback:
            self.assertEqual(app.path.read_bytes(), EXTERNAL)
            self.assertEqual(app.scale_percent, 85)
            conflict, = app.path.parent.glob("*.conflict")
            self.assertIn(str(conflict), app.notice.get_text())
            self.assertEqual(conflict.read_bytes(), THIRD)
        else:
            self.assertEqual(app.path.read_bytes(), THIRD)
            self.assertEqual(app.tone.get_active_id(), "LightWarm")
        self.assertTrue(app.retry.get_visible())
        self.assertEqual([p.read_bytes() for p in app.path.parent.glob("*.bak")], [original])

    def check_rollback_race(self):
        self.rollback_conflict()

    def check_finish_rollback(self):
        self.rollback_conflict(finish=True)

    def check_rollback_failure(self):
        self.rollback_conflict(fail=True)

    def rollback_conflict(self, fail=False, finish=False):
        app = self.open_panel()
        original = app.path.read_bytes()

        def interrupt_rollback():
            if fail:
                raise OSError("rollback failed")
            if finish:
                other = app.path.with_suffix(".new")
                other.write_bytes(THIRD)
                other.replace(app.path)
            else:
                app.path.write_bytes(THIRD)  # Same inode as our candidate.

        with at_commit(lambda: app.path.write_bytes(EXTERNAL), interrupt_rollback):
            if finish:
                app.finish.set_active_id("coarse")
                app.confirm.clicked()
            else:
                app.tone.set_active_id("WarmPaper")
        conflict, = app.path.parent.glob("*.conflict")
        for attempt in range(3):
            if attempt:
                app.retry.clicked()
            self.assertTrue(app.retry.get_visible())
            self.assertTrue(app.notice.get_visible())
            self.assertIn(str(conflict), app.notice.get_text())
            self.assertEqual(conflict.read_bytes(), EXTERNAL if fail else THIRD)
            if not fail:
                self.assertEqual(app.path.read_bytes(), EXTERNAL)
        self.assertEqual([p.read_bytes() for p in app.path.parent.glob("*.bak")], [original])
        app.cancel.clicked()
        self.assertFalse(app.retry.get_visible())
        self.assertIn(str(conflict), app.notice.get_text())
        if not fail:
            app.panel.destroy()
            subprocess.run(["dbus-run-session", "--", sys.executable, __file__,
                            "LinuxDesktop.check_conflict_restart"], check=True)

    def check_conflict_restart(self):
        app = self.open_panel()
        conflict, = app.path.parent.glob("*.conflict")
        self.assertIn(str(conflict), app.notice.get_text())
        self.assertEqual(app.path.read_bytes(), EXTERNAL)
        app.tone.set_active_id("WarmPaper")
        self.assertIn(str(conflict), app.notice.get_text())
        self.assertEqual(conflict.read_bytes(), THIRD)
        recovered = conflict.with_suffix(".recovered")
        conflict.rename(recovered)
        app.tone.set_active_id("LightWarm")
        self.assertFalse(app.notice.get_visible())
        self.assertEqual(recovered.read_bytes(), THIRD)
        self.assertFalse(list(app.path.parent.glob("*.conflict")))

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
        self.assertTrue(app.notice.get_visible())
        self.assertIn("texture", app.notice.get_text())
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
        self.assertEqual([p.read_bytes() for p in app.path.parent.glob("*.bak")], [original])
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
        self.assertTrue(app.hint.get_visible())
        original = app.surface
        app.advanced.set_expanded(True)
        scroll = app.panel.get_child().get_children()[0]
        adjustment = scroll.get_vadjustment()
        settle(lambda: app.knobs[-1].get_mapped() and
               adjustment.get_value() + adjustment.get_page_size() >= adjustment.get_upper())
        app.finish.set_active_id("fine")
        self.assertIn(app.papers["ClassicMatte"].title, app.notice.get_text())
        self.assertFalse(app.hint.get_visible())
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
        for button in app.papers.values():
            button.clicked()
            app.finish.set_active_id("fiber")
        for button in app.papers.values():
            self.assertIn(button.title, app.notice.get_text())
        self.assertTrue(app.panel.emit("key-press-event", event))
        self.assertFalse(app.drafts)
        self.assertFalse(app.confirm.is_sensitive())
        self.assertEqual(app.settings["texture"], "Mulberry")
        self.assertEqual(json.loads(path.read_text()), dict(initial, texture="Mulberry"))
        app.papers["ClassicMatte"].clicked()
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
        for texture in ("ClassicMatte", "RicePaper"):
            self.assertIn(app.papers[texture].title, app.notice.get_text())
        self.assertIn("2", app.notice.get_text())
        self.assertIn("取消" if module["ZH"] else "cancel", app.notice.get_text())
        for knob, value in zip(app.knobs, custom):
            self.assertEqual(knob.get_parent().get_children()[-1].get_text(), f"{value}%")
        for position in (0, adjustment.get_upper()):
            adjustment.set_value(position)
            for button in (app.reset, app.cancel, app.confirm):
                self.assertTrue(button.get_mapped())
                x, y = button.translate_coordinates(app.panel, 0, 0)
                self.assertGreaterEqual(x, 0)
                self.assertGreaterEqual(y, scroll.get_allocated_height())
                self.assertLessEqual(x + button.get_allocated_width(), app.panel.get_allocated_width())
                self.assertLessEqual(y + button.get_allocated_height(), app.panel.get_allocated_height())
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
                self.assertIn(app.papers["ClassicMatte"].title, app.notice.get_text())
                self.assertIn("重试" if module["ZH"] else "Retry", app.notice.get_text())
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
            percent = app.slider.get_parent().get_children()[-1]
            self.assertEqual(percent.get_text(), "67%")
            self.assertTrue(percent.get_style_context().has_class("monospace"))
            self.assertEqual(percent.get_xalign(), 1)
            percent_width = percent.get_preferred_width()
            app.slider.set_value(0)
            self.assertEqual(percent.get_text(), "0%")
            self.assertEqual(percent.get_preferred_width(), percent_width)
            self.assertFalse(layer.get_visible())
            self.assertEqual(sum(pixels()[3::4]), 0)
            self.assertEqual(json.loads(app.path.read_bytes())["intensity"], 0)
            app.slider.set_value(50)
            self.assertEqual(json.loads(app.path.read_bytes())["intensity"], 15)
            self.assertLess(sum(pixels()[3::4]), sum(initial[3::4]))
            app.slider.set_value(100)
            self.assertEqual(percent.get_text(), "100%")
            self.assertEqual(percent.get_preferred_width(), percent_width)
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
