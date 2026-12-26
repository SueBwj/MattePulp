#!/usr/bin/env python3
"""MattePulp on composited X11 or Wayland with the layer-shell protocol."""
from contextlib import contextmanager
import ctypes
from dataclasses import dataclass, replace
from functools import lru_cache
import errno
import fcntl
import hashlib
import json
import locale
import math
import os
from pathlib import Path
import signal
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
PRESETS = {
    "original": ("Original 原版", (100, 100, 100, 0, 0, 0)),
    "adaptive": ("Adaptive 明暗适配", (100, 110, 85, 0, 80, 0)),
    "fine": ("Fine, low noise 细腻低噪", (85, 80, 80, 0, 18, 78)),
    "coarse": ("Coarse grain 粗颗粒", (175, 150, 100, 0, 0, 0)),
    "fiber": ("Natural fibers 自然长纤", (130, 125, 92, 65, 10, 0)),
    "custom": ("Custom 自定义", None),
}
APPEARANCE = {"auto": "Follow GTK 跟随界面", "light": "Light 浅底", "dark": "Dark 深底"}
KNOBS = (("Scale 纹理尺度", 50, 250), ("Grain contrast 颗粒反差", 0, 200),
         ("Paper opacity 纸底浓度", 0, 100), ("Fiber density 纤维密度", 0, 100),
         ("Adaptation 明暗适配", 0, 100), ("Softening 颗粒柔化", 0, 100))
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
rename_api = ctypes.CDLL(None, use_errno=True)
if not hasattr(rename_api, "renameat2"):
    try:
        rename_api = ctypes.CDLL(str(ROOT / "libmatte_rename.so"), use_errno=True)
    except OSError:
        pass  # Keep the panel readable even if the compatibility library is missing.


def renameat2(source, target, flags):
    # Never fall back to a destructive rename on unsupported libc/kernel/filesystems.
    if not hasattr(rename_api, "renameat2"):
        raise OSError(errno.ENOSYS, "缺少 renameat2，请在本机重新构建。" if ZH else
                      "Missing renameat2 support. Rebuild on this system.")
    if rename_api.renameat2(AT_FDCWD, os.fsencode(source), AT_FDCWD, os.fsencode(target), flags):
        code = ctypes.get_errno()
        if code in (errno.ENOSYS, errno.EOPNOTSUPP, errno.EINVAL):
            raise OSError(code, "安全保存需要内核和配置文件系统支持 renameat2。" if ZH else
                          "Safe saving requires renameat2 support in the kernel and settings filesystem.")
        if code == errno.EEXIST and flags == RENAME_NOREPLACE:
            raise ValueError(CHANGED)
        raise OSError(code, os.strerror(code), target)


@contextmanager
def read_lease(path):
    # A Linux read lease excludes even uncooperative open writers. Keep the
    # lease through unlink, and poll for breaks instead of taking SIGIO.
    previous = signal.signal(signal.SIGIO, signal.SIG_IGN)
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW), "rb") as file:
            if not stat.S_ISREG(os.fstat(file.fileno()).st_mode):
                raise ValueError(CHANGED)
            try:
                fcntl.fcntl(file, fcntl.F_SETLEASE, fcntl.F_RDLCK)
            except BlockingIOError as error:
                raise ValueError("请关闭以可写方式打开设置文件的编辑器后重试。" if ZH else
                                 "Close any editor writing to the settings file and retry.") from error
            except PermissionError as error:
                raise ValueError("权限不足。请检查设置文件的所有者和权限，修正后重试。" if ZH else
                                 "Permission denied. Check the settings file’s owner and permissions, "
                                 "correct any issues and retry.") from error
            except (AttributeError, OSError) as error:
                raise ValueError("安全保存需要支持文件租约 (F_SETLEASE)。" if ZH else
                                 "Safe saving requires file leases (F_SETLEASE).") from error
            yield file
    finally:
        signal.signal(signal.SIGIO, previous)


def remove_verified(staged, expected, candidate=None):
    # Only the exchanged entry tells us which inode we actually displaced.
    with read_lease(staged) as file:
        identity = os.fstat(file.fileno())
        if candidate is not None and not os.path.samestat(identity, candidate):
            raise ValueError(CHANGED)
        if (file.read() != expected or not os.path.samestat(identity, staged.lstat())
                or fcntl.fcntl(file, fcntl.F_GETLEASE) != fcntl.F_RDLCK):
            raise ValueError(CHANGED)
        staged.unlink()


