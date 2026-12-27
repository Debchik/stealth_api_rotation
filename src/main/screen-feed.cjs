const { spawn } = require('node:child_process');
const { readJsonLines } = require('../shared/json-lines.cjs');
const { cropRegion, findWindow } = require('./capture-target.cjs');

function macFeed(binary, displays, receive) {
  const ids = displays.map(display => display.id);
  let selection = ids.join(',');
  const target = displays[0].target;
  if (target?.kind === 'region') {
    // Older helpers only accept comma-separated display IDs. A prefixed,
    // single token keeps them from capturing the entire display instead.
    const { size, rect } = target;
    selection = ['region', ids[0], size.width, size.height, rect.x, rect.y, rect.width, rect.height].join(':');
  }
  const child = spawn(binary, ['--screen-context', selection], { stdio: ['pipe', 'pipe', 'ignore'] });
  const reader = readJsonLines(child.stdout, receive);
  child.stdin.on('error', () => {});
  child.on('error', () => {}); // A failed launch also emits close.
  let deadline;
  child.once('close', () => {
    reader.close();
    clearTimeout(deadline);
    for (const display of ids) receive({ display, unavailable: true });
  });
  return () => {
    reader.close();
    child.stdin.end();
    if (child.exitCode === null && !child.signalCode) deadline = setTimeout(() => child.kill(), 1200).unref();
  };
}

// Desktop thumbnails on Windows/X11 can include our UI. Mask its bounds
// without hiding a window, changing focus or interrupting a call.
function maskWindows(image, display, windows, nativeImage) {
  const { width, height } = image.getSize();
  const bounds = display.bounds;
  const scaleX = width / bounds.width, scaleY = height / bounds.height;
  let pixels;
  const fill = Buffer.from([40,40,40,255]);
  for (const window of windows) {
    if (!window || window.isDestroyed() || !window.isVisible() || window.isMinimized?.()) continue;
    const rect = window.getBounds();
    const x = (rect.x - bounds.x) * scaleX, y = (rect.y - bounds.y) * scaleY;
    const left = Math.max(0, Math.floor(x)), right = Math.min(width, Math.ceil(x + rect.width * scaleX));
    const top = Math.max(0, Math.floor(y)), bottom = Math.min(height, Math.ceil(y + rect.height * scaleY));
    if (left >= right || top >= bottom) continue;
    pixels ||= image.toBitmap();
    for (let row = top; row < bottom; row++) pixels.fill(fill, (row*width+left)*4, (row*width+right)*4);
  }
  return pixels ? nativeImage.createFromBitmap(pixels, { width, height }) : image;
}

function desktopFeed({ desktopCapturer, nativeImage }, displays, windows, receive) {
  let stopped = false, timer;
  const windowOnly = displays[0].target?.kind === 'window';
  async function sample() {
    const start = Date.now();
    const sources = await desktopCapturer.getSources({
      types: [windowOnly ? 'window' : 'screen'], thumbnailSize: { width: 1920, height: 1920 },
    }).catch(() => undefined);
    if (stopped) return;
    const at = Date.now() / 1000;
    for (const display of displays) {
      try {
        const source = sources && (windowOnly ? findWindow(sources, display.target)
          : sources.find(item => item.display_id === String(display.id)));
        if (windowOnly && sources && !source) {
          receive({ display: display.id, unavailable: true, windowClosed: true });
          return;
        }
        let image = source?.thumbnail;
        if (image && !image.isEmpty()) {
          if (!windowOnly) {
            const tabs = Array.from(windows.detachedTabs?.values() || [], tab => tab.window);
            image = maskWindows(image, display, [windows.win, windows.dashboard, windows.about, ...tabs], nativeImage);
          }
          if (display.target?.kind === 'region') image = cropRegion(image, display.target);
          receive({ display: display.id, at, image });
          continue;
        }
      } catch { /* The display or window may have disappeared. */ }
      receive({ display: display.id, unavailable: true });
    }
    timer = setTimeout(sample, Math.max(80, 330 - (Date.now() - start))).unref();
  }
  void sample();
  return () => { stopped = true; clearTimeout(timer); };
}

function startScreenFeed(environment, electron, displays, windows, receive) {
  return environment.macOS ? macFeed(environment.captureBinary, displays, receive)
    : desktopFeed(electron, displays, windows, receive);
}

module.exports = { startScreenFeed, maskWindows };
