import ApplicationServices
import Foundation

enum WindowText {
    private static let limit = 100_000

    // There is no public AX attribute mapping an arbitrary application window
    // to the WindowServer ID supplied by Electron. Treat this bridge as optional.
    // Matching the window title, position or the application's front window
    // instead could expose another document from the same process.
    private typealias GetWindow = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError
    private static let getWindow = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_AXUIElementGetWindow")
        .map { unsafeBitCast($0, to: GetWindow.self) }

    private static func windowID(_ window: AXUIElement) -> CGWindowID? {
        var id = CGWindowID()
        guard getWindow?(window, &id) == .success else { return nil }
        return id
    }

    private static func owner(_ id: CGWindowID) -> pid_t? {
        let windows = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]]
        guard let item = windows?.first, item[kCGWindowNumber as String] as? CGWindowID == id else { return nil }
        return item[kCGWindowOwnerPID as String] as? pid_t
    }

    private static func value(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
        var result: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, key as CFString, &result) == .success else { return nil }
        return result
    }

    private static func element(_ parent: AXUIElement, _ key: String) -> AXUIElement? {
        guard let item = value(parent, key), CFGetTypeID(item) == AXUIElementGetTypeID() else { return nil }
        return (item as! AXUIElement)
    }

    private static func belongs(_ item: AXUIElement, to window: AXUIElement) -> Bool {
        guard let top = element(item, kAXTopLevelUIElementAttribute) ?? element(item, kAXWindowAttribute)
        else { return false }
        return CFEqual(top, window)
    }

    private static func editor(_ app: AXUIElement, _ window: AXUIElement) -> AXUIElement? {
        if let focus = element(app, kAXFocusedUIElementAttribute), belongs(focus, to: window) {
            return focus
        }
        // A background window may have no focused element. Only accept one
        // unambiguous text area, and never search beyond the chosen window.
        var todo = [window]
        var candidate: AXUIElement?
        var remaining = 200
        while let item = todo.popLast() {
            guard remaining > 0 else { return nil }
            remaining -= 1
            let role = value(item, kAXRoleAttribute) as? String
            if role == kAXTextAreaRole {
                guard candidate == nil, belongs(item, to: window) else { return nil }
                candidate = item
                continue
            }
            if role == kAXSheetRole || role == "AXWebArea" ||
                (role == kAXWindowRole && !CFEqual(item, window)) { continue }
            guard let children = value(item, kAXChildrenAttribute) as? [AXUIElement] else { continue }
            guard children.count + todo.count <= remaining else { return nil }
            todo.append(contentsOf: children)
        }
        return candidate
    }

    static func localPath(_ address: String) -> String? {
        guard let url = URL(string: address), url.isFileURL,
              url.host?.isEmpty != false || url.host?.lowercased() == "localhost",
              url.user == nil, url.password == nil, url.port == nil,
              url.query == nil, url.fragment == nil else { return nil }
        // Foundation can leave %00 encoded in file paths. Check before %2500 becomes a literal %00.
        guard !url.path(percentEncoded: true).contains("%00") else { return nil }
        let path = url.path
        guard path.hasPrefix("/"), !path.hasPrefix("//"), !path.contains("\0") else { return nil }
        return path
    }

    private static func selectionRange(_ item: CFTypeRef?) -> CFRange? {
        var range = CFRange()
        guard let item, CFGetTypeID(item) == AXValueGetTypeID(),
              AXValueGetValue(item as! AXValue, .cfRange, &range),
              range.location >= 0, range.length >= 0 else { return nil }
        return range
    }

    private static func text(_ item: AXUIElement, _ span: CFRange) -> String? {
        var range = span
        var result: CFTypeRef?
        guard let parameter = AXValueCreate(.cfRange, &range),
              AXUIElementCopyParameterizedAttributeValue(item, kAXStringForRangeParameterizedAttribute as CFString,
                                                       parameter, &result) == .success else { return nil }
        return result as? String
    }

    static func extract(_ options: CaptureOptions, rangeText: (CFRange) -> String? = { _ in nil },
                        attribute: (String) -> CFTypeRef?) -> [String: String] {
        if attribute(kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole ||
            attribute("AXProtectedContent") as? Bool == true { return ["unavailable": "protected"] }
        var result = [String: String]()
        func include(_ key: String, _ field: String, _ range: CFRange?) {
            if let range {
                if range.length > limit { result["unavailable"] = "too-large"; return }
                if range.length <= 0 { return }
            }
            var value = attribute(field) as? String
            // Some editors only implement the parameterized AX text API.
            if let range, value?.utf16.count != range.length { value = rangeText(range) }
            guard let value, !value.isEmpty else { return }
            if value.utf16.count > limit { result["unavailable"] = "too-large" }
            else if range == nil || value.utf16.count == range?.length { result[key] = value }
        }
        if options.selection, (attribute(kAXSelectedTextRangesAttribute) as? [AXValue] ?? []).count <= 1 {
            include("selection", kAXSelectedTextAttribute, selectionRange(attribute(kAXSelectedTextRangeAttribute)))
        }
        if options.document, attribute(kAXRoleAttribute) as? String == kAXTextAreaRole {
            let size = attribute(kAXNumberOfCharactersAttribute) as? Int
            include("document", kAXValueAttribute, size.map { CFRange(location: 0, length: $0) })
        }
        return result
    }

    static func read(_ options: CaptureOptions) -> [String: String] {
        guard case let .window(id) = ScreenSelection(options.value),
              let pid = owner(id), pid > 0, pid != getppid() else { return ["unavailable": "not-found"] }
        guard AXIsProcessTrusted() else { return ["unavailable": "permission"] }
        guard getWindow != nil else { return ["unavailable": "unsupported"] }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.4)
        guard let windows = value(app, kAXWindowsAttribute) as? [AXUIElement],
              let window = windows.first(where: { windowID($0) == id }) else { return ["unavailable": "unavailable"] }
        var result = [String: String]()
        if let item = editor(app, window) {
            result = extract(options, rangeText: { text(item, $0) }) { value(item, $0) }
            if result["unavailable"] == "protected" { return result }
            guard belongs(item, to: window) else { return ["unavailable": "not-found"] }
        }
        if options.document, let address = value(window, kAXDocumentAttribute) as? String {
            result["path"] = localPath(address)
        }
        guard windowID(window) == id, owner(id) == pid else { return ["unavailable": "not-found"] }
        return result
    }
}
