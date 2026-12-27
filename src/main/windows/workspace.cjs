const panelPages = ['chat', 'transcript', 'split', 'tracker'];
const dashboardPages = ['start', 'history', 'materials', 'modes', 'general', 'appearance', 'account', 'mcp', 'shortcuts', 'guide'];

// Keep only navigation metadata. In particular, never persist form values or credentials.
function navigation(kind, value) {
  const top = n => Number.isFinite(n) ? Math.min(1e8, Math.max(0, Math.round(n))) : 0;
  const page = value?.page;
  const script = value?.script;
  const bounded = (n, min, max, fallback) => Number.isFinite(n) && n >= min && n <= max ? n : fallback;
  if (kind === 'panel' && panelPages.includes(page)) return {
    page, top: top(value.top), transcriptTop: top(value.transcriptTop),
    zen: value.zen === true, notes: value.notes === true, restoreSplit: value.restoreSplit === true,
    ...(script && { script: {
      editing: script.editing === true, top: top(script.top),
      speed: bounded(script.speed, 0.25, 3, 1), fontSize: bounded(script.fontSize, 14, 36, 18),
      zoom: bounded(script.zoom, 100, 350, 100),
    } }),
  };
  if (kind === 'dashboard' && dashboardPages.includes(page)) return { page, top: top(value.top) };
}

function validBounds(bounds) {
  return bounds && [bounds.x, bounds.y, bounds.width, bounds.height].every(n => Number.isInteger(n) && Math.abs(n) < 1e6)
    && bounds.width > 0 && bounds.height > 0;
}

function fitToDisplay(win, bounds, workArea) {
  const [minWidth, minHeight] = win.getMinimumSize();
  const width = Math.max(minWidth, Math.min(bounds.width, workArea.width));
  const height = Math.max(minHeight, Math.min(bounds.height, workArea.height));
  const x = Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - width));
  const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height));
  return { x, y, width, height };
}

function watchRenderer(win, file, { quitting, onGone, onReady, onFailure }) {
  let attempts = [];
  let generation = 0;
  // Capture Live before the existing crash handlers tear down its connection.
  win.webContents.prependListener('render-process-gone', async (_, details) => {
    if (quitting() || win.isDestroyed() || details?.reason === 'clean-exit') return;
    const current = ++generation;
    const active = () => current === generation && !quitting() && !win.isDestroyed();
    onGone();
    const now = Date.now();
    attempts = attempts.filter(time => now - time < 60_000);
    if (attempts.length >= 3) return onFailure();
    attempts.push(now);
    // Let the remaining exit listeners run. Only load the bundled document.
    await Promise.resolve();
    if (!active()) return;
    try {
      await win.loadFile(file);
      if (active()) onReady();
    } catch (error) {
      if (active()) onFailure(error);
    }
  });
}

module.exports = { navigation, validBounds, fitToDisplay, watchRenderer };
