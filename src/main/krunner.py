"""Expose KDE's runner interface while Artёmio is running. No access to history files."""

import json
import os
import re
import sys

from gi.repository import Gio, GLib

INTERFACE = """
<node>
  <interface name="org.kde.krunner1">
    <method name="Actions"><arg type="a(sss)" direction="out"/></method>
    <method name="Match">
      <arg type="s" direction="in"/>
      <arg type="a(sssida{sv})" direction="out"/>
    </method>
    <method name="Run"><arg type="s" direction="in"/><arg type="s" direction="in"/></method>
  </interface>
</node>
"""


def serve():
    loop = GLib.MainLoop()
    connection = Gio.bus_get_sync(Gio.BusType.SESSION)
    pending = {}
    sequence = 0
    buffer = bytearray()

    def reply(key, rows):
        call = pending.pop(key, None)
        if call:
            matches = [(token, title, "local.artemio", 70, 1.0 - i * 0.05, {}) for i, (token, title) in enumerate(rows)]
            call.return_value(GLib.Variant("(a(sssida{sv}))", (matches,)))
        return False

    def receive(fd, _condition):
        data = os.read(fd, 8192)
        if not data:
            loop.quit()
            return False
        buffer.extend(data)
        while b"\n" in buffer:
            end = buffer.index(b"\n")
            frame = json.loads(buffer[:end])
            del buffer[:end + 1]
            reply(frame["id"], frame["rows"])
        return True

    def dispatch(_bus, _sender, _path, _interface, method, params, call):
        nonlocal sequence
        if method == "Actions":
            call.return_value(GLib.Variant("(a(sss))", ([],)))
        elif method == "Match":
            query = params.unpack()[0].strip()
            if len(pending) >= 8 or not re.fullmatch(r"artemio\s+.{2,160}", query, re.IGNORECASE):
                call.return_value(GLib.Variant("(a(sssida{sv}))", ([],)))
                return
            sequence += 1
            pending[sequence] = call
            print(json.dumps({"id": sequence, "query": query}), flush=True)
            GLib.timeout_add(2000, reply, sequence, [])
        elif method == "Run":
            token, action = params.unpack()
            if not action and re.fullmatch("[a-f0-9-]{36}", token):
                print(json.dumps({"open": token}), flush=True)
            call.return_value(None)

    info = Gio.DBusNodeInfo.new_for_xml(INTERFACE)
    connection.register_object("/runner", info.interfaces[0], dispatch, None, None)
    Gio.bus_own_name_on_connection(connection, "local.artemio.Runner", Gio.BusNameOwnerFlags.DO_NOT_QUEUE,
                                   None, lambda *_args: loop.quit())
    GLib.io_add_watch(sys.stdin.fileno(), GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP, receive)
    loop.run()


if __name__ == "__main__":
    serve()
