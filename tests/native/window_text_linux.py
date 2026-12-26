"""Synthetic AT-SPI tree and X11 properties. No desktop or permissions needed."""

import runpy
from pathlib import Path
from types import SimpleNamespace

read = runpy.run_path(
    str(Path(__file__).parents[2] / "src/knowledge/window_text_linux.py")
)["read"]


class Node:
    def __init__(self, *children, role="", states=(), text="", pid=11):
        self.children = children
        self.role = role
        self.states = states
        self.text = text
        self.pid = pid
        self.reads = []
        for child in children:
            child.parent = self

    def get_child_count(self):
        return len(self.children)

    def get_child_at_index(self, index):
        return self.children[index]

    def get_role(self):
        return self.role

    def get_parent(self):
        return self.parent

    def get_process_id(self):
        return self.pid

    def get_state_set(self):
        return SimpleNamespace(contains=lambda state: state in self.states)

    def get_text_iface(self):
        return self if self.text else None

    def get_text(self, start, end):
        self.reads.append((start, end))
        return self.text[start:end]

    def get_selection(self, _index):
        return SimpleNamespace(start_offset=2, end_offset=8)

    def get_n_selections(self):
        return 1

    def get_character_count(self):
        return len(self.text)


def editor(value):
    return Node(role="text", states=["visible", "focus", "multiple"], text=value)


picked = editor("  Привет 🪶!\n")
other = editor("Wrong window")
window = Node(picked, role="frame", states=["active"])
second = Node(other, role="frame", states=[])
desktop = Node(Node(window, second))
atspi = SimpleNamespace(
    StateType=SimpleNamespace(
        ACTIVE="active", SHOWING="visible", FOCUSED="focus", MULTI_LINE="multiple"
    ),
    Role=SimpleNamespace(
        PASSWORD_TEXT="password",
        FRAME="frame",
        WINDOW="window",
        DIALOG="dialog",
        TEXT="text",
        DOCUMENT_TEXT="document",
        DOCUMENT_FRAME="document-frame",
    ),
    Text=Node,
    get_desktop=lambda _: desktop,
)


def query(xid, prop):
    return {
        (42, "_NET_WM_PID"): [11],
        (55, "_NET_WM_PID"): [11],
        (None, "_NET_ACTIVE_WINDOW"): [42],
        (None, "_NET_CLIENT_LIST"): [42, 55],
    }.get((xid, prop), [])


assert read(42, True, False, atspi, query) == {"selection": "Привет"}
assert picked.reads == [(2, 8)]
assert read(42, False, True, atspi, query) == {"document": picked.text}
assert read(55, True, True, atspi, query).get("unavailable")
assert read(999, True, True, atspi, query).get("unavailable")
assert other.reads == []
picked.reads.clear()
picked.role = "password"
assert read(42, True, True, atspi, query) == {"unavailable": "protected"}
assert not picked.reads
picked.role = "text"
second.states = ["active"]
assert read(42, True, True, atspi, query).get("unavailable")
assert not picked.reads and not other.reads
second.states = []
picked.text = "z" * 100_001
assert read(42, False, True, atspi, query) == {"unavailable": "too-large"}
assert not picked.reads
assert read(42, True, True, atspi, query) == {
    "unavailable": "too-large",
    "selection": "z" * 6,
}
assert picked.reads == [(2, 8)]
picked.text = "first document"
changed = False


def switch_window(xid, prop):
    global changed
    if prop == "_NET_ACTIVE_WINDOW":
        if changed:
            return [55]
        changed = True
    return query(xid, prop)


assert read(42, True, True, atspi, switch_window).get("unavailable")
assert not other.reads


def background(xid, prop):
    if prop == "_NET_ACTIVE_WINDOW":
        return [55]
    if prop == "_NET_WM_PID" and xid == 55:
        return [22]
    return query(xid, prop)


desktop = Node(Node(window))
assert read(42, False, True, atspi, background).get("unavailable")
window.states = []
picked.states = ["visible", "multiple"]
assert read(42, False, True, atspi, background) == {"document": picked.text}
picked.text = "🪶" * 50_001
assert read(42, False, True, atspi, background) == {"unavailable": "too-large"}
window.children = [picked, editor("second editor")]
window.children[1].states = ["visible", "multiple"]
assert read(42, True, True, atspi, background).get("unavailable")
assert not window.children[1].reads
