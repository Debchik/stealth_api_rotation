"""Keep GTK 4 and its event loop separate from Electron's GTK runtime."""

import json
import sys


def blur(xid, enabled):
    from Xlib import Xatom, display

    connection = display.Display()
    try:
        window = connection.create_resource_object("window", xid)
        atom = connection.intern_atom("_KDE_NET_WM_BLUR_BEHIND_REGION")
        if enabled:
            # Empty CARDINAL means the whole surface, including after a resize.
            window.change_property(atom, Xatom.CARDINAL, 32, [])
        else:
            window.delete_property(atom)
        connection.sync()
    finally:
        connection.close()


def watch_style():
    import gi

    gi.require_version("Adw", "1")
    from gi.repository import Adw, GLib

    Adw.init()
    style = Adw.StyleManager.get_default()
    loop = GLib.MainLoop()

    def publish(*_args):
        accent = ""
        if hasattr(style, "get_accent_color_rgba") and style.get_system_supports_accent_colors():
            rgba = style.get_accent_color_rgba()
            accent = "#" + "".join(f"{round(c * 255):02x}" for c in (rgba.red, rgba.green, rgba.blue))
        print(json.dumps({
            "dark": style.get_dark() if style.get_system_supports_color_schemes() else None,
            "highContrast": style.get_high_contrast(),
            "accent": accent,
        }), flush=True)

    for name in ("dark", "high-contrast", "system-supports-color-schemes",
                 "accent-color-rgba", "system-supports-accent-colors"):
        if style.find_property(name):
            style.connect("notify::" + name, publish)
    # A closed parent pipe also covers abnormal shutdown of the main process.
    GLib.io_add_watch(sys.stdin, GLib.IO_HUP | GLib.IO_ERR, lambda *_: loop.quit())
    publish()
    loop.run()


if __name__ == "__main__":
    if sys.argv[1:] == ["style"]:
        watch_style()
    elif len(sys.argv) == 4 and sys.argv[1] == "blur" and sys.argv[3] in ("on", "off"):
        blur(int(sys.argv[2]), sys.argv[3] == "on")
    else:
        sys.exit(2)
