const path = require('node:path');

const HIGHLIGHT_MS = 1800;

class DisplayHighlight {
  constructor(BrowserWindow, page, platform = process.platform) {
    this.platform = platform;
    this.BrowserWindow = BrowserWindow;
    this.page = page;
  }

  show(display, hovering = false, rect = null) {
    if (this.displayId !== display.id) this.hide();
    this.rect = rect;
    if (!this.window) {
      const macOS = this.platform === 'darwin';
      const window = new this.BrowserWindow({
        ...display.bounds,
        ...(macOS ? { enableLargerThanScreen: true, hiddenInMissionControl: true } : {}),
        show: false, frame: false, transparent: true, backgroundColor: '#00000000', roundedCorners: false, hasShadow: false,
        resizable: false, focusable: false, fullscreenable: false, skipTaskbar: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
          preload: path.join(path.dirname(this.page), 'preload.cjs') },
      });
      this.window = window;
      this.displayId = display.id;
      window.setIgnoreMouseEvents(true);
      window.setAlwaysOnTop(true, 'screen-saver');
      // USB display drivers on macOS relay the desktop through screen capture.
      // Only this empty border must be shareable. It is destroyed before screenshots.
      if (this.platform === 'win32') window.setContentProtection(true);
      if (macOS) window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      window.once('ready-to-show', () => {
        if (this.window !== window) return;
        this.ready = true;
        this.draw(display);
        window.showInactive();
      });
      void window.loadFile(this.page).catch(() => {
        if (this.window === window) this.hide();
      });
    } else if (this.ready) this.draw(display);
    clearTimeout(this.timer);
    this.timer = hovering ? undefined : setTimeout(() => this.hide(), HIGHLIGHT_MS);
  }

  draw(display) {
    // Keep the window monitor-sized even for very narrow crops. Account for OS menu-bar offsets in DIP.
    const rect = this.rect;
    const bounds = this.window.getContentBounds();
    this.window.webContents.send('highlight-region', rect && {
      x: display.bounds.x - bounds.x + rect.x, y: display.bounds.y - bounds.y + rect.y,
      width: rect.width, height: rect.height,
    });
  }

  hide() {
    clearTimeout(this.timer);
    const window = this.window;
    this.ready = false;
    this.window = this.displayId = this.rect = this.timer = undefined;
    if (window && !window.isDestroyed()) window.destroy();
  }
}

module.exports = { DisplayHighlight };
