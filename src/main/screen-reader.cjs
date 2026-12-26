const { execFile, spawn } = require('node:child_process');
const { readJsonLines } = require('../shared/json-lines.cjs');

// The scheduler owns a single in-flight read. Nothing goes through the file
// attachment or document-import paths, including on Windows and Linux.
function createScreenReader({ macOS, captureBinary }) {
  let child, pending, timer;

  function finish(text) {
    clearTimeout(timer);
    pending?.(text);
    pending = undefined;
  }

  function close() {
    const running = child;
    child = undefined;
    if (running?.pid && running.exitCode === null && !running.signalCode) running.kill();
    finish();
  }

  function vision(jpeg) {
    if (!captureBinary) return;
    const starting = !child;
    if (starting) {
      const process = spawn(captureBinary, ['--screen-ocr'], { stdio: ['pipe', 'pipe', 'ignore'] });
      child = process;
      const reader = readJsonLines(process.stdout, result => {
        if (child === process) finish(result.text);
      });
      const stopped = () => {
        reader.close();
        if (child === process) close();
      };
      process.stdin.on('error', stopped);
      process.once('error', stopped);
      process.once('close', stopped);
    }
    return new Promise(resolve => {
      pending = resolve;
      // First use may need to initialize Vision models before processing a frame.
      timer = setTimeout(close, starting ? 30000 : 8000).unref();
      child.stdin.write(jpeg.toString('base64') + '\n');
    });
  }

  function tesseract(jpeg) {
    return new Promise(resolve => {
      const options = { timeout:8000, windowsHide:true, maxBuffer:256*1024,
        env:{...process.env, OMP_THREAD_LIMIT:'1'} };
      const running = execFile('tesseract', ['stdin','stdout','-l','eng+rus'], options, (error, text) => {
        if (child === running) child = undefined;
        resolve(error ? undefined : text);
      });
      child = running;
      running.stdin.on('error', () => {});
      running.stdin.end(jpeg);
    });
  }

  return { read: macOS ? vision : tesseract, close, unavailable:macOS ? 'unavailable' : 'tesseract' };
}

module.exports = { createScreenReader };