def verify_exchange(path, staged, original, candidate, document):
    try:
        remove_verified(staged, original)
    except (OSError, ValueError):
        # Restore the displaced file only while our candidate is still live.
        # A third writer can also open or replace it during this exchange.
        if os.path.samestat(path.lstat(), candidate) and path.read_bytes() == document:
            renameat2(staged, path, RENAME_EXCHANGE)
            remove_verified(staged, document, candidate)
        raise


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
            if original is not None:
                # Fail before publishing on filesystems without lease support.
                # Release before exchange: the actual displaced inode may differ.
                with read_lease(path) as current:
                    if current.read() != original:
                        raise ValueError(CHANGED)
            renameat2(staged, path, RENAME_NOREPLACE if original is None else RENAME_EXCHANGE)
        except (OSError, ValueError):
            if staged.exists() and os.path.samestat(staged.lstat(), candidate):
                staged.unlink()
            raise

    # Close our writable descriptor before checking a rolled-back candidate.
    if original is not None:
        verify_exchange(path, staged, original, candidate, document)
    return document


def mapping(value):
    return value if isinstance(value, dict) else {}


@dataclass(frozen=True)
class Finish:
    preset: str = "original"
    appearance: str = "auto"
    custom: tuple = None

    @classmethod
    def read(cls, data):
        entry = mapping(mapping(data.get("paperFinishes")).get(data["texture"]))
        custom = entry.get("custom")
        if (isinstance(custom, list) and len(custom) == len(KNOBS)
                and all(type(v) in (int, float) and low <= v <= high and int(v) == v
                        for v, (_, low, high) in zip(custom, KNOBS))):
            custom = tuple(map(int, custom))
        else:
            custom = None
        preset = entry.get("preset")
        if not isinstance(preset, str) or preset not in PRESETS or (preset == "custom" and not custom):
            preset = "original"
        mode = entry.get("appearance")
        return cls(preset, mode if isinstance(mode, str) and mode in APPEARANCE else "auto", custom)

    @property
    def controls(self):
        return PRESETS[self.preset][1] or self.custom

    def store(self, papers, texture):
        entry = dict(mapping(papers.get(texture)), preset=self.preset, appearance=self.appearance)
        # Only confirming Custom may replace the user's last saved sliders.
        if self.preset == "custom":
            entry["custom"] = list(self.custom)
        papers[texture] = entry


@lru_cache(maxsize=1)
def renderer():
    apply = ctypes.CDLL(str(ROOT / "libsue_paper.so")).matte_apply_finish
    byte_ptr = ctypes.POINTER(ctypes.c_uint8)
    apply.argtypes = (byte_ptr, ctypes.c_size_t, ctypes.c_uint8, byte_ptr, ctypes.c_bool)
    apply.restype = ctypes.c_bool
    return apply


@lru_cache(maxsize=8)
def source(texture, tone):
    data = (TILES / f"{texture}-{tone}.bgra").read_bytes()
    if len(data) != 512 * 512 * 4 or sys.byteorder != "little":
        raise ValueError("Expected a little-endian 512 px BGRA tile")
    return data


@lru_cache(maxsize=8)
def render(texture, tone, effects, dark):
    original = effects == PRESETS["original"][1][1:]
    data = bytearray(source(texture, tone if original else "Original"))
    if not original:
        pixels = (ctypes.c_uint8 * len(data)).from_buffer(data)
        knobs = (ctypes.c_uint8 * 6)(100, *effects)
        if not renderer()(pixels, len(data), list(TONES).index(tone), knobs, dark):
            raise ValueError("Invalid paper finish")
    return cairo.ImageSurface.create_for_data(data, cairo.FORMAT_ARGB32, 512, 512)


def tile(values, finish=Finish(), system_dark=False):
    knobs = finish.controls
    dark = system_dark if finish.appearance == "auto" else finish.appearance == "dark"
    return render(values["texture"], values["tone"], knobs[1:], dark and knobs[4] > 0)


