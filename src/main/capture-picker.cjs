const { UiError, audioErrorNotice, withNotice } = require('../shared/errors.cjs');
const { externalWindow, findWindow, regionDisplay } = require('./capture-target.cjs');
const { pickRegion } = require('./windows/region-picker.cjs');

function createCapturePicker({ root, macOS, linux, wayland }, parts, electron) {
  const { desktopCapturer, BrowserWindow, ipcMain, screen } = electron;
  const { ui } = parts.presentation;
  const state = parts.attachments.state;
  let pending;

  async function windowsForCapture(width, height) {
    if (wayland) return [];
    if (parts.recording.capturePermissions.isChecking('screen')) throw new UiError('Wait for the screen access check to finish.');
    try {
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width, height } });
      if (macOS && ['denied', 'restricted'].includes(parts.recording.capturePermissions.screenStatus())) {
        throw new UiError('Enable Artёmio under System Settings → Privacy & Security → Screen & System Audio Recording, then reopen the app.');
      }
      const own = new Set(BrowserWindow.getAllWindows().map(window => window.getMediaSourceId().split(':')[1]));
      return sources.filter(source => externalWindow(source) && !own.has(source.id.split(':')[1]));
    } catch (error) {
      throw withNotice(error, audioErrorNotice(error, macOS, 'Could not capture the screen. Check screen access and try again.'));
    }
  }

  async function listWindows() {
    parts.windows.displayHighlight.hide();
    const sources = await windowsForCapture(216, 144);
    return sources.map(({ id, name, thumbnail }) => ({
      id, name, preview: thumbnail.isEmpty() ? '' : thumbnail.toDataURL(),
    }));
  }

  async function selectRegion(signal) {
    // Hiding the panel would end a Live call. Only hide the dashboard.
    const owner = parts.windows.dialogParent();
    const focused = owner.isFocused();
    let style, restoreDashboard;
    try {
      if (owner === parts.windows.state.dashboard) restoreDashboard = parts.windows.hideDashboardForCapture();
      else if (linux) style = await owner.webContents.insertCSS('html { opacity: 0 !important }');
      else owner.setOpacity(0);
      const selection = await pickRegion({
        BrowserWindow, ipcMain, screen, root, signal,
        hint: ui('Drag to select a region. Use arrows to move and Shift+arrows to resize. Hold {key} for smaller steps. Tab switches monitors. Enter confirms. Esc cancels.', { key: macOS ? 'Option' : 'Alt' }),
      });
      if (!selection) return;
      const displays = screen.getAllDisplays();
      const display = displays.find(item => item.id === selection.displayId);
      if (display) {
        const { displayKey } = parts.attachments;
        const target = { kind: 'region', displayId: displayKey(display), rect: selection.rect,
          size: display.size, rotation: display.rotation ?? 0 };
        if (regionDisplay(target, displays, displayKey)) return target;
      }
      throw new UiError('The selected region is unavailable. Select a region again.');
    } finally {
      if (restoreDashboard) restoreDashboard();
      else if (!owner.isDestroyed() && owner === parts.windows.state.win) {
        if (style) await owner.webContents.removeInsertedCSS(style);
        else if (!linux) parts.windows.applyAppearance();
        if (focused && owner.isVisible() && !parts.lifecycle.state.quitting) owner.focus();
      }
    }
  }

  async function selectTarget({ scope, kind, id } = {}) {
    if (wayland || !['screenshot', 'context'].includes(scope) || !['window', 'region'].includes(kind)) return;
    if (state.capturing) throw new UiError('Wait until screen capture or sending finishes.');
    const controller = new AbortController();
    pending = { controller, scope };
    state.capturing = true;
    parts.windows.displayHighlight.hide();
    parts.presentation.update();
    try {
      let target;
      if (kind === 'region') target = await selectRegion(controller.signal);
      else {
        const source = findWindow(await windowsForCapture(0, 0), { id });
        if (!source) throw new UiError('The selected window is unavailable. Choose a window again.');
        target = { kind, id: source.id, name: source.name };
      }
      if (!target || controller.signal.aborted || parts.lifecycle.state.quitting) return;
      const preferences = parts.settings.state.preferences;
      if (scope === 'context') {
        preferences.contextDisplays = [];
        preferences.contextTarget = target;
        parts.screenContext.refresh();
        parts.windows.updateTray();
      } else {
        preferences.screenshotTarget = target;
      }
      parts.persistence.save();
    } finally {
      pending = undefined;
      state.capturing = false;
      parts.presentation.update();
    }
  }

  return {
    actions: { 'capture-windows': listWindows, 'select-capture-target': selectTarget },
    cancel(scope) {
      if (pending && (!scope || pending.scope === scope)) pending.controller.abort();
    },
  };
}

module.exports = { createCapturePicker };
