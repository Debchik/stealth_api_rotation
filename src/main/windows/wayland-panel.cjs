const path = require('node:path');
const net = require('node:net');

// Only the optional packaged launcher provides a private surface endpoint.
function waylandPanel(app, env) {
  const marker = env.ARTEMIO_WL_PANEL;
  if (!/^[a-f0-9]{32}$/.test(marker) || !env.ARTEMIO_WL_ORIGINAL || !env.WAYLAND_DISPLAY) return;
  const endpoint = path.join(path.dirname(env.WAYLAND_DISPLAY), 'control');
  const original = env.ARTEMIO_WL_ORIGINAL;
  delete env.ARTEMIO_WL_PANEL;
  delete env.ARTEMIO_WL_ORIGINAL;
  // Providers, MCP servers and applications launched by the user get the
  // original display. Only Electron's browser process owns this connection.
  app.whenReady().then(() => { env.WAYLAND_DISPLAY = original; });
  let blur = false, holes = null, last, sending = false;
  function publish(win) {
    const data = JSON.stringify({ blur, holes }) + '\n';
    if (sending || last === data || !win || win.isDestroyed()) return;
    sending = true;
    const client = net.createConnection(endpoint);
    client.setTimeout(800, () => client.destroy());
    client.on('error', () => {});
    client.on('data', () => {
      last = data;
      if (!win.isDestroyed()) win.webContents.invalidate();
    });
    client.once('close', () => {
      sending = false;
      if (last === data) publish(win);
    });
    client.write(data);
  }
  return {
    identify(win) {
      // The endpoint consumes this marker before the compositor sees it.
      // Showing a previously hidden window can allocate a new xdg_toplevel.
      const title = win.getTitle();
      win.setTitle(marker);
      win.setTitle(title);
      win.webContents.invalidate();
    },
    blur(win, value) { blur = !!value; publish(win); },
    mask(win, rects) {
      if (rects !== null && (!Array.isArray(rects) || rects.length > 128 ||
          rects.some(row => !Array.isArray(row) || row.length !== 4 ||
            !row.every((v, i) => Number.isInteger(v) && v >= (i < 2 ? 0 : 1) && v <= 65535)))) return;
      holes = rects?.length ? rects : null;
      publish(win);
    },
  };
}

module.exports = { waylandPanel };