@lru_cache(maxsize=1)
def scaled_tile(surface, percent):
    if percent == 100:
        return surface
    # Cairo quantizes a repeating pattern's inverse transform. Resample one
    # period only, so even 150% (inverse 2/3) repeats at an exact pixel edge.
    size = round(512 * percent / 100)
    scaled = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size)
    context = cairo.Context(scaled)
    context.scale(size / 512, size / 512)
    context.set_source_surface(surface)
    context.get_source().set_extend(cairo.EXTEND_REPEAT)
    context.get_source().set_filter(cairo.FILTER_BILINEAR)
    context.paint()
    return scaled


SAMPLE_WIDTH, SAMPLE_HEIGHT = 112, 52


def swatch(texture, scale):
    # Crop at device resolution so each visible grain uses one source pixel.
    sample = cairo.ImageSurface(cairo.FORMAT_ARGB32, SAMPLE_WIDTH * scale, SAMPLE_HEIGHT * scale)
    context = cairo.Context(sample)
    context.set_source_rgb(244 / 255, 240 / 255, 232 / 255)
    context.paint()
    context.set_source_surface(tile(dict(texture=texture, tone="Original")))
    context.paint()
    context.paint()
    sample.set_device_scale(scale, scale)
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
        self.connect("notify::scale-factor", self.load_sample)
        self.load_sample()
        self.progress = 1
        self.tick = None
        self.connect("style-updated", self.measure)
        self.connect("unmap", self.stop)
        self.measure()

    def load_sample(self, *_):
        try:
            self.sample = swatch(self.texture, self.get_scale_factor())
        except (OSError, ValueError):
            # A damaged unselected tile should not prevent opening settings.
            self.sample = None
        self.queue_draw()

    def caption(self, width):
        layout = self.create_pango_layout(self.title)
        layout.set_width(width * Pango.SCALE)
        layout.set_alignment(Pango.Alignment.CENTER)
        layout.set_wrap(Pango.WrapMode.WORD_CHAR)
        return layout

    def measure(self, *_):
        width = SAMPLE_WIDTH + 4
        height = self.caption(width).get_pixel_size()[1]
        self.set_size_request(width + 12, SAMPLE_HEIGHT + 20 + height)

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
        hover = state & Gtk.StateFlags.PRELIGHT
        pressed = state & Gtk.StateFlags.ACTIVE
        tint = 0.22 if pressed else 0.14 if hover else 0.10 if selected else 0
        rounded_rect(context, 1, 1, width - 2, height - 2, 10)
        context.set_source_rgba(*ink, tint * alpha)
        context.fill_preserve()
        context.set_source_rgba(*ink, alpha if selected else 0.55 if hover else 0)
        context.set_line_width(2 if selected else 1)
        context.stroke()
        if self.has_visible_focus():
            Gtk.render_focus(self.get_style_context(), context, 4, 4, width - 8, height - 8)

        p = self.progress if selected else 1
        lift = math.sin(math.pi * min(1, p / 0.78)) ** 2
        x, y = (width - SAMPLE_WIDTH) // 2, 8
        context.save()
        context.translate(x + SAMPLE_WIDTH / 2, y + SAMPLE_HEIGHT / 2 - 3 * lift)
        context.rotate(-0.06 * lift)
        context.translate(-SAMPLE_WIDTH / 2, -SAMPLE_HEIGHT / 2)
        rounded_rect(context, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT, 6)
        context.clip_preserve()
        if self.sample is not None:
            context.set_source_surface(self.sample)
            context.get_source().set_extend(cairo.EXTEND_PAD)
            context.paint_with_alpha(alpha)
        context.set_source_rgba(0, 0, 0, 0.20)
        context.set_line_width(1)
        context.stroke()
        context.restore()

        layout = self.caption(width - 12)
        top = y + SAMPLE_HEIGHT
        context.move_to(6, top + (height - top - layout.get_pixel_size()[1]) // 2 - 1)
        context.set_source_rgba(*(ink if selected else text), alpha)
        PangoCairo.show_layout(context, layout)
        if selected and p > 0.32:
            down = min(1, (p - 0.32) / 0.2)
            up = max(0, (p - 0.52) / 0.48)
            cx, cy = x + SAMPLE_WIDTH - 15, y + 15
            context.new_sub_path()
            context.arc(cx, cy, 10, 0, 2 * math.pi)
            context.set_source_rgba(*ink, alpha)
            context.fill_preserve()
            contrast = 0.12 if sum(ink) > 1.5 else 1
            context.set_source_rgba(contrast, contrast, contrast, alpha)
            context.set_line_width(1.5)
            context.stroke()
            context.move_to(cx - 5, cy)
            context.rel_line_to(4 * down, 4 * down)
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
        self.drafts = {}
        self.preview_id = None
        self.dark = False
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
        self.update_tile()

    def do_activate(self):
        if self.panel:
            self.panel.present()
            return
        self.panel = Gtk.ApplicationWindow(application=self, title="MattePulp")
        self.panel.set_icon_from_file(str(ROOT / "app-icon.png"))
        self.panel.connect("destroy", self.close_panel)
        # Request four columns by default, but allow scrolling when the
        # monitor is narrower than the labels at the user's text scale.
        scroll = Gtk.ScrolledWindow(propagate_natural_width=True, propagate_natural_height=True)
        root = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        self.panel.add(root)
        scroll.set_vexpand(True)
        root.add(scroll)
        self.panel.connect("key-press-event", self.key_press)
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10, margin=18)
        scroll.add(box)
        self.enabled = Gtk.CheckButton(label="启用屏幕纸纹" if ZH else "Enable paper overlay")
        box.add(self.enabled)
        self.pause_controls = Gtk.Stack()
        self.durations = Gtk.Box(spacing=8, homogeneous=True)
        for minutes in (5, 15):
            title = f"暂停 {minutes} 分钟" if ZH else f"Pause {minutes} minutes"
            button = Gtk.Button(label=title)
            button.get_child().set_line_wrap(True)
            button.get_child().set_justify(Gtk.Justification.CENTER)
            button.connect("clicked", self.pause, minutes * 60)
            self.durations.add(button)
        self.resume = Gtk.Button()
        self.resume.connect("clicked", self.end_pause)
        self.pause_controls.add_named(self.durations, "durations")
        self.pause_controls.add_named(self.resume, "resume")
        box.add(self.pause_controls)
        root.add(Gtk.Separator())
        self.hint = Gtk.Label(label=("质感调整可即时预览，点击「保存质感」保留更改。" if ZH else
                                     "Finish changes are previews until you save."),
                              wrap=True, xalign=0)
        self.notice = Gtk.Label(wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR, max_width_chars=54, xalign=0)
        self.notice.set_selectable(True)
        # Long recovery paths must not push the retry button off screen.
        self.notice_scroll = Gtk.ScrolledWindow(propagate_natural_height=True, max_content_height=116,
                                                hscrollbar_policy=Gtk.PolicyType.NEVER)
        status = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        for message in (self.hint, self.notice):
            message.set_no_show_all(True)
            status.pack_start(message, True, True, 0)
        self.notice_scroll.add(status)
        self.panel.connect("focus-in-event", self.refresh_notice)
        self.retry = Gtk.Button(label=label("Retry 重试"))
        self.retry.connect("clicked", self.retry_settings)
        self.unsupported = Gtk.Label(wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR, max_width_chars=36, xalign=0)
        for widget in (self.notice_scroll, self.retry, self.unsupported):
            widget.set_no_show_all(widget is not self.notice_scroll)
            widget.set_margin_start(18)
            widget.set_margin_end(18)
            widget.set_margin_bottom(8)
            root.add(widget)
        self.enabled.connect("toggled", self.changed)
        heading = Gtk.Box(spacing=8, margin_top=4)
        heading.add(Gtk.Label(label="<b>" + label("Paper 纸张") + "</b>", use_markup=True))
        auto = Gtk.Label(label=("纸张、色调和强度自动保存" if ZH else
                                "Paper, tone and intensity save automatically"), wrap=True, xalign=1)
        heading.pack_end(auto, False, False, 0)
        box.add(heading)
        self.grid = Gtk.Grid(column_homogeneous=True, row_homogeneous=True,
                             column_spacing=8, row_spacing=8)
        box.add(self.grid)
        self.papers = {}
        for index, texture in enumerate(PAPERS):
            button = PaperButton(texture, next(iter(self.papers.values()), None))
            button.set_hexpand(True)
            self.grid.attach(button, index % 4, index // 4, 1, 1)
            self.papers[texture] = button
        for button in self.papers.values():
            button.connect("toggled", self.changed)
        self.columns = 4
        scroll.connect("size-allocate", self.fit_papers)
        labels = Gtk.SizeGroup(mode=Gtk.SizeGroupMode.HORIZONTAL)
        self.tone = self.combo(box, "Tone 色调", TONES, self.changed, labels)
        self.slider = self.scale(box, "Intensity 强度", 0, 100, self.changed, labels)
        box.add(Gtk.Separator())
        self.finish = self.combo(box, "Finish preview 质感预览", {k: v[0] for k, v in PRESETS.items()},
                                 self.edit_finish, labels)
        self.advanced = Gtk.Expander(label=label("Advanced 高级调节"))
        details = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6, margin_top=8)
        self.advanced.add(details)
        box.add(self.advanced)
        labels = Gtk.SizeGroup(mode=Gtk.SizeGroupMode.HORIZONTAL)
        self.appearance = self.combo(details, "Background 底色", APPEARANCE, self.edit_finish, labels)
        self.knobs = [self.scale(details, *knob, self.edit_finish, labels) for knob in KNOBS]
        # Reveal the sliders on expansion, without pinning the scroll position
        # while the user edits them or scrolls back up to choose another paper.
        self.reveal_pending = False
        self.advanced.connect("notify::expanded", self.expansion_changed)
        scroll.get_vadjustment().connect("changed", self.reveal_details)
        self.actions = Gtk.Box(spacing=8, margin_start=18, margin_end=18, margin_bottom=14)
        self.reset = Gtk.Button(label=label("Restore original 恢复原版"))
        self.reset.set_tooltip_text(label("Reset this paper’s finish 恢复当前纸张的原版质感"))
        self.reset.connect("clicked", self.edit_finish)
        self.cancel = Gtk.Button(label=label("Cancel 取消"))
        self.cancel.connect("clicked", self.cancel_edits)
        self.confirm = Gtk.Button(label=label("Save finishes 保存质感"))
        self.confirm.get_style_context().add_class("suggested-action")
        self.confirm.connect("clicked", self.save_finishes)
        for button in (self.reset, self.cancel, self.confirm):
            button.get_child().set_line_wrap(True)
            button.get_child().set_justify(Gtk.Justification.CENTER)
        self.actions.add(self.reset)
        self.actions.pack_end(self.confirm, False, False, 0)
        self.actions.pack_end(self.cancel, False, False, 0)
        root.add(self.actions)
        self.panel.connect("style-updated", self.theme_changed)
        self.sync_controls()
        self.settings_notice()
        self.panel.show_all()
        screen = self.panel.get_screen()
        self.screen_handlers = [screen.connect(signal, self.rebuild)
                                for signal in ("monitors-changed", "composited-changed")]
        self.rebuild(screen)

    def fit_papers(self, scroll, allocation):
        width = max(button.get_preferred_width()[0] for button in self.papers.values())
        box = self.grid.get_parent()
        available = allocation.width - box.get_margin_start() - box.get_margin_end()
        gap = self.grid.get_column_spacing()
        columns = next(n for n in (4, 2, 1) if n == 1 or available >= n * width + (n - 1) * gap)
        if columns != self.columns:
            self.columns = columns
            for index, button in enumerate(self.papers.values()):
                self.grid.child_set_property(button, "left-attach", index % columns)
                self.grid.child_set_property(button, "top-attach", index // columns)

    @staticmethod
    def combo(box, title, items, callback, group):
        row = Gtk.Box(spacing=8)
        caption = Gtk.Label(label=label(title), xalign=0)
        group.add_widget(caption)
        row.add(caption)
        combo = Gtk.ComboBoxText(hexpand=True)
        combo.get_accessible().set_name(label(title))
        for item, name in items.items():
            combo.append(item, label(name))
        combo.connect("changed", callback)
        row.add(combo)
        box.add(row)
        return combo

    @staticmethod
    def scale(box, title, low, high, callback, group):
        row = Gtk.Box(spacing=8)
        caption = Gtk.Label(label=label(title), xalign=0)
        group.add_widget(caption)
        row.add(caption)
        slider = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, low, high, 1)
        slider.get_accessible().set_name(label(title))
        slider.set_size_request(120, -1)
        slider.set_hexpand(True)
        slider.set_digits(0)
        slider.set_draw_value(False)
        slider.set_round_digits(0)
        value = Gtk.Label(xalign=1, width_chars=4)
        value.get_style_context().add_class("monospace")

        def display(scale):
            value.set_text(f"{round(scale.get_value())}%")

        display(slider)
        slider.connect("value-changed", display)
        slider.connect("value-changed", callback)
        row.add(slider)
        row.add(value)
        box.add(row)
        return slider

    def expansion_changed(self, expander, _):
        self.reveal_pending = expander.get_expanded()

    def reveal_details(self, adjustment):
        if self.reveal_pending:
            self.reveal_pending = False
            adjustment.set_value(adjustment.get_upper() - adjustment.get_page_size())

    def theme_changed(self, panel):
        found, bg = panel.get_style_context().lookup_color("theme_bg_color")
        dark = (bg.red + bg.green + bg.blue < 1.5 if found else
                panel.get_settings().props.gtk_application_prefer_dark_theme)
        if self.dark != dark:
            self.dark = dark
            if self.current().appearance == "auto" and self.current().controls[4]:
                self.queue_preview()

    def current(self):
        return self.drafts.get(self.settings["texture"]) or Finish.read(self.settings)

    def edit_finish(self, widget):
        if self.syncing or self.unreadable:
            return
        finish = self.current()
        saved = Finish.read(self.settings)
        if widget is self.reset:
            finish = Finish(custom=saved.custom)
        elif widget is self.finish:
            preset = widget.get_active_id()
            if preset == "custom" and not finish.custom:
                finish = replace(finish, custom=finish.controls)
            finish = replace(finish, preset=preset)
        elif widget is self.appearance:
            finish = replace(finish, appearance=widget.get_active_id())
        else:
            finish = replace(finish, preset="custom",
                             custom=tuple(round(k.get_value()) for k in self.knobs))
        texture = self.settings["texture"]
        if finish == saved:
            self.drafts.pop(texture, None)
        else:
            self.drafts[texture] = finish
        self.pending = None
        self.sync_controls()
        self.settings_notice()
        self.queue_preview()

    def key_press(self, _, event):
        if event.keyval == Gdk.KEY_Escape and (self.drafts or self.pending):
            self.cancel_edits()
            return True
        return False

    def cancel_edits(self, *_):
        self.pending = None
        self.drafts.clear()
        self.update_tile()
        self.sync_controls()
        self.settings_notice()
        self.refresh()

    def save_finishes(self, _):
        # A failed save rolls previews back, but retry still covers this set.
        self.saving_papers = tuple(self.drafts)
        papers = dict(mapping(self.settings.get("paperFinishes")))
        for texture, finish in self.drafts.items():
            finish.store(papers, texture)
        self.apply_settings(dict(self.settings, paperFinishes=papers), saving_finishes=True)

    def queue_preview(self):
        if self.preview_id is None:
            self.preview_id = GLib.timeout_add(16, self.preview)

    def stop_preview(self):
        if self.preview_id is not None:
            GLib.source_remove(self.preview_id)
            self.preview_id = None

    def preview(self):
        self.preview_id = None
        try:
            self.update_tile()
        except (OSError, ValueError, AttributeError) as error:
            self.cancel_edits()
            self.settings_notice(error)
        else:
            self.refresh()
        return False

    def update_tile(self):
        self.stop_preview()
        finish = self.current()
        self.surface = tile(self.settings, finish, self.dark)
        self.scale_percent = finish.controls[0]

    def settings_notice(self, error=None, saved=False):
        if self.unreadable:
            text = "无法读取设置，请检查权限后重试。" if ZH else "Cannot read settings. Check permissions and retry."
        elif error:
            text = f"保存失败。{error}" if ZH else f"Could not save. {error}"
        elif self.repaired:
            fields = ", ".join(self.repaired)
            text = (f"设置项 {fields} 无效，暂用默认值。首次保存时会备份原文件（.bak）。" if ZH else
                    f"Using defaults for invalid fields ({fields}). The first save backs up the original (.bak).")
        elif self.damaged:
            text = ("设置损坏，暂用默认值。首次保存时会备份原文件（.bak）。" if ZH else
                    "Invalid settings. Using defaults. The first save backs up the original (.bak).")
        elif saved:
            text = "质感已保存" if ZH else "Paper finishes saved"
        else:
            text = ""
        retrying = self.pending and self.pending[1]
        papers = self.saving_papers if retrying else self.drafts
        if papers:
            names = [button.title for key, button in self.papers.items() if key in papers]
            if ZH:
                action = "重试或取消" if retrying else "保存或取消"
                scope = f"{action}以下 {len(names)} 款纸张的质感草稿：" + "、".join(names)
            else:
                action = "Retry" if retrying else "Save"
                scope = f"{action} or cancel the finish draft for {names[0]}."
                if len(names) > 1:
                    scope = f"{action} or cancel all finish drafts ({len(names)}): " + ", ".join(names)
            text = "\n".join(filter(None, (text, scope)))
        self.status_text = text
        self.refresh_notice()
        self.retry.set_visible(self.unreadable or self.pending is not None)

    def refresh_notice(self, *_):
        # Recovery files outlive a pending edit and even the process. Recheck
        # when returning from the file manager, including after a manual move.
        text = self.status_text
        conflicts = sorted(self.path.parent.glob(self.path.name + ".*.conflict"))
        if conflicts:
            hint = "请检查保留的恢复文件：" if ZH else "Review retained recovery files:"
            text = "\n".join(filter(None, [text, hint, *map(str, conflicts)]))
        if text != self.notice.get_text():
            self.notice.set_text(text)
            self.notice_scroll.get_vadjustment().set_value(0)
        self.hint.set_visible(not text)
        self.notice.set_visible(bool(text))

    def sync_controls(self):
        self.syncing = True
        try:
            finish = self.current()
            self.finish.set_active_id(finish.preset)
            self.appearance.set_active_id(finish.appearance)
            for knob, value in zip(self.knobs, finish.controls):
                knob.set_value(value)
            self.cancel.set_sensitive(bool(self.drafts or self.pending))
            self.confirm.set_sensitive(bool(self.drafts))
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
            self.apply_settings(*self.pending)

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

    def apply_settings(self, candidate, saving_finishes=False):
        texture = candidate["texture"]
        paper_changed = texture != self.settings["texture"]
        finish = Finish.read(candidate) if saving_finishes else self.drafts.get(texture) or Finish.read(candidate)
        try:
            surface = tile(candidate, finish, self.dark)
            self.original = save(self.path, candidate, self.original, self.damaged)
        except (OSError, ValueError, RecursionError, AttributeError) as error:
            self.pending = candidate, saving_finishes
            if saving_finishes:
                self.drafts.clear()
                self.update_tile()
            self.settings_notice(error)
            self.sync_controls()
            self.refresh()
            return
        self.stop_preview()
        self.pending = None
        self.damaged = False
        self.repaired = []
        if saving_finishes:
            self.drafts.clear()
        self.settings, self.surface = candidate, surface
        self.scale_percent = finish.controls[0]
        self.settings_notice(saved=saving_finishes)
        self.sync_controls()
        self.refresh()
        if paper_changed:
            self.papers[texture].animate()

    def close_panel(self, panel):
        self.stop_preview()
        self.drafts.clear()
        self.pending = None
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
        for widget in [self.enabled, self.pause_controls, self.slider, self.grid, self.tone,
                       self.finish, self.advanced, self.actions]:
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
        paper = cairo.SurfacePattern(scaled_tile(self.surface, self.scale_percent))
        paper.set_extend(cairo.EXTEND_REPEAT)
        paper.set_filter(cairo.FILTER_NEAREST)
        scale = layer.get_scale_factor()
        paper.set_matrix(cairo.Matrix(xx=scale, yy=scale))
        context.set_source(paper)
        context.paint_with_alpha(self.settings["intensity"] / BASE_INTENSITY)
        return True


if __name__ == "__main__":
    sys.exit(Paper().run(sys.argv))
