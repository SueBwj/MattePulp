#!/usr/bin/env python3
"""MattePulp on composited X11 or Wayland with the layer-shell protocol."""
import ctypes
import errno
import hashlib
import json
import locale
import math
import os
from pathlib import Path
import stat
import sys
import tempfile
import time

import cairo
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("PangoCairo", "1.0")
gi.require_foreign("cairo")
from gi.repository import Gdk, Gio, GLib, Gtk, Pango, PangoCairo

ROOT = Path(__file__).resolve().parent
TILES = ROOT / "Textures"
PAPERS = {entry["id"]: entry["name"] for entry in json.loads((TILES / "catalog.json").read_text())}
TONES = {"Original": "Original 原色", "LightWarm": "Light Warm 浅暖", "WarmPaper": "Warm Paper 暖纸"}
BASE_INTENSITY = 30
DEFAULTS = dict(texture=next(iter(PAPERS)), tone=next(iter(TONES)), intensity=20, enabled=True)
ZH = (locale.getlocale()[0] or "").startswith("zh")


def label(name):
    return name.rsplit(" ", 1)[int(ZH)]


def read_document(path):
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


def decode(document):
    data = {} if document is None else json.loads(document)
    if not isinstance(data, dict):
        raise ValueError("Invalid settings document")
    # Older versions may omit fields. Only flag values actually present on disk.
    data = {**DEFAULTS, **data}
    repaired = []
    for key, choices in (("texture", PAPERS), ("tone", TONES)):
        if not isinstance(data[key], str) or data[key] not in choices:
            repaired.append(key)
    opacity = data["intensity"]
    if (type(opacity) not in (int, float) or not 0 <= opacity <= BASE_INTENSITY
            or round(opacity, 1) != opacity):
        repaired.append("intensity")
    if not isinstance(data["enabled"], bool):
        repaired.append("enabled")
    for key in repaired:
        data[key] = DEFAULTS[key]
    return data, repaired


def write_backup(path, original):
    # Reuse the same independent copy across retries and restarts. Only publish
    # a complete backup, and never overwrite an existing directory entry.
    backup = path.with_name(f"{path.name}.{hashlib.sha256(original).hexdigest()}.bak")
    if backup.exists():
        if backup.is_symlink() or backup.samefile(path) or backup.read_bytes() != original:
            raise FileExistsError(backup)
        return
    with tempfile.NamedTemporaryFile(dir=path.parent) as temp:
        temp.write(original)
        temp.flush()
        os.fsync(temp.fileno())
        os.link(temp.name, backup)


CHANGED = "设置已更改，请重新打开。" if ZH else "Settings changed on disk. Reopen the app."
AT_FDCWD = -100
RENAME_NOREPLACE = 1
RENAME_EXCHANGE = 2
libc = ctypes.CDLL(None, use_errno=True)


def renameat2(source, target, flags):
    # Never fall back to a destructive rename on unsupported libc/kernel/filesystems.
    if not hasattr(libc, "renameat2"):
        raise OSError(errno.ENOSYS, "renameat2 unavailable")
    if libc.renameat2(AT_FDCWD, os.fsencode(source), AT_FDCWD, os.fsencode(target), flags):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), target)


def verify_exchange(path, staged, original, candidate, document):
    # The exchange captured the actual previous entry, even if a writer won
    # the race immediately after the last read. Never blindly unlink it.
    try:
        if stat.S_ISREG(staged.lstat().st_mode) and staged.read_bytes() == original:
            staged.unlink()
            return
    except OSError:
        # If we cannot verify the displaced entry, try to put it back too.
        pass

    def is_candidate(entry):
        return os.path.samestat(entry.lstat(), candidate) and entry.read_bytes() == document

    retained = True
    try:
        if is_candidate(path):
            renameat2(staged, path, RENAME_EXCHANGE)
            # A third writer may have replaced or edited our file during rollback.
            if is_candidate(staged):
                staged.unlink()
                retained = False
    except OSError:
        pass
    message = CHANGED
    if retained:
        message += f" 已保留冲突文件 {staged}" if ZH else f" Conflict file retained at {staged}"
    raise ValueError(message)


