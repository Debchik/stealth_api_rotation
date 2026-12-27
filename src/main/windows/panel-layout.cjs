const { screen } = require('electron');
const { fitToDisplay, validBounds } = require('./workspace.cjs');

const PANEL_WIDTH = 690;
const PANEL_MIN_WIDTH = 360;
const PANEL_FOOTER_HEIGHT = 32 + 48; // Status row and toolbar.
const COMPACT_HEIGHT = 44 + 56 + PANEL_FOOTER_HEIGHT;
const EXPANDED_HEIGHT = 500;
const MINI_MIN_WIDTH = 320;
const MINI_MIN_HEIGHT = 96;
const DEFAULT_WIDGET = { width: 380, height: 104, expandedHeight: 396, expanded: false };
const CHAT_REVEAL_MARGIN = 48;
const MINI_CHAT_REVEAL_MARGIN = 128; // Room for the view switcher, chat and expanded toolbar.
const QUICK_SETTINGS_RESTORE_DELAY = 180;

// On macOS a frame drawn for the previous window height can be clipped at
// the bottom. Keep just the two fixed rows in AppKit during a top-edge drag.
function bindPanelResize(win, setPanelFooter, canPin) {
  if (!setPanelFooter) return;
  const web = win.webContents;
  let drag;
  let timer;

  function finish() {
    clearTimeout(timer);
    const previous = drag;
    drag = undefined;
    if (!previous?.pinned || win.isDestroyed()) return;
    if (!previous.restoring) web.send('command', { pinnedFooter: false });
    setPanelFooter(win.getNativeWindowHandle());
  }

  function applyPending() {
    if (!drag?.pending || win.isDestroyed()) return;
    const target = drag.pending;
    drag.pending = undefined;
    win.setBounds(target);
  }

  function restore() {
    applyPending();
    if (!drag?.pinned || win.isDestroyed()) return finish();
    clearTimeout(timer);
    drag.restoring = true;
    web.send('command', { pinnedFooter: false });
    // Let the renderer paint the controls again before removing their native layer.
    timer = setTimeout(finish, 50);
  }

  win.on('will-resize', async (event, next) => {
    const bounds = win.getBounds();
    const { width, height, y } = bounds;
    if (next.width !== width || ((!drag || drag.restoring) && !canPin(bounds))) return finish();
    if (!drag && next.height === height) return;
    clearTimeout(timer);
    // Fall back to the live controls if the system omits the final 'resized' event.
    timer = setTimeout(restore, 1500);
    if (drag?.restoring) {
      drag.restoring = false;
      web.send('command', { pinnedFooter: true });
    }
    if (drag && !drag.pending) return;
    // A resize before the first frame arrives can crop the very rows we
    // want to preserve. Keep the latest pointer position during this frame.
    event.preventDefault();
    const pending = { ...bounds, y: y + height - next.height, height: next.height };
    if (drag) {
      drag.pending = pending;
      return;
    }
    const current = drag = { pending };
    // Let native resizing continue even if the renderer stalls.
    const fallback = setTimeout(() => { if (drag === current) applyPending(); }, 50);
    const rect = { x: 0, y: height - PANEL_FOOTER_HEIGHT, width, height: PANEL_FOOTER_HEIGHT };
    const image = await web.capturePage(rect, { stayHidden: true }).catch(() => undefined);
    clearTimeout(fallback);
    if (drag !== current || !current.pending || win.isDestroyed()) return;
    if (image && !image.isEmpty()) {
      current.pinned = setPanelFooter(win.getNativeWindowHandle(), image.getNativeHandle(), rect.height);
      if (current.pinned) web.send('command', { pinnedFooter: true });
    }
    applyPending();
  });
  win.on('resized', restore);
  for (const event of ['hide', 'closed']) win.on(event, finish);
  web.on('did-start-loading', finish);
}

