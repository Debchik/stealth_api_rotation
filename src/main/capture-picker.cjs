const { randomUUID } = require('node:crypto');
const { UiError, audioErrorNotice, withNotice } = require('../shared/errors.cjs');
const { externalWindow, findWindow, regionDisplay, uniqueRegionName, regionBounds, sameRegion } = require('./capture-target.cjs');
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

  async function selectRegion(signal, saved) {
    const { displayKey } = parts.attachments;
    let edit;
    if (saved) {
      const display = regionDisplay(saved, screen.getAllDisplays(), displayKey);
      if (!display) throw new UiError('The selected region is unavailable. Select a region again.');
      edit = { displayId: display.id, rect: saved.rect, save: ui('Save'), cancel: ui('Cancel') };
    }
    // Hiding the panel would end a Live call. Only hide the dashboard.
    const owner = parts.windows.dialogParent();
    const focused = owner.isFocused();
    const restoreTabs = parts.windows.detached?.hideForCapture();
    let style, restoreDashboard;
    try {
      if (owner === parts.windows.state.dashboard) restoreDashboard = parts.windows.hideDashboardForCapture();
      else if (linux) style = await owner.webContents.insertCSS('html { opacity: 0 !important }');
      else owner.setOpacity(0);
      const selection = await pickRegion({
        BrowserWindow, ipcMain, screen, root, signal, edit,
        hint: edit ? ui('Drag the region to move it. Drag an edge or corner to resize it.')
          : ui('Drag to select a region. Use arrows to move and Shift+arrows to resize. Hold {key} for smaller steps. Tab switches monitors. Enter confirms. Esc cancels.', { key: macOS ? 'Option' : 'Alt' }),
      });
      if (!selection) return;
      const displays = screen.getAllDisplays();
      const display = displays.find(item => item.id === selection.displayId);
      if (display && (!saved || regionDisplay(saved, [display], displayKey))) {
        const target = { kind: 'region', displayId: displayKey(display), rect: selection.rect,
          size: display.size, rotation: display.rotation ?? 0 };
        if (regionDisplay(target, displays, displayKey)) return target;
      }
      throw new UiError('The selected region is unavailable. Select a region again.');
    } finally {
      restoreTabs?.();
      if (restoreDashboard) restoreDashboard();
      else if (!owner.isDestroyed() && owner === parts.windows.state.win) {
        if (style) await owner.webContents.removeInsertedCSS(style);
        else if (!linux) parts.windows.applyAppearance();
        if (focused && owner.isVisible() && !parts.lifecycle.state.quitting) owner.focus();
      }
    }
  }

  function applyTarget(scope, target) {
    const preferences = parts.settings.state.preferences;
    if (scope === 'context') {
      preferences.contextDisplays = [];
      preferences.contextTarget = target;
      parts.screenContext.refresh();
      parts.windows.updateTray();
    } else {
      preferences.screenshotTarget = target;
    }
  }

  function changeRegion({ operation, scope, id, name, source } = {}) {
    if (wayland || parts.lifecycle.state.quitting || !['screenshot', 'context'].includes(scope)) return false;
    if (state.capturing) throw new UiError('Wait until screen capture or sending finishes.');
    const prefs = parts.settings.state.preferences;
    const field = scope === 'context' ? 'contextTarget' : 'screenshotTarget';
    const current = prefs[field];
    const regions = prefs.savedRegions;
    if (operation === 'save') {
      // Only save a crop picked by this process. A second settings window may have changed it.
      if (current?.id || !sameRegion(current, source)) return false;
      const saved = { ...regionBounds(current), id: randomUUID(), name: uniqueRegionName(name, regions) };
      prefs.savedRegions = [...regions, saved];
      prefs[field] = saved;
    } else {
      const entry = regions.find(item => item.id === id);
      if (!entry) throw new UiError('The selected region is unavailable. Select a region again.');
      if (operation === 'select') {
        parts.windows.displayHighlight.hide();
        applyTarget(scope, entry);
      } else if (operation === 'rename') {
        entry.name = uniqueRegionName(name, regions, entry);
      } else if (operation === 'delete' && current === entry) {
        prefs.savedRegions = regions.filter(item => item !== entry);
        // Keep the other source cropped if it was using the same preset.
        const other = scope === 'context' ? 'screenshotTarget' : 'contextTarget';
        if (prefs[other] === entry) prefs[other] = regionBounds(entry);
        applyTarget(scope, null);
      } else return false;
    }
    parts.persistence.save();
    parts.presentation.update();
    return true;
  }

  async function selectTarget({ scope, kind, id } = {}) {
    if (wayland || !['screenshot', 'context'].includes(scope) || !['window', 'region'].includes(kind)) return;
    if (state.capturing) throw new UiError('Wait until screen capture or sending finishes.');
    const prefs = parts.settings.state.preferences;
    const field = scope === 'context' ? 'contextTarget' : 'screenshotTarget';
    const editing = kind === 'region' && id !== undefined;
    const saved = editing && prefs.savedRegions.find(item => item.id === id);
    if (editing && (!saved || prefs[field] !== saved)) throw new UiError('The selected region is unavailable. Select a region again.');
    const controller = new AbortController();
    pending = { controller, scope };
    state.capturing = true;
    parts.windows.displayHighlight.hide();
    parts.presentation.update();
    try {
      let target;
      if (kind === 'region') target = await selectRegion(controller.signal, saved);
      else {
        const source = findWindow(await windowsForCapture(0, 0), { id });
        if (!source) throw new UiError('The selected window is unavailable. Choose a window again.');
        target = { kind, id: source.id, name: source.name };
      }
      if (!target || controller.signal.aborted || parts.lifecycle.state.quitting) return;
      if (saved) {
        if (prefs !== parts.settings.state.preferences || prefs[field] !== saved || sameRegion(saved, target)) return;
        // Both sources can reference this preset. Restart the feed to discard frames from the old crop.
        saved.rect = target.rect;
        if (prefs.contextTarget === saved) parts.screenContext.refresh();
      } else applyTarget(scope, target);
      parts.persistence.save();
      if (kind === 'region' && !saved) return target;
    } finally {
      pending = undefined;
      state.capturing = false;
      parts.presentation.update();
    }
  }

  return {
    actions: { 'capture-windows': listWindows, 'select-capture-target': selectTarget, 'saved-region': changeRegion },
    cancel(scope) {
      if (pending && (!scope || pending.scope === scope)) pending.controller.abort();
    },
  };
}

module.exports = { createCapturePicker };
