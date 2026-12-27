const { spawn } = require('node:child_process');
const path = require('node:path');
const { readJsonLines } = require('../../shared/json-lines.cjs');
const { isHexColor } = require('../../shared/themes.js');

const python = '/usr/bin/python3';
const args = ['-I', '-B', path.join(__dirname, 'linux-desktop.py')];

function linuxDesktop(env) {
  const names = (env.XDG_CURRENT_DESKTOP || env.XDG_SESSION_DESKTOP || env.DESKTOP_SESSION || '').toLowerCase().split(':');
  if (names.includes('kde') || names.includes('plasma') || env.KDE_FULL_SESSION === 'true') return 'kde';
  if (names.includes('gnome') || names.includes('ubuntu') || names.includes('gnome-classic')) return 'gnome';
}

// Serialize changes so a slow "on" cannot undo a later high-contrast switch.
function createBlur({ desktop, nativeWayland, panelSurface, runFile }) {
  let pending = Promise.resolve();
  return (window, enabled) => {
    if (desktop !== 'kde') return;
    if (nativeWayland) return panelSurface?.blur(window, enabled);
    pending = pending.then(() => {
      if (window.isDestroyed()) return;
      const handle = window.getNativeWindowHandle?.();
      if (!Buffer.isBuffer(handle) || handle.length < 4) return;
      const xid = handle.readUInt32LE();
      if (!xid) return;
      return runFile(python, [...args, 'blur', String(xid), enabled ? 'on' : 'off'], { timeout: 2000 });
    }).catch(() => {}); // Optional python3-xlib or X server unavailable.
    return pending;
  };
}

function watchAdwaita(receive, start = spawn) {
  const child = start(python, [...args, 'style'], { stdio: ['pipe', 'pipe', 'ignore'] });
  let active = true;
  const reader = readJsonLines(child.stdout, ({ dark, highContrast, accent }) => {
    if (active && (dark === null || typeof dark === 'boolean') && typeof highContrast === 'boolean' &&
        (accent === '' || isHexColor(accent))) receive({ dark, highContrast, accent });
  });
  child.on('error', () => {}); // The close event restores Electron's defaults.
  child.on('close', () => {
    reader.close();
    if (active) receive(undefined);
    active = false;
  });
  return () => {
    if (!active) return;
    active = false;
    reader.close();
    child.kill();
  };
}

module.exports = { linuxDesktop, createBlur, watchAdwaita };
