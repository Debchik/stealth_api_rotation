using System.Globalization;
using System.Windows.Automation;

static class WindowText
{
    private const int Limit = 100_000;

    internal static object Read(string target, bool selection, bool document)
    {
        if (target.Split(':') is not ["window", var id, "0"] ||
            !uint.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out var handle) || handle == 0)
            return new { unavailable = "not-found" };
        try
        {
            var root = AutomationElement.FromHandle((nint)handle);
            if (root == null || unchecked((uint)root.Current.NativeWindowHandle) != handle)
                return new { unavailable = "not-found" };
            var editor = FindEditor(root);
            if (editor == null) return new { unavailable = "unavailable" };
            if (editor.Current.IsPassword ||
                editor.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.IsPasswordProperty, true)) != null)
                return new { unavailable = "protected" };
            if (!BelongsTo(editor, root)) return new { unavailable = "unavailable" };
            if (!editor.TryGetCurrentPattern(TextPattern.Pattern, out var pattern))
                return new { unavailable = "unsupported" };

            var text = (TextPattern)pattern;
            var result = new Dictionary<string, string>();
            void Include(string key, string value)
            {
                if (value.Length > Limit) result["unavailable"] = "too-large";
                else if (value.Length > 0) result[key] = value;
            }
            if (selection && text.SupportedTextSelection != SupportedTextSelection.None &&
                text.GetSelection() is [var range])
                Include("selection", range.GetText(Limit + 1));
            if (document && (editor.Current.ControlType == ControlType.Document || editor.Current.ControlType == ControlType.Edit))
                Include("document", text.DocumentRange.GetText(Limit + 1));
            if (editor.Current.IsPassword || !BelongsTo(editor, root) ||
                !Automation.Compare(root, AutomationElement.FromHandle((nint)handle)))
                return new { unavailable = "not-found" };
            return result;
        }
        catch (ElementNotAvailableException) { return new { unavailable = "not-found" }; }
        catch (UnauthorizedAccessException) { return new { unavailable = "permission" }; }
        catch (InvalidOperationException) { return new { unavailable = "unavailable" }; }
    }

    private static AutomationElement? FindEditor(AutomationElement root)
    {
        var focused = root.FindFirst(TreeScope.Subtree, new PropertyCondition(AutomationElement.HasKeyboardFocusProperty, true));
        if (focused != null) return focused;

        // Opening the picker can move focus to Artёmio. Accept an inactive
        // editor only if the selected HWND exposes a single visible one.
        var editors = root.FindAll(TreeScope.Subtree, new AndCondition(
            new PropertyCondition(AutomationElement.IsOffscreenProperty, false),
            new PropertyCondition(AutomationElement.IsTextPatternAvailableProperty, true),
            new OrCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document),
                            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit))));
        return editors.Count == 1 ? editors[0] : null;
    }

    private static bool BelongsTo(AutomationElement editor, AutomationElement root)
    {
        // Owned pop-ups can appear below the selected window in the UIA tree.
        // Never follow focus into one or past this window's boundary.
        var walker = TreeWalker.RawViewWalker;
        for (var item = editor; item != null; item = walker.GetParent(item))
        {
            if (Automation.Compare(item, root)) return true;
            if (item.Current.ControlType == ControlType.Window || item.Current.IsPassword) break;
        }
        return false;
    }
}
