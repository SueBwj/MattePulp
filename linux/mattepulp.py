#!/usr/bin/env python3
"""MattePulp on composited X11 or Wayland with the layer-shell protocol."""
import json
import locale
import os
from pathlib import Path
import sys
import tempfile

import cairo
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_foreign("cairo")
from gi.repository import Gdk, Gio, Gtk

ROOT = Path(__file__).resolve().parent
TILES = ROOT / "Textures"
PAPERS = {entry["id"]: entry["name"] for entry in json.loads((TILES / "catalog.json").read_text())}
TONES = {"Original": "Original 原色", "LightWarm": "Light Warm 浅暖", "WarmPaper": "Warm Paper 暖纸"}
BASE_INTENSITY = 30
ZH = (locale.getlocale()[0] or "").startswith("zh")


def label(name):
    return name.rsplit(" ", 1)[int(ZH)]


def load(path):
    try:
        data = json.loads(path.read_text())
    except FileNotFoundError:
        data = {}
    if not isinstance(data, dict):
        raise ValueError("Invalid settings document")
    for key, choices in (("texture", PAPERS), ("tone", TONES)):
        if not isinstance(data.get(key), str) or data[key] not in choices:
            data[key] = next(iter(choices))
    opacity = data.get("intensity")
    if (type(opacity) not in (int, float) or not 0 <= opacity <= BASE_INTENSITY
            or round(opacity, 1) != opacity):
        data["intensity"] = 20
    if not isinstance(data.get("enabled"), bool):
        data["enabled"] = True
    return data


def save(path, values):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        try:
            temp.write(json.dumps(values, indent=2).encode())
            temp.close()
            os.replace(temp.name, path)
        finally:
            Path(temp.name).unlink(missing_ok=True)


def tile(values):
    data = bytearray((TILES / f"{values['texture']}-{values['tone']}.bgra").read_bytes())
    if len(data) != 512 * 512 * 4 or sys.byteorder != "little":
        raise ValueError("Expected a little-endian 512 px BGRA tile")
    return cairo.ImageSurface.create_for_data(data, cairo.FORMAT_ARGB32, 512, 512)


def backend(screen):
    if not screen.get_rgba_visual():
        return None
    if "Wayland" in type(screen.get_display()).__name__:
        try:
            gi.require_version("GtkLayerShell", "0.1")
            from gi.repository import GtkLayerShell
            return GtkLayerShell if GtkLayerShell.is_supported() else None
        except (ImportError, ValueError):
            return None
    return "x11" if screen.is_composited() else None


