"""Run under Xvfb with Debian's python3-xlib, python3-gi and gir1.2-adw-1."""

import json
import subprocess
import sys
from pathlib import Path
from select import select

from Xlib import X, Xatom, display

helper = Path(__file__).resolve().parents[2] / "src/main/windows/linux-desktop.py"
command = [sys.executable, "-I", "-B", str(helper)]


def check_blur():
    connection = display.Display()
    try:
        window = connection.screen().root.create_window(0, 0, 100, 100, 0, X.CopyFromParent)
        atom = connection.intern_atom("_KDE_NET_WM_BLUR_BEHIND_REGION")
        connection.sync()
        for value in ("on", "off"):
            subprocess.run([*command, "blur", str(window.id), value], check=True, timeout=5)
            hint = window.get_full_property(atom, Xatom.CARDINAL)
            if value == "on":
                assert hint.format == 32 and len(hint.value) == 0
            else:
                assert hint is None
    finally:
        connection.close()


def check_adwaita():
    with subprocess.Popen([*command, "style"], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
        try:
            assert select([child.stdout], [], [], 10)[0]
            style = json.loads(child.stdout.readline())
            assert isinstance(style["highContrast"], bool)
            assert style["dark"] is None or isinstance(style["dark"], bool)
            assert isinstance(style["accent"], str)
            child.stdin.close()
            assert child.wait(timeout=5) == 0
        finally:
            if child.poll() is None:
                child.kill()


check_blur()
check_adwaita()