function createPanelLayout({ wayland, captionHeight = 0, getWindow, getControls, isQuitting, onChange }) {
  const state = { compact: false, mini: false };
  let normalPanel;
  let miniPosition;
  let widgetSize = { ...DEFAULT_WIDGET };
  let gripStart;
  let lastMiniBounds;
  let quickSettingsResize;
  let restoreTimer;

  function compactHeight({ attachments, fileMentions, problem, modelDownload, speechCompletion } = getControls()) {
    return captionHeight + (state.mini ? MINI_MIN_HEIGHT : COMPACT_HEIGHT) + (attachments ? 66 : 0) + (fileMentions ? 172 : 0)
      + (problem ? 72 : 0) + (modelDownload ? 92 : 0) + (speechCompletion ? 68 : 0);
  }

  function initialSize() {
    return {
      width: PANEL_WIDTH,
      minWidth: PANEL_MIN_WIDTH,
      height: EXPANDED_HEIGHT,
      minHeight: compactHeight(),
    };
  }

  const chatMargin = () => state.mini ? MINI_CHAT_REVEAL_MARGIN : CHAT_REVEAL_MARGIN;

  function syncPanelLayout(height) {
    const compact = height < compactHeight() + chatMargin();
    if (state.compact === compact) return false;
    state.compact = compact;
    return true;
  }

  // Compare with the last size we applied. A reply, attachments or temporary
  // settings can move and grow the window without changing the user's sizes.
  function rememberWidgetBounds(bounds, minimum = bounds.minimum ?? getWindow().getMinimumSize()[1]) {
    if (bounds.x !== lastMiniBounds?.x || bounds.y !== lastMiniBounds?.y) {
      miniPosition = { x: bounds.x, y: bounds.y };
    }
    if (bounds.width !== lastMiniBounds?.width) widgetSize.width = bounds.width;
    if (bounds.height !== lastMiniBounds?.height) {
      widgetSize.expanded = bounds.height >= minimum + MINI_CHAT_REVEAL_MARGIN;
      if (widgetSize.expanded) widgetSize.expandedHeight = bounds.height;
      else widgetSize.height = MINI_MIN_HEIGHT + Math.max(0, bounds.height - minimum);
    }
    lastMiniBounds = bounds;
  }

  function widgetHeight(minimum, expanded) {
    return expanded ? Math.max(widgetSize.expandedHeight, minimum + MINI_CHAT_REVEAL_MARGIN)
      : minimum + widgetSize.height - MINI_MIN_HEIGHT;
  }

  function widgetPosition() {
    if (state.mini) rememberWidgetBounds(beforeQuickSettings(getWindow()));
    return miniPosition && { ...miniPosition, ...widgetSize };
  }

  function restoreWidgetPosition(position) {
    const valid = value => Number.isInteger(value) && Math.abs(value) < 1e6;
    if (!valid(position?.x) || !valid(position?.y)) return false;
    miniPosition = { x: position.x, y: position.y };
    const threshold = MINI_MIN_HEIGHT + MINI_CHAT_REVEAL_MARGIN;
    widgetSize = { ...DEFAULT_WIDGET };
    if (valid(position.width) && position.width >= MINI_MIN_WIDTH) widgetSize.width = position.width;
    if (valid(position.height) && position.height >= MINI_MIN_HEIGHT && position.height < threshold) {
      widgetSize.height = position.height;
    }
    if (valid(position.expandedHeight) && position.expandedHeight >= threshold) {
      widgetSize.expandedHeight = position.expandedHeight;
      widgetSize.expanded = position.expanded === true;
    }
    return true;
  }

  function resizePanel(win, bounds, displayBounds = bounds, manual = false) {
    if (wayland) {
      win.setSize(bounds.width, bounds.height);
    } else {
      const { workArea } = screen.getDisplayMatching(displayBounds);
      win.setBounds(fitToDisplay(win, bounds, workArea));
    }
    const actual = win.getBounds();
    if (manual) rememberWidgetBounds(actual);
    else if (state.mini) lastMiniBounds = actual;
    syncPanelLayout(actual.height);
  }

  function resizeWidget(size) {
    if (!state.mini || quickSettingsResize || isQuitting()) return;
    const win = getWindow();
    const bounds = win.getBounds();
    const wasCompact = state.compact;
    rememberWidgetBounds(bounds);
    if (size === 'reset') {
      widgetSize = { ...DEFAULT_WIDGET };
      resizePanel(win, { ...miniPosition, width: widgetSize.width, height: widgetHeight(compactHeight(), !state.compact) }, bounds);
    } else {
      if (![size?.width, size?.height].every(n => Number.isInteger(n) && Math.abs(n) < 1e6)) return;
      // Crossing the chat threshold during a single drag must only change
      // the height of the view where the drag ends.
      if (Number.isFinite(size.drag) && gripStart?.id !== size.drag) {
        gripStart = { id: size.drag, height: widgetSize.height, expandedHeight: widgetSize.expandedHeight };
      }
      resizePanel(win, { ...bounds, width: Math.max(MINI_MIN_WIDTH, size.width),
        height: Math.max(compactHeight(), size.height) }, bounds, true);
      if (gripStart && size.drag === gripStart.id) {
        if (state.compact) widgetSize.expandedHeight = gripStart.expandedHeight;
        else widgetSize.height = gripStart.height;
      }
    }
    if (state.compact !== wasCompact) onChange();
  }

  function restoredHeight({ height, minimum }) {
    const next = compactHeight();
    return height < minimum + chatMargin()
      ? next + Math.max(0, height - minimum)
      : Math.max(height, next + chatMargin());
  }

  function setMini(enabled) {
    if (enabled === state.mini) return;
    const win = getWindow();
    const original = beforeQuickSettings(win);
    clearQuickSettingsResize();
    state.mini = enabled;
    const minimum = compactHeight();
    if (enabled) {
      normalPanel = original;
      miniPosition ||= { x: original.x + original.width - widgetSize.width, y: original.y };
      win.setMinimumSize(MINI_MIN_WIDTH, minimum);
      resizePanel(win, { ...miniPosition, width: widgetSize.width, height: widgetHeight(minimum, widgetSize.expanded) });
    } else {
      rememberWidgetBounds(original);
      win.setMinimumSize(PANEL_MIN_WIDTH, minimum);
      resizePanel(win, { ...normalPanel, height: restoredHeight(normalPanel) });
      normalPanel = undefined;
    }
    onChange();
  }

  function fitPanelControls() {
    const win = getWindow();
    const controls = getControls();
    const minimum = compactHeight(controls);
    const [, previousMinimum] = win.getMinimumSize();
    if (minimum !== previousMinimum) {
      const bounds = win.getBounds();
      const { width, height } = bounds;
      if (state.mini && !quickSettingsResize) rememberWidgetBounds(bounds, previousMinimum);
      const expandedMinimum = controls.fileMentions ? minimum + chatMargin() : minimum;
      const target = state.mini && !quickSettingsResize ? widgetHeight(minimum, !state.compact)
        : state.compact ? minimum + Math.max(0, height - previousMinimum) : Math.max(height, expandedMinimum);
      win.setMinimumSize(state.mini ? MINI_MIN_WIDTH : PANEL_MIN_WIDTH, minimum);
      if (target !== height) {
        if (state.mini) resizePanel(win, { ...bounds, ...miniPosition, height: target }, bounds);
        else win.setSize(width, target);
      }
      syncPanelLayout(win.getBounds().height);
    }
    return minimum;
  }

  function setCompact(value, explicit = false) {
    const win = getWindow();
    if (state.mini) {
      rememberWidgetBounds(beforeQuickSettings(win));
      if (value || explicit) widgetSize.expanded = !value;
      if (quickSettingsResize) lastMiniBounds = win.getBounds();
    }
    clearQuickSettingsResize();
    const minimum = fitPanelControls();
    const bounds = win.getBounds();
    const target = state.mini ? widgetHeight(minimum, !value)
      : value ? minimum : state.compact ? Math.max(EXPANDED_HEIGHT, minimum + chatMargin()) : bounds.height;
    if (target !== bounds.height) {
      if (state.mini) resizePanel(win, { ...bounds, ...miniPosition, height: target }, bounds);
      else win.setSize(bounds.width, target, win.isVisible());
    }
    syncPanelLayout(win.getBounds().height);
    onChange();
  }

  function clearQuickSettingsResize() {
    clearTimeout(restoreTimer);
    restoreTimer = undefined;
    quickSettingsResize = undefined;
  }

  function resizeForQuickSettings(win, bounds) {
    if (wayland) win.setSize(bounds.width, bounds.height);
    else win.setBounds(bounds);
    syncPanelLayout(win.getBounds().height);
    onChange();
  }

  function fitY(y, height, workArea) {
    return Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - height));
  }

  function beforeQuickSettings(win) {
    const bounds = win.getBounds();
    if (bounds.height !== quickSettingsResize?.expanded.height) {
      return { ...bounds, minimum: win.getMinimumSize()[1] };
    }
    const { original, expanded } = quickSettingsResize;
    const moved = bounds.x !== expanded.x || bounds.y !== expanded.y;
    return { ...original, x: bounds.x, width: bounds.width, y: moved ? bounds.y : original.y };
  }

  function restoreQuickSettingsSize() {
    if (!quickSettingsResize) return;
    const win = getWindow();
    if (isQuitting() || win.isDestroyed() || win.getBounds().height !== quickSettingsResize.expanded.height) {
      return clearQuickSettingsResize();
    }
    const original = beforeQuickSettings(win);
    clearQuickSettingsResize();
    if (state.mini) rememberWidgetBounds(original);
    resizePanel(win, { ...original, height: restoredHeight(original) });
    onChange();
  }

  function setQuickSettings(command) {
    clearTimeout(restoreTimer);
    if (command === 'open') {
      const win = getWindow();
      const original = win.getBounds();
      const { workArea } = screen.getDisplayMatching(original);
      const height = Math.min(Math.max(original.height, EXPANDED_HEIGHT), Math.max(workArea.height, compactHeight()));
      const y = wayland ? original.y : fitY(original.y, height, workArea);
      if (height !== original.height || y !== original.y) {
        const previous = beforeQuickSettings(win);
        resizeForQuickSettings(win, { ...original, y, height });
        quickSettingsResize = { original: previous, expanded: win.getBounds() };
      }
      return win.getContentSize()[1];
    }
    if (command === 'dismiss') {
      if (state.mini && quickSettingsResize) {
        const win = getWindow();
        rememberWidgetBounds(beforeQuickSettings(win));
        lastMiniBounds = win.getBounds();
      }
      clearQuickSettingsResize();
    } else if (command === 'close' && quickSettingsResize) {
      // Let rapid reopenings reuse the expanded window.
      restoreTimer = setTimeout(restoreQuickSettingsSize, QUICK_SETTINGS_RESTORE_DELAY);
    }
  }

  function savedLayout() {
    const bounds = beforeQuickSettings(getWindow());
    return { bounds, mini: state.mini, normalPanel, miniPosition: widgetPosition() };
  }

  function restoreLayout(layout) {
    const valid = bounds => validBounds(bounds) && Number.isInteger(bounds.minimum)
      && bounds.minimum > 0 && bounds.minimum <= bounds.height;
    if (!valid(layout?.bounds)) return false;
    const win = getWindow();
    clearQuickSettingsResize();
    state.mini = layout.mini === true;
    normalPanel = state.mini ? (valid(layout.normalPanel) ? layout.normalPanel : beforeQuickSettings(win)) : undefined;
    restoreWidgetPosition(layout.miniPosition);
    win.setMinimumSize(state.mini ? MINI_MIN_WIDTH : PANEL_MIN_WIDTH, compactHeight());
    resizePanel(win, { ...layout.bounds, height: restoredHeight(layout.bounds) });
    onChange();
    return true;
  }

  return { state, initialSize, syncPanelLayout, fitPanelControls, setCompact, setMini,
    widgetPosition, restoreWidgetPosition, resizeWidget, setQuickSettings, clearQuickSettingsResize,
    savedLayout, restoreLayout };
}

module.exports = { createPanelLayout, bindPanelResize };
