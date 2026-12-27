const path = require('node:path');
const { UiError } = require('../../shared/errors.cjs');

const displayEvents = ['display-added', 'display-removed', 'display-metrics-changed'];

// Each overlay has its own DIP coordinate space, even with mixed display scales.
// The window manager may offset its origin to accommodate a system menu bar.
function displayRect(rect, content, bounds) {
  const { x, y, width, height } = rect;
  if (![x, y, width, height].every(Number.isSafeInteger) || width <= 0 || height <= 0 ||
      x < 0 || y < 0 || x + width > content.width || y + height > content.height) return;
  const left = content.x - bounds.x + x, top = content.y - bounds.y + y;
  if (left < 0 || top < 0 || left + width > bounds.width || top + height > bounds.height) return;
  return { x: left, y: top, width, height };
}

function pickRegion({ BrowserWindow, ipcMain, screen, root, hint, signal, edit }) {
  const page = path.join(root, 'src', 'renderer', 'region-picker');
  const macOS = process.platform === 'darwin';
  return new Promise((resolve, reject) => {
    const overlays = new Map();
    let done = false;
    function finish(result, error) {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', cancel);
      ipcMain.off('region-selected', select);
      ipcMain.off('region-switch-display', switchDisplay);
      for (const event of displayEvents) screen.off(event, cancel);
      for (const { window } of overlays.values()) if (!window.isDestroyed()) window.destroy();
      if (error) reject(error);
      else resolve(result);
    }

    function cancel() { finish(null); }
    function switchDisplay({ sender }, step) {
      if (done || overlays.size < 2 || !overlays.has(sender) || (step !== -1 && step !== 1)) return;
      const entries = [...overlays.values()];
      const current = entries.indexOf(overlays.get(sender));
      entries[(current + step + entries.length) % entries.length].window.focus();
    }

    function select({ sender }, selection) {
      const overlay = overlays.get(sender);
      if (!overlay || done) return;
      if (!selection) return cancel();
      const { window, display } = overlay;
      const rect = displayRect(selection, window.getContentBounds(), display.bounds);
      finish(rect ? { displayId: display.id, rect } : null);
    }

    async function open() {
      const displays = screen.getAllDisplays().filter(display => !edit || display.id === edit.displayId);
      if (signal?.aborted || !displays.length) return cancel();
      signal?.addEventListener('abort', cancel);
      ipcMain.on('region-selected', select);
      ipcMain.on('region-switch-display', switchDisplay);
      for (const event of displayEvents) screen.on(event, cancel);
      const active = edit ? displays[0] : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const loads = [];
      for (const display of displays) {
        const window = new BrowserWindow({
          ...display.bounds,
          ...(macOS ? { enableLargerThanScreen: true, hiddenInMissionControl: true } : {}),
          show: false, frame: false, transparent: true, backgroundColor: '#00000000', roundedCorners: false,
          hasShadow: false, resizable: false, fullscreenable: false, skipTaskbar: true, acceptFirstMouse: true,
          webPreferences: {
            sandbox: true, contextIsolation: true, nodeIntegration: false, preload: path.join(page, 'preload.cjs'),
          },
        });
        overlays.set(window.webContents, { window, display });
        window.once('closed', cancel);
        window.once('unresponsive', cancel);
        window.webContents.once('render-process-gone', cancel);
        window.webContents.once('preload-error', cancel);
        window.webContents.setIgnoreMenuShortcuts(true);
        window.setAlwaysOnTop(true, 'screen-saver');
        if (macOS) window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
        else window.removeMenu();
        if (process.platform === 'win32') window.setContentProtection(true);
        const query = { hint };
        if (edit) {
          // Invert the transform used on confirmation. Keep drags inside the visible part of the display.
          const content = window.getContentBounds();
          const rect = displayRect(edit.rect, display.bounds, content);
          if (!rect) throw new UiError('The selected region is unavailable. Select a region again.');
          const x = display.bounds.x - content.x, y = display.bounds.y - content.y;
          const limits = {
            left: Math.max(0, x), top: Math.max(0, y),
            right: Math.min(content.width, x + display.bounds.width),
            bottom: Math.min(content.height, y + display.bounds.height),
          };
          query.edit = JSON.stringify({ rect, limits, offset: { x, y }, save: edit.save, cancel: edit.cancel });
        }
        loads.push(window.loadFile(path.join(page, 'index.html'), { query }));
      }
      await Promise.all(loads);
      if (done) return;
      for (const { window, display } of overlays.values()) {
        if (display.id === active.id) window.show();
        else window.showInactive();
      }
    }
    void open().catch(error => finish(null, error));
  });
}

module.exports = { pickRegion };
