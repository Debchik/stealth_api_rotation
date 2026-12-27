"""Run inside dbus-run-session. Simulate KRunner on a private session bus."""

import json
import subprocess
import sys
import threading
from pathlib import Path
from select import select

from gi.repository import Gio, GLib

service = "local.artemio.Runner"
interface = "org.kde.krunner1"
connection = Gio.bus_get_sync(Gio.BusType.SESSION)
helper = Path(__file__).resolve().parents[2] / "src/main/krunner.py"
token = "0b777c4a-28ff-48ba-8e65-15cb491989b7"


def call(method, params, signature):
    return connection.call_sync(service, "/runner", interface, method, params, GLib.VariantType.new(signature),
                                Gio.DBusCallFlags.NONE, 4000, None).unpack()


def respond(child):
    assert select([child.stdout], [], [], 4)[0]
    frame = json.loads(child.stdout.readline())
    assert frame["query"] == "artemio проект"
    data = {"id": frame["id"], "rows": [[token, "Artёmio · Проект"]]}
    child.stdin.write((json.dumps(data) + "\n").encode())
    child.stdin.flush()


with subprocess.Popen([sys.executable, "-I", "-B", str(helper)], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as runner:
    try:
        subprocess.run(["gdbus", "wait", "--session", "--timeout", "6", service], check=True, timeout=8)
        assert call("Actions", None, "(a(sss))") == ([],)
        assert call("Match", GLib.Variant("(s)", ("unrelated",)), "(a(sssida{sv}))") == ([],)
        worker = threading.Thread(target=respond, args=(runner,))
        worker.start()
        matches, = call("Match", GLib.Variant("(s)", ("artemio проект",)), "(a(sssida{sv}))")
        worker.join()
        assert matches == [(token, "Artёmio · Проект", "local.artemio", 70, 1.0, {})]
        call("Run", GLib.Variant("(ss)", (token, "")), "()")
        assert select([runner.stdout], [], [], 4)[0]
        assert json.loads(runner.stdout.readline()) == {"open": token}
        runner.stdin.close()
        assert runner.wait(timeout=5) == 0
    finally:
        if runner.poll() is None:
            runner.kill()