def save(path, values, original, damaged):
    document = json.dumps(values, indent=2, allow_nan=False).encode()

    if read_document(path) != original:
        raise ValueError(CHANGED)
    if original is not None and not os.access(path, os.W_OK):
        raise PermissionError("设置文件只读。" if ZH else "Settings are read-only.")
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + ".",
                                     suffix=".conflict", delete=False) as temp:
        staged = Path(temp.name)
        candidate = os.fstat(temp.fileno())
        try:
            temp.write(document)
            temp.flush()
            if damaged:
                write_backup(path, original)
            if read_document(path) != original:
                raise ValueError(CHANGED)
            renameat2(staged, path, RENAME_NOREPLACE if original is None else RENAME_EXCHANGE)
        except (OSError, ValueError):
            if staged.exists() and os.path.samestat(staged.lstat(), candidate):
                staged.unlink()
            raise

        if original is not None:
            verify_exchange(path, staged, original, candidate, document)
    return document


def tile(values):
    data = bytearray((TILES / f"{values['texture']}-{values['tone']}.bgra").read_bytes())
    if len(data) != 512 * 512 * 4 or sys.byteorder != "little":
        raise ValueError("Expected a little-endian 512 px BGRA tile")
    return cairo.ImageSurface.create_for_data(data, cairo.FORMAT_ARGB32, 512, 512)


def swatch(texture):
    # Crop before any display scaling. Only retain the opaque 44 px composite.
    sample = cairo.ImageSurface(cairo.FORMAT_ARGB32, 44, 44)
    context = cairo.Context(sample)
    context.set_source_rgb(244 / 255, 240 / 255, 232 / 255)
    context.paint()
    context.set_source_surface(tile(dict(texture=texture, tone="Original")))
    context.paint()
    context.paint()
    return sample


def rounded_rect(context, x, y, width, height, radius):
    context.new_sub_path()
    for i, (cx, cy) in enumerate(((width - radius, radius), (width - radius, height - radius),
                                  (radius, height - radius), (radius, radius))):
        context.arc(x + cx, y + cy, radius, (i - 1) * math.pi / 2, i * math.pi / 2)
    context.close_path()