class Paper(Gtk.Application):
    def __init__(self):
        super().__init__(application_id="io.github.SueBwj.MattePulp", flags=Gio.ApplicationFlags.FLAGS_NONE)
        self.path = Path(os.getenv("XDG_CONFIG_HOME") or Path.home() / ".config") / "MattePulp/settings.json"
        self.settings = load(self.path)
        self.surface = tile(self.settings)
        self.layers = []
        self.panel = None

    def do_activate(self):
        if self.panel:
            self.panel.present()
            return
        self.panel = Gtk.ApplicationWindow(application=self, title="MattePulp")
        self.panel.set_icon_from_file(str(ROOT / "app-icon.png"))
        self.panel.set_default_size(330, -1)
        self.panel.connect("destroy", lambda *_: self.clear_layers())
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14, margin=20)
        self.panel.add(box)
        self.enabled = Gtk.CheckButton(label="启用屏幕纸纹" if ZH else "Enable paper overlay")
        self.enabled.set_active(self.settings["enabled"])
        box.add(self.enabled)
        self.enabled.connect("toggled", self.changed)
        self.selectors = {}
        for key, choices, title in (("texture", PAPERS, "Texture 纸纹"), ("tone", TONES, "Tone 色调")):
            row = Gtk.Box(spacing=14)
            row.add(Gtk.Label(label=label(title)))
            selector = Gtk.ComboBoxText(hexpand=True)
            for item, name in choices.items():
                selector.append(item, label(name))
            selector.set_active_id(self.settings[key])
            row.add(selector)
            box.add(row)
            self.selectors[key] = selector
            selector.connect("changed", self.changed)
        box.add(Gtk.Label(label=label("Intensity 强度"), xalign=0))
        self.slider = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0, 100, 1)
        self.slider.set_digits(0)
        self.slider.set_value(round(self.settings["intensity"] * 100 / BASE_INTENSITY))
        self.slider.connect("format-value", lambda _, v: f"{round(v)}%")
        self.slider.connect("value-changed", self.changed)
        box.add(self.slider)
        self.notice = Gtk.Label(wrap=True, max_width_chars=36)
        self.notice.set_no_show_all(True)
        box.add(self.notice)
        self.panel.show_all()
        screen = self.panel.get_screen()
        screen.connect("monitors-changed", self.rebuild)
        screen.connect("composited-changed", self.rebuild)
        self.rebuild(screen)

    def changed(self, widget):
        candidate = dict(self.settings, enabled=self.enabled.get_active())
        if widget is self.slider:
            candidate["intensity"] = round(self.slider.get_value()) * BASE_INTENSITY / 100
        candidate.update({key: widget.get_active_id() for key, widget in self.selectors.items()})
        if candidate == self.settings:
            return
        try:
            surface = self.surface
            if any(candidate[key] != self.settings[key] for key in self.selectors):
                surface = tile(candidate)
            save(self.path, candidate)
        except (OSError, ValueError) as error:
            self.notice.set_text(str(error))
            self.notice.show()
            for widget in [self.enabled, self.slider, *self.selectors.values()]:
                widget.handler_block_by_func(self.changed)
            self.enabled.set_active(self.settings["enabled"])
            self.slider.set_value(round(self.settings["intensity"] * 100 / BASE_INTENSITY))
            for key, selector in self.selectors.items():
                selector.set_active_id(self.settings[key])
            for widget in [self.enabled, self.slider, *self.selectors.values()]:
                widget.handler_unblock_by_func(self.changed)
            return
        self.notice.hide()
        self.settings, self.surface = candidate, surface
        self.refresh()

    def refresh(self):
        for layer in self.layers:
            layer.set_visible(self.settings["enabled"])
            layer.queue_draw()

    def clear_layers(self):
        for layer in self.layers:
            layer.destroy()
        self.layers.clear()

    def rebuild(self, screen):
        self.clear_layers()
        shell = backend(screen)
        for widget in [self.enabled, self.slider, *self.selectors.values()]:
            widget.set_sensitive(shell is not None)
        if not shell:
            self.notice.set_text("请开启 X11 合成或使用支持图层协议的 Wayland 桌面。" if ZH else
                                 "Enable X11 compositing or use Wayland with GTK Layer Shell.")
            self.notice.show()
            return
        self.notice.hide()
        display = screen.get_display()
        for index in range(display.get_n_monitors()):
            monitor = display.get_monitor(index)
            layer = Gtk.Window(type=Gtk.WindowType.POPUP if shell == "x11" else Gtk.WindowType.TOPLEVEL)
            layer.set_visual(screen.get_rgba_visual())
            layer.set_app_paintable(True)
            layer.set_accept_focus(False)
            layer.set_focus_on_map(False)
            layer.set_decorated(False)
            layer.set_skip_taskbar_hint(True)
            layer.set_skip_pager_hint(True)
            if shell == "x11":
                rect = monitor.get_geometry()
                layer.move(rect.x, rect.y)
                layer.set_default_size(rect.width, rect.height)
                layer.set_keep_above(True)
                layer.stick()
            else:
                shell.init_for_window(layer)
                shell.set_monitor(layer, monitor)
                shell.set_layer(layer, shell.Layer.OVERLAY)
                shell.set_keyboard_mode(layer, shell.KeyboardMode.NONE)
                shell.set_exclusive_zone(layer, -1)
                for edge in (shell.Edge.LEFT, shell.Edge.RIGHT, shell.Edge.TOP, shell.Edge.BOTTOM):
                    shell.set_anchor(layer, edge, True)
            layer.connect("realize", self.pass_through)
            layer.connect("draw", self.draw)
            self.layers.append(layer)
        self.refresh()

    @staticmethod
    def pass_through(layer):
        window = layer.get_window()
        window.set_pass_through(True)
        window.input_shape_combine_region(cairo.Region(), 0, 0)

    def draw(self, layer, context):
        context.set_operator(cairo.OPERATOR_CLEAR)
        context.paint()
        context.set_operator(cairo.OPERATOR_OVER)
        paper = cairo.SurfacePattern(self.surface)
        paper.set_extend(cairo.EXTEND_REPEAT)
        paper.set_filter(cairo.FILTER_NEAREST)
        scale = layer.get_scale_factor()
        paper.set_matrix(cairo.Matrix(xx=scale, yy=scale))
        context.set_source(paper)
        context.paint_with_alpha(self.settings["intensity"] / BASE_INTENSITY)
        return True


if __name__ == "__main__":
    sys.exit(Paper().run(sys.argv))
