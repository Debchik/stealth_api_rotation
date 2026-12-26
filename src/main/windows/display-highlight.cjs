const HIGHLIGHT_MS = 1800;

class DisplayHighlight {
  constructor(BrowserWindow, page, platform = process.platform) {
    this.platform = platform;
    this.BrowserWindow = BrowserWindow;
    this.page = page;
  }

  show(display, hovering = false) {
    if (this.displayId !== display.id) {
      this.hide();
      const macOS = this.platform === 'darwin';
      const window = new this.BrowserWindow({
        ...display.bounds,
        ...(macOS ? { enableLargerThanScreen: true, hiddenInMissionControl: true } : {}),
        show: false, frame: false, transparent: true, backgroundColor: '#00000000', roundedCorners: false, hasShadow: false,
        resizable: false, focusable: false, fullscreenable: false, skipTaskbar: true,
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
        if (this.window === window) window.showInactive();
      });
      void window.loadFile(this.page).catch(() => {
        if (this.window === window) this.hide();
      });
    }
    clearTimeout(this.timer);
    this.timer = hovering ? undefined : setTimeout(() => this.hide(), HIGHLIGHT_MS);
  }

  hide() {
    clearTimeout(this.timer);
    const window = this.window;
    this.window = this.displayId = undefined;
    if (window && !window.isDestroyed()) window.destroy();
  }
}

module.exports = { DisplayHighlight };
