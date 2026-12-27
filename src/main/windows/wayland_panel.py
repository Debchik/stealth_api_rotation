"""Private Wayland endpoint for the packaged Artёmio browser process only.

Electron does not expose a native wl_surface. Keep its display connection and
file descriptors intact and submit panel-only state at wl_surface.commit.
All other windows use the application's original requests unchanged.
"""
import array
import json
import os
import secrets
import select
import socket
import struct
import subprocess
import sys
import tempfile
import threading
from pathlib import Path


def uint(data, offset=0):
    return struct.unpack_from("=I", data, offset)[0]


def string(data, offset):
    length = uint(data, offset)
    return data[offset + 4:offset + 3 + length], offset + 4 + ((length + 3) & ~3)


def packet(obj, method, *args):
    body = b""
    for arg in args:
        if isinstance(arg, bytes):
            body += struct.pack("=I", len(arg) + 1) + arg + bytes(4 - len(arg) % 4)
        else:
            body += struct.pack("=I", arg)
    return struct.pack("=II", obj, ((8 + len(body)) << 16) | method) + body


KDE_BLUR = b"org_kde_kwin_blur_manager"


class Panel:
    def __init__(self, marker, settings):
        self.marker = marker
        self.settings = settings
        self.objects = {1: ("display", None)}
        self.free = []
        self.pending = set()
        self.manager = self.blur = self.global_id = self.compositor = None
        self.surface = self.region = None

    def process(self, event, msg):
        obj = uint(msg)
        op = uint(msg, 4) & 65535
        kind, parent = self.objects.get(obj, (None, None))
        if event:
            if kind == "registry" and op == 0 and string(msg, 12)[0] == KDE_BLUR:
                self.global_id = (obj, uint(msg, 8))
            elif kind == "registry" and op == 1 and self.global_id == (obj, uint(msg, 8)):
                self.global_id = None
            elif kind == "display" and op == 1:
                key = uint(msg, 8)
                gone = self.objects.pop(key, (None, None))[0]
                # Reserve only retired sync or frame callbacks. Until delete_id reaches
                # libwayland, it cannot allocate these IDs again. Never invent
                # a high ID or collide with the application's next allocation.
                if key in self.pending or (gone == "callback" and
                        len(self.free) + len(self.pending) + bool(self.blur) + bool(self.manager) < 3):
                    self.pending.discard(key)
                    self.free.append(key)
                    return b""
            return msg
        if kind == "display" and op in (0, 1):
            self.objects[uint(msg, 8)] = ("registry" if op else "callback", None)
        elif kind == "registry" and op == 0:
            interface, offset = string(msg, 12)
            key = uint(msg, offset + 4)
            if interface == b"xdg_wm_base":
                self.objects[key] = ("wm", None)
            elif interface == b"wl_compositor":
                self.compositor = key
        elif obj == self.compositor and op == 0:
            self.objects[uint(msg, 8)] = ("surface", None)
        elif kind == "surface" and op == 3:
            self.objects[uint(msg, 8)] = ("callback", None)
        elif kind == "wm" and op == 2:
            self.objects[uint(msg, 8)] = ("xdg", uint(msg, 12))
        elif kind == "xdg" and op == 1:
            self.objects[uint(msg, 8)] = ("top", parent)
        elif kind == "top" and op == 2 and string(msg, 8)[0] == self.marker:
            self.surface = parent
            return b""
        elif obj == self.surface:
            if op == 0:
                end = self.disable()
                self.surface = self.region = None
                return end + msg
            if op == 5 and self.region is not None:
                self.region = None  # The client just replaced the input mask.
            if op == 6:
                return self.commit() + msg
        return msg

    def release(self, key, opcode):
        self.pending.add(key)
        return packet(key, opcode)

    def disable(self):
        if not self.blur:
            return b""
        blur, self.blur = self.blur, None
        return packet(self.manager, 1, self.surface) + self.release(blur, 2)

    def commit(self):
        out = b""
        blur, holes = self.settings()
        if not blur:
            out += self.disable()
        elif not self.blur and self.free:
            if not self.manager and self.global_id and self.global_id[0] in self.objects:
                registry, name = self.global_id
                self.manager = self.free.pop()
                out += packet(registry, 0, name, KDE_BLUR, 1, self.manager)
            if self.manager and self.free:
                self.blur = self.free.pop()
                out += packet(self.manager, 0, self.blur, self.surface)
                out += packet(self.blur, 1, 0) + packet(self.blur, 0)
        if holes != self.region:
            if holes is None:
                out += packet(self.surface, 5, 0)
                self.region = None
            elif self.free and self.compositor:
                region = self.free.pop()
                out += packet(self.compositor, 1, region)
                out += packet(region, 1, 0, 0, 100000, 100000)
                for rect in holes:
                    out += packet(region, 2, *rect)
                out += packet(self.surface, 5, region) + self.release(region, 0)
                self.region = holes
        return out