class PaperButton(Gtk.RadioButton):
    """Keep GTK's radio group, focus navigation and accessible checked state."""

    def __init__(self, texture, group):
        super().__init__()
        if group:
            self.join_group(group)
        self.texture = texture
        self.title = label(PAPERS[texture])
        self.get_accessible().set_name(self.title)
        try:
            self.sample = swatch(texture)
        except (OSError, ValueError):
            # A damaged unselected tile should not prevent opening settings.
            self.sample = None
        self.progress = 1
        self.tick = None
        self.connect("style-updated", self.measure)
        self.connect("unmap", self.stop)
        self.measure()

    def measure(self, *_):
        # Leave room for the sample and check even with large system fonts.
        layout = self.create_pango_layout(self.title)
        widest = max(self.create_pango_layout(word).get_pixel_size()[0] for word in self.title.split())
        width = max(96, widest)
        layout.set_width(width * Pango.SCALE)
        self.set_size_request(width + 84, max(58, layout.get_pixel_size()[1] + 14))

    def stop(self, *_):
        if self.tick is not None:
            self.remove_tick_callback(self.tick)
            self.tick = None
            self.progress = 1
            self.queue_draw()

    def animate(self):
        if self.get_mapped() and self.get_settings().props.gtk_enable_animations:
            self.progress = 0
            self.tick = self.add_tick_callback(self.advance, self.get_frame_clock().get_frame_time())

    def advance(self, widget, clock, start):
        self.progress = min(1, (clock.get_frame_time() - start) / 340_000)
        if not self.get_settings().props.gtk_enable_animations:
            self.progress = 1
        self.queue_draw()
        if self.progress == 1:
            self.tick = None
            return False
        return True

    def do_draw(self, context):
        width, height = self.get_allocated_width(), self.get_allocated_height()
        selected = self.get_active()
        state = self.get_state_flags()
        # Use the enclosing theme's foreground, independent of the radio's checked style.
        fg = self.get_parent().get_style_context().get_color(Gtk.StateFlags.NORMAL)
        text = (fg.red, fg.green, fg.blue)
        ink = (0.61, 0.86, 0.75) if sum(text) > 1.5 else (0.13, 0.33, 0.27)
        alpha = 1 if self.is_sensitive() else 0.5
        tint = 0.2 if state & Gtk.StateFlags.ACTIVE else 0.11 if selected else 0.02
        rounded_rect(context, 0.5, 0.5, width - 1, height - 1, 9)
        context.set_source_rgba(*ink, tint * alpha)
        context.fill_preserve()
        context.set_source_rgba(*(ink if selected else text), alpha if selected else 0.15)
        context.set_line_width(1)
        context.stroke()
        if self.has_visible_focus():
            Gtk.render_focus(self.get_style_context(), context, 2, 2, width - 4, height - 4)

        p = self.progress if selected else 1
        lift = math.sin(math.pi * min(1, p / 0.78)) ** 2
        middle = height // 2
        context.save()
        context.translate(29, middle - 3 * lift)
        context.rotate(-0.10 * lift)
        if lift > 0.01:
            for spread in range(4):
                rounded_rect(context, -22 - spread, -20 - spread,
                             44 + 2 * spread, 44 + 2 * spread, 5 + spread)
                context.set_source_rgba(0, 0, 0, 0.07 * lift)
                context.fill()
        rounded_rect(context, -22, -22, 44, 44, 5)
        context.clip()
        if self.sample is not None:
            context.set_source_surface(self.sample, -22, -22)
            context.get_source().set_extend(cairo.EXTEND_PAD)
            context.paint_with_alpha(alpha)
        context.restore()

        layout = self.create_pango_layout(self.title)
        layout.set_width((width - 84) * Pango.SCALE)
        context.move_to(60, (height - layout.get_pixel_size()[1]) // 2)
        context.set_source_rgba(*(ink if selected else text), alpha)
        PangoCairo.show_layout(context, layout)
        if selected and p > 0.32:
            down = min(1, (p - 0.32) / 0.2)
            up = max(0, (p - 0.52) / 0.48)
            context.move_to(width - 19, middle)
            context.rel_line_to(3 * down, 4 * down)
            if up:
                context.rel_line_to(6 * up, -8 * up)
            context.set_line_width(2)
            context.set_line_cap(cairo.LINE_CAP_ROUND)
            context.set_line_join(cairo.LINE_JOIN_ROUND)
            context.stroke()
        return True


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
        self.syncing = False
        self.pending = None
        self.read_settings()
        self.layers = []
        self.panel = None
        self.timer = None

    def read_settings(self):
        self.unreadable = self.damaged = False
        self.repaired = []
        try:
            self.original = read_document(self.path)
            self.settings, self.repaired = decode(self.original)
            self.damaged = bool(self.repaired)
        except OSError:
            self.unreadable = True
            self.settings = DEFAULTS.copy()
        except (ValueError, RecursionError):
            self.damaged = True
            self.settings = DEFAULTS.copy()
        self.surface = tile(self.settings)

    def do_activate(self):
        if self.panel:
            self.panel.present()
            return
        self.panel = Gtk.ApplicationWindow(application=self, title="MattePulp")
        self.panel.set_icon_from_file(str(ROOT / "app-icon.png"))
        self.panel.connect("destroy", self.close_panel)
        # Request both columns by default, but allow scrolling when the
        # monitor is narrower than the labels at the user's text scale.
        scroll = Gtk.ScrolledWindow(propagate_natural_width=True, propagate_natural_height=True)
        self.panel.add(scroll)
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14, margin=16)
        scroll.add(box)
        self.enabled = Gtk.CheckButton(label="启用屏幕纸纹" if ZH else "Enable paper overlay")
        box.add(self.enabled)
        self.pause_controls = Gtk.Stack()
        self.durations = Gtk.Box(spacing=8, homogeneous=True)
        for minutes in (5, 15):
            title = f"暂停 {minutes} 分钟" if ZH else f"Pause {minutes} minutes"
            button = Gtk.Button(label=title)
            button.connect("clicked", self.pause, minutes * 60)
            self.durations.add(button)
        self.resume = Gtk.Button()
        self.resume.connect("clicked", self.end_pause)
        self.pause_controls.add_named(self.durations, "durations")
        self.pause_controls.add_named(self.resume, "resume")
        box.add(self.pause_controls)
        self.notice = Gtk.Label(wrap=True, max_width_chars=36, xalign=0)
        self.retry = Gtk.Button(label=label("Retry 重试"))
        self.retry.connect("clicked", self.retry_settings)
        self.unsupported = Gtk.Label(wrap=True, max_width_chars=36, xalign=0)
        for widget in (self.notice, self.retry, self.unsupported):
            widget.set_no_show_all(True)
            box.add(widget)
        self.enabled.connect("toggled", self.changed)
        box.add(Gtk.Label(label=label("Texture 纸纹"), xalign=0))
        self.grid = Gtk.Grid(column_homogeneous=True, row_homogeneous=True,
                             column_spacing=8, row_spacing=8)
        box.add(self.grid)
        self.papers = {}
        for index, texture in enumerate(PAPERS):
            button = PaperButton(texture, next(iter(self.papers.values()), None))
            button.set_hexpand(True)
            self.grid.attach(button, index % 2, index // 2, 1, 1)
            self.papers[texture] = button
        for button in self.papers.values():
            button.connect("toggled", self.changed)
        row = Gtk.Box(spacing=14)
        row.add(Gtk.Label(label=label("Tone 色调")))
        self.tone = Gtk.ComboBoxText(hexpand=True)
        for item, name in TONES.items():
            self.tone.append(item, label(name))
        self.tone.connect("changed", self.changed)
        row.add(self.tone)
        box.add(row)
        box.add(Gtk.Label(label=label("Intensity 强度"), xalign=0))
        self.slider = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0, 100, 1)
        self.slider.set_digits(0)
        self.slider.connect("format-value", lambda _, v: f"{round(v)}%")
        self.slider.connect("value-changed", self.changed)
        box.add(self.slider)
        self.sync_controls()
        self.settings_notice()
        self.panel.show_all()
        screen = self.panel.get_screen()
        self.screen_handlers = [screen.connect(signal, self.rebuild)
                                for signal in ("monitors-changed", "composited-changed")]
        self.rebuild(screen)

    def settings_notice(self, error=None):
        if self.unreadable:
            text = "无法读取设置，请检查权限后重试。" if ZH else "Cannot read settings. Check permissions and retry."
        elif error:
            text = f"保存失败。{error}" if ZH else f"Could not save. {error}"
        elif self.repaired:
            fields = ", ".join(self.repaired)
            text = (f"设置项 {fields} 无效，暂用默认值。首次修改时会备份原文件（.bak）。" if ZH else
                    f"Using defaults for invalid fields ({fields}). Your first change will back up the original (.bak).")
        elif self.damaged:
            text = ("设置损坏，暂用默认值。首次修改时会备份原文件（.bak）。" if ZH else
                    "Invalid settings. Using defaults. Your first change will back up the original (.bak).")
        else:
            text = ""
        self.notice.set_text(text)
        self.notice.set_visible(bool(text))
        self.retry.set_visible(self.unreadable or self.pending is not None)

    def sync_controls(self):
        self.syncing = True
        try:
            self.enabled.set_active(self.settings["enabled"])
            self.slider.set_value(round(self.settings["intensity"] * 100 / BASE_INTENSITY))
            self.tone.set_active_id(self.settings["tone"])
            self.papers[self.settings["texture"]].set_active(True)
        finally:
            self.syncing = False

    def retry_settings(self, _):
        if self.unreadable:
            self.read_settings()
            self.sync_controls()
            self.settings_notice()
            self.rebuild(self.panel.get_screen())
        elif self.pending is not None:
            self.apply_settings(self.pending)

    def changed(self, widget):
        if isinstance(widget, PaperButton) and not widget.get_active():
            widget.stop()
            return
        if self.syncing or self.unreadable:
            return
        texture = widget.texture if isinstance(widget, PaperButton) else self.settings["texture"]
        candidate = dict(self.settings, texture=texture, tone=self.tone.get_active_id(),
                         enabled=self.enabled.get_active())
        if widget is self.slider:
            # GTK can emit value-changed again after rollback. A displayed
            # 67% must not turn an existing 20 into 20.1 or replace the retry.
            strength = round(self.slider.get_value())
            if strength == round(self.settings["intensity"] * 100 / BASE_INTENSITY):
                return
            candidate["intensity"] = strength * BASE_INTENSITY / 100
        if candidate == self.settings:
            return
        self.apply_settings(candidate)

    def apply_settings(self, candidate):
        texture = candidate["texture"]
        paper_changed = texture != self.settings["texture"]
        try:
            surface = self.surface
            if paper_changed or candidate["tone"] != self.settings["tone"]:
                surface = tile(candidate)
            self.original = save(self.path, candidate, self.original, self.damaged)
        except (OSError, ValueError, RecursionError) as error:
            self.pending = candidate
            self.settings_notice(error)
            self.sync_controls()
            return
        self.pending = None
        self.damaged = False
        self.repaired = []
        self.settings_notice()
        self.settings, self.surface = candidate, surface
        self.sync_controls()
        self.refresh()
        if paper_changed:
            self.papers[texture].animate()

    def close_panel(self, panel):
        for handler in self.screen_handlers:
            panel.get_screen().disconnect(handler)
        self.cancel_timer()
        self.clear_layers()
        self.panel = None

    def cancel_timer(self):
        if self.timer is not None:
            GLib.source_remove(self.timer)
            self.timer = None

    def pause(self, _, seconds):
        self.cancel_timer()
        # Count suspend time too, without depending on wall-clock changes.
        self.deadline = time.clock_gettime(time.CLOCK_BOOTTIME) + seconds
        self.timer = GLib.timeout_add(1000, self.tick_pause)
        self.refresh()

    def end_pause(self, _):
        self.cancel_timer()
        self.refresh()

    def remaining(self):
        return max(0, math.ceil(self.deadline - time.clock_gettime(time.CLOCK_BOOTTIME)))

    def tick_pause(self):
        remaining = self.remaining()
        if remaining <= 0:
            self.timer = None
            self.refresh()
            return False
        self.show_countdown(remaining)
        return True

    def show_countdown(self, remaining):
        if self.settings["enabled"] and self.settings["intensity"]:
            action = "立即恢复" if ZH else "Resume now"
        else:
            action = "结束暂停" if ZH else "End pause"
        self.resume.set_label(f"{action} ({remaining // 60}:{remaining % 60:02d})")

    def refresh(self):
        active = self.settings["enabled"] and self.settings["intensity"] > 0 and not self.unreadable
        self.durations.set_sensitive(active)
        self.pause_controls.set_visible_child(self.resume if self.timer is not None else self.durations)
        if self.timer is not None:
            self.show_countdown(self.remaining())
        for layer in self.layers:
            layer.set_visible(active and self.timer is None)
            layer.queue_draw()

    def clear_layers(self):
        for layer in self.layers:
            layer.destroy()
        self.layers.clear()

    def rebuild(self, screen):
        self.clear_layers()
        shell = backend(screen)
        for widget in [self.enabled, self.pause_controls, self.slider, self.grid, self.tone]:
            widget.set_sensitive(shell is not None and not self.unreadable)
        if not shell:
            self.unsupported.set_text("请开启 X11 合成或使用支持图层协议的 Wayland 桌面。" if ZH else
                                      "Enable X11 compositing or use Wayland with GTK Layer Shell.")
            self.unsupported.show()
            return
        self.unsupported.hide()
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
        # GTK reapplies the widget's input shape when mapping the window.
        # Setting only the GDK window shape lets X11 intercept clicks again.
        layer.input_shape_combine_region(cairo.Region())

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
