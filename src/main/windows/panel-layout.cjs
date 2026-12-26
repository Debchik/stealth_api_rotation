const { screen } = require('electron');
const { fitToDisplay, validBounds } = require('./workspace.cjs');

const PANEL_WIDTH = 690;
const COMPACT_HEIGHT = 44 + 56 + 32 + 48; // Command bar, composer, status row and toolbar.
const EXPANDED_HEIGHT = 500;
const MINI_MIN_WIDTH = 320;
const MINI_MIN_HEIGHT = 96;
const DEFAULT_WIDGET = { width: 380, height: 104, expandedHeight: 396, expanded: false };
const CHAT_REVEAL_MARGIN = 48;
const MINI_CHAT_REVEAL_MARGIN = 128; // Room for the view switcher, chat and expanded toolbar.
const QUICK_SETTINGS_RESTORE_DELAY = 180;

function createPanelLayout({ wayland, getWindow, getControls, isQuitting, onChange }) {
  const state = { compact: false, mini: false };
  let normalPanel;
  let miniPosition;
  let widgetSize = { ...DEFAULT_WIDGET };
  let gripStart;
  let lastMiniBounds;
  let quickSettingsResize;
  let restoreTimer;

  function compactHeight({ attachments, fileMentions, problem, modelDownload, speechCompletion } = getControls()) {
    return (state.mini ? MINI_MIN_HEIGHT : COMPACT_HEIGHT) + (attachments ? 66 : 0) + (fileMentions ? 172 : 0)
      + (problem ? 72 : 0) + (modelDownload ? 92 : 0) + (speechCompletion ? 68 : 0);
  }

  function initialSize() {
    return {
      width: PANEL_WIDTH,
      minWidth: PANEL_WIDTH,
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
      win.setMinimumSize(PANEL_WIDTH, minimum);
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
      win.setMinimumSize(state.mini ? MINI_MIN_WIDTH : PANEL_WIDTH, minimum);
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
    win.setMinimumSize(state.mini ? MINI_MIN_WIDTH : PANEL_WIDTH, compactHeight());
    resizePanel(win, { ...layout.bounds, height: restoredHeight(layout.bounds) });
    onChange();
    return true;
  }

  return { state, initialSize, syncPanelLayout, fitPanelControls, setCompact, setMini,
    widgetPosition, restoreWidgetPosition, resizeWidget, setQuickSettings, clearQuickSettingsResize,
    savedLayout, restoreLayout };
}

module.exports = { createPanelLayout };
