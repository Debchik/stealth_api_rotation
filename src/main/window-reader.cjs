const { join } = require('node:path');
const { externalWindow } = require('./capture-target.cjs');

const WINDOW_TEXT_LIMIT = 100_000;
const failures = new Set(['permission', 'protected', 'not-found', 'unsupported']);

// Keep document and selection separate at both boundaries. Requesting the
// selection must never implicitly attach the editor's complete contents.
async function readWindowText(environment, target, options) {
  const selection = options?.selection === true;
  const document = options?.document === true;
  if (!selection && !document) return {};
  if (target?.kind !== 'window' || typeof target.id !== 'string' || !externalWindow(target) ||
      Number(target.id.split(':')[1]) > 0xffffffff) return { unavailable: 'not-found' };

  const { macOS, windows, linux, wayland, runFile, captureBinary, root } = environment;
  const args = ['--window-text', target.id];
  if (selection) args.push('--selection');
  if (document) args.push('--document');
  let command = captureBinary;
  if (linux && !wayland) {
    command = '/usr/bin/python3';
    args.unshift('-I', '-B', join(root, 'src', 'knowledge', 'window_text_linux.py'));
  } else if (!macOS && !windows) return { unavailable: 'unsupported' };

  try {
    const { stdout } = await runFile(command, args, {
      windowsHide: true, timeout: 3500, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8',
    });
    const reply = JSON.parse(stdout);
    const result = {};
    if (reply.unavailable === 'too-large') result.unavailable = 'too-large';
    else if (reply.unavailable) return { unavailable: failures.has(reply.unavailable) ? reply.unavailable : 'unavailable' };
    for (const [key, requested] of Object.entries({ selection, document })) {
      if (!requested || typeof reply[key] !== 'string' || !reply[key]) continue;
      if (reply[key].length > WINDOW_TEXT_LIMIT) result.unavailable = 'too-large';
      else result[key] = reply[key];
    }
    // AXDocument is an application-supplied hint. Never open it here.
    if (macOS && document && typeof reply.path === 'string' && /^\/[^/]/.test(reply.path) &&
        !reply.path.includes('\0') && reply.path.length <= 4096) result.path = reply.path;
    return Object.keys(result).length ? result : { unavailable: 'unavailable' };
  } catch (error) {
    if (error.code === 'ENOENT') return { unavailable: 'unsupported' };
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { unavailable: 'too-large' };
    return { unavailable: 'unavailable' };
  }
}

module.exports = { readWindowText, WINDOW_TEXT_LIMIT };