class Channel:
    def __init__(self):
        self.buffer = bytearray()
        self.data = bytearray()
        self.rights = array.array("i")

    def close(self):
        for fd in self.rights:
            os.close(fd)
        self.rights = array.array("i")

    def read(self, sock, panel, event):
        data, flags, status, _ = sock.recvmsg(65536, socket.CMSG_SPACE(253 * self.rights.itemsize))
        for level, kind, value in flags:
            if (level, kind) == (socket.SOL_SOCKET, socket.SCM_RIGHTS):
                self.rights.frombytes(value)
        if not data or status & socket.MSG_CTRUNC:
            raise EOFError
        self.buffer.extend(data)
        offset = 0
        while len(self.buffer) - offset >= 8:
            size = uint(self.buffer, offset + 4) >> 16
            if size < 8 or size % 4:
                raise ValueError
            if len(self.buffer) - offset < size:
                break
            self.data.extend(panel.process(event, bytes(self.buffer[offset:offset + size])))
            offset += size
        del self.buffer[:offset]

    def write(self, sock):
        ancillary = [(socket.SOL_SOCKET, socket.SCM_RIGHTS, self.rights)] if self.rights else []
        sent = sock.sendmsg([self.data], ancillary)
        self.close()
        del self.data[:sent]


def display(client, original, panel):
    with client, socket.socket(socket.AF_UNIX) as server:
        server.connect(original)
        client.setblocking(False)
        server.setblocking(False)
        routes = [(client, server, Channel()), (server, client, Channel())]
        try:
            while True:
                read, write, _ = select.select(
                    [src for src, _, ch in routes if len(ch.data) < 262144 and len(ch.rights) < 28],
                    [dst for _, dst, ch in routes if ch.data], [])
                for src, dst, channel in routes:
                    try:
                        if dst in write:
                            channel.write(dst)
                        if src in read:
                            channel.read(src, panel, src is server)
                    except BlockingIOError:
                        continue
        except (OSError, EOFError, ValueError, struct.error):
            return
        finally:
            for _, _, channel in routes:
                channel.close()


def launch():
    folder = Path(__file__).resolve().parents[5]
    binary = str(folder / "artemio")
    args = [binary, "--ozone-platform=wayland", *sys.argv[1:]]
    if (not os.getenv("WAYLAND_DISPLAY") or not os.getenv("XDG_RUNTIME_DIR")
            or os.getenv("WAYLAND_SOCKET") or "--ozone-platform=x11" in sys.argv):
        os.execv(binary, [binary, *sys.argv[1:]])
    display_name = os.environ["WAYLAND_DISPLAY"]
    runtime = os.environ["XDG_RUNTIME_DIR"]
    original = os.path.join(runtime, display_name)
    marker = secrets.token_hex(16)
    state = (False, None)

    def current_settings():
        return state

    with tempfile.TemporaryDirectory(dir=runtime, prefix="artemio-") as root, \
            socket.socket(socket.AF_UNIX) as screen, socket.socket(socket.AF_UNIX) as control:
        for sock, name in [(screen, "display"), (control, "control")]:
            sock.bind(os.path.join(root, name))
            sock.listen()
        env = dict(os.environ, WAYLAND_DISPLAY=os.path.join(root, "display"),
                   ARTEMIO_WL_ORIGINAL=display_name, ARTEMIO_WL_PANEL=marker)
        with subprocess.Popen(args, env=env) as app:
            while app.poll() is None:
                for listener in select.select([screen, control], [], [], .25)[0]:
                    conn, _ = listener.accept()
                    pid, uid, _ = struct.unpack("3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
                    if pid != app.pid or uid != os.getuid():
                        conn.close()
                    elif listener is screen:
                        panel = Panel(marker.encode(), current_settings)
                        threading.Thread(target=display, args=(conn, original, panel), daemon=True).start()
                    else:
                        with conn:
                            conn.settimeout(.5)
                            try:
                                with conn.makefile("rb") as stream:
                                    update = json.loads(stream.readline(8192))
                                state = (update["blur"], update["holes"])
                                conn.sendall(b"ok")
                            except (OSError, KeyError, ValueError):
                                pass
            return app.returncode


if __name__ == "__main__":
    sys.exit(launch())
