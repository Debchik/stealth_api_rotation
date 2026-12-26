"""Read a single explicitly selected X11 editor using the AT-SPI text interface."""

import json
import re
import sys

LIMIT = 100_000


def children(node):
    count = node.get_child_count()
    if not 0 <= count <= 512:
        raise ValueError("Invalid accessibility tree")
    return (node.get_child_at_index(i) for i in range(count))


def resolve(xid, atspi, query):
    # AT-SPI doesn't expose a portable XID. Require agreement between both
    # systems on the active window and process, or one window on both sides.
    pid = query(xid, "_NET_WM_PID")
    if len(pid) != 1 or pid[0] <= 0:
        return None
    active = query(None, "_NET_ACTIVE_WINDOW") == [xid]
    if not active:
        clients = query(None, "_NET_CLIENT_LIST")
        if xid not in clients or len(clients) > 256:
            return None
        if any(
            other != xid and query(other, "_NET_WM_PID") == pid for other in clients
        ):
            return None
    windows = [
        window
        for app in children(atspi.get_desktop(0))
        if app.get_process_id() == pid[0]
        for window in children(app)
        if not active or window.get_state_set().contains(atspi.StateType.ACTIVE)
    ]
    if len(windows) != 1 or windows[0].get_state_set().contains(atspi.StateType.ACTIVE) != active:
        return None
    return windows[0]


def find_editor(window, atspi):
    roles, states = atspi.Role, atspi.StateType
    todo = list(children(window))
    candidates = []
    remaining = 512
    while todo:
        if len(todo) > remaining:
            return None
        remaining -= 1
        node = todo.pop()
        role = node.get_role()
        if role in (roles.FRAME, roles.WINDOW, roles.DIALOG):
            continue
        has = node.get_state_set().contains
        if has(states.SHOWING):
            if has(states.FOCUSED):
                return node
            if role == roles.TEXT and has(states.MULTI_LINE):
                candidates.append(node)
        if role != roles.PASSWORD_TEXT:
            todo.extend(children(node))
    return candidates[0] if len(candidates) == 1 else None


def belongs(node, window):
    for _ in range(64):
        if node is None:
            return False
        if node == window:
            return True
        node = node.get_parent()
    return False


def read(xid, selection, document, atspi, query):
    window = resolve(xid, atspi, query)
    if window is None:
        return {"unavailable": "not-found"}
    editor = find_editor(window, atspi)
    if editor is None or not belongs(editor, window):
        return {"unavailable": "unavailable"}
    role = editor.get_role()
    if role == atspi.Role.PASSWORD_TEXT:
        return {"unavailable": "protected"}
    text = editor.get_text_iface()
    if text is None:
        return {"unavailable": "unsupported"}
    result = {}

    def include(key, start, end):
        if end - start > LIMIT:
            result["unavailable"] = "too-large"
        elif 0 <= start < end:
            value = atspi.Text.get_text(text, start, end)
            if len(value.encode("utf-16-le")) > LIMIT * 2:
                result["unavailable"] = "too-large"
            elif len(value) == end - start:
                result[key] = value

    # Call the Text interface explicitly, since Accessible.get_selection()
    # refers to child widgets rather than the selected character range.
    if selection and atspi.Text.get_n_selections(text) == 1:
        selected = atspi.Text.get_selection(text, 0)
        include("selection", selected.start_offset, selected.end_offset)
    if document and (
        role in (atspi.Role.DOCUMENT_TEXT, atspi.Role.DOCUMENT_FRAME)
        or (
            role == atspi.Role.TEXT
            and editor.get_state_set().contains(atspi.StateType.MULTI_LINE)
        )
    ):
        include("document", 0, atspi.Text.get_character_count(text))
    if (
        not belongs(editor, window)
        or editor.get_role() != role
        or resolve(xid, atspi, query) != window
    ):
        return {"unavailable": "not-found"}
    return result


def main(args):
    if (
        len(args) < 3
        or args[0] != "--window-text"
        or not re.fullmatch(r"window:[1-9][0-9]{0,9}:0", args[1])
    ):
        return {"unavailable": "not-found"}
    xid = int(args[1].split(":")[1])
    if xid > 0xFFFFFFFF:
        return {"unavailable": "not-found"}
    try:
        import gi
        from Xlib import Xatom, display

        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi
    except (ImportError, ValueError):
        return {"unavailable": "unsupported"}
    connection = display.Display()

    def query(identifier, prop):
        resource = (
            connection.create_resource_object("window", identifier)
            if identifier
            else connection.screen().root
        )
        kind = Xatom.CARDINAL if prop == "_NET_WM_PID" else Xatom.WINDOW
        value = resource.get_full_property(connection.intern_atom(prop), kind)
        return list(value.value) if value is not None else []

    Atspi.init()
    return read(xid, "--selection" in args, "--document" in args, Atspi, query)


if __name__ == "__main__":
    try:
        print(json.dumps(main(sys.argv[1:])))
    except Exception:
        # A disappearing X11 client or inaccessible bus must not leak its
        # details to logs, trigger a clipboard fallback or switch windows.
        print(json.dumps({"unavailable": "unavailable"}))
