const { EventEmitter } = require('node:events');

// IPC events and invoke handlers have different return-value semantics in Electron.
class TabWindow extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.sent = [];
    this.handlers = new Map();
    const ipc = new EventEmitter();
    ipc.handle = (name, handler) => this.handlers.set(name, handler);
    this.webContents = Object.assign(new EventEmitter(), {
      ipc, mainFrame: {}, isLoading: () => !!this.loading,
      send: (...args) => this.sent.push(args),
    });
    this.event = { senderFrame: this.webContents.mainFrame };
  }

  invoke(channel, ...args) { return this.handlers.get(channel)(this.event, ...args); }
  isDestroyed() { return !!this.destroyed; }
  isVisible() { return !!this.visible; }
  isFocused() { return !!this.focused; }
  isMinimized() { return !!this.minimized; }
  restore() { this.minimized = false; }
  show() { this.visible = true; this.focused = this.focusable !== false; }
  showInactive() { this.visible = true; }
  focus() { this.focused = true; }
  hide() { this.visible = this.focused = false; }
  destroy() {
    this.hide();
    this.destroyed = true;
    this.webContents.emit('destroyed');
    this.emit('closed');
  }
  loadFile(file) { this.file = file; }
  setSkipTaskbar(value) { this.skipTaskbar = value; }
  setFocusable(value) { this.focusable = value; }
  setAlwaysOnTop(value) { this.alwaysOnTop = value; }
  getMinimumSize() { return [this.options.minWidth, this.options.minHeight]; }
  setBounds(bounds) { this.bounds = bounds; }
  getBounds() { return this.bounds; }
}

module.exports = TabWindow;
