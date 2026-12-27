"""Exercise the application Wayland adapter without a desktop session."""
import array
import os
import socket
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src/main/windows"))
from wayland_panel import KDE_BLUR, Channel, Panel, packet


class ProtocolTest(unittest.TestCase):
    def setUp(self):
        self.settings = (True, [[20, 40, 100, 60]])
        self.panel = Panel(b"marker", lambda: self.settings)
        self.request(packet(1, 1, 2))
        self.request(packet(2, 0, 3, b"wl_compositor", 4, 3))
        self.request(packet(2, 0, 4, b"xdg_wm_base", 2, 4))
        for key in (5, 6, 7):
            self.request(packet(1, 0, key))
            self.event(packet(key, 0, 123))
            self.assertEqual(self.panel.process(True, packet(1, 1, key)), b"")
        self.request(packet(3, 0, 8))
        self.request(packet(4, 2, 9, 8))
        self.request(packet(9, 1, 10))
        self.request(packet(10, 2, b"ordinary"))
        self.request(packet(8, 6))
        self.assertEqual(self.panel.process(False, packet(10, 2, b"marker")), b"")

    def request(self, data):
        self.assertEqual(self.panel.process(False, data), data)

    def event(self, data):
        self.assertEqual(self.panel.process(True, data), data)

    def test_blur_and_region(self):
        self.event(packet(2, 0, 41, KDE_BLUR, 1))
        expected = packet(2, 0, 41, KDE_BLUR, 1, 7) + packet(7, 0, 6, 8)
        expected += packet(6, 1, 0) + packet(6, 0)
        expected += packet(3, 1, 5) + packet(5, 1, 0, 0, 100000, 100000)
        expected += packet(5, 2, 20, 40, 100, 60) + packet(8, 5, 5) + packet(5, 0)
        self.assertEqual(self.panel.process(False, packet(8, 6)), expected + packet(8, 6))
        self.request(packet(8, 6))
        self.assertEqual(self.panel.process(True, packet(1, 1, 5)), b"")
        self.settings = (False, None)
        self.assertEqual(self.panel.process(False, packet(8, 6)),
                         packet(7, 1, 8) + packet(6, 2) + packet(8, 5, 0) + packet(8, 6))
        self.assertEqual(self.panel.process(True, packet(1, 1, 6)), b"")
        self.request(packet(8, 0))

    def test_without_kde(self):
        self.settings = (True, None)
        self.request(packet(8, 6))
        self.request(packet(8, 0))

    def test_fragmented_header_and_fd(self):
        channel = Channel()
        source, client = socket.socketpair()
        server, target = socket.socketpair()
        data = packet(11, 0, 12, 4)
        with source, client, server, target, open(os.devnull, 'rb') as file:
            source.sendall(data[:6])
            channel.read(client, self.panel, False)
            self.assertEqual(channel.data, b'')
            source.sendmsg([data[6:]], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array('i', [file.fileno()]))])
            channel.read(client, self.panel, False)
            channel.write(server)
            body, ancillary, _, _ = target.recvmsg(1024, 1024)
            self.assertEqual(body, data)
            fd = array.array('i', ancillary[0][2])[0]
            os.close(fd)
            self.assertEqual(len(channel.rights), 0)


if __name__ == '__main__':
    unittest.main()
