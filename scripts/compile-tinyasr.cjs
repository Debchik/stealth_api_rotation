const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// Build the tinyasr speech worker (native/tinyasr) for macOS and stage it in
// .build/ so the packager can ship it as an extra resource. Returns the staged
// path, or null on non-macOS / when cargo is unavailable (dev builds only).
function ensureTarget(target) {
  try { execFileSync('rustup', ['target', 'add', target], { stdio: 'ignore' }); } catch {}
}

function compileTinyAsr({ required = false } = {}) {
  if (process.platform !== 'darwin') return null;
  const root = path.resolve(__dirname, '..');
  const manifest = path.join(root, 'native', 'tinyasr', 'Cargo.toml');
  const target = path.join(root, '.build', 'tinyasr-worker');
  ensureTarget('aarch64-apple-darwin');
  try {
    execFileSync('cargo', ['build', '--release', '--locked', '--target', 'aarch64-apple-darwin', '--manifest-path', manifest], {
      stdio: 'inherit',
      // The harness injects a partial GIT_CONFIG_* set that breaks cargo's git fetch.
      env: {
        ...process.env, GIT_CONFIG_COUNT: '0',
        // check-bundle-paths.py rejects the builder's home path embedded in panic locations.
        RUSTFLAGS: `--remap-path-prefix=${require('node:os').homedir()}=/build-home --remap-path-prefix=${root}=/build`,
      },
    });
  } catch (error) {
    if (required) throw error;
    console.warn('tinyasr-worker not built (cargo unavailable or build failed); tinyASR engine will be unavailable in this build.');
    return null;
  }
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, 'native', 'tinyasr', 'target', 'aarch64-apple-darwin', 'release', 'tinyasr-worker'), target);
    fs.chmodSync(target, 0o755);
  } catch (error) {
    if (required) throw error;
    console.warn('tinyasr-worker artifact was not produced; tinyASR engine will be unavailable in this build.');
    return null;
  }
  return target;
}

// Cross-build the worker for Windows (x64 via MinGW on macOS/Linux hosts,
// native on Windows). Returns the staged .exe path or null when the
// toolchain is unavailable and `required` is false.
function compileTinyAsrWindows(arch = 'x64', { required = false } = {}) {
  const root = path.resolve(__dirname, '..');
  const manifest = path.join(root, 'native', 'tinyasr', 'Cargo.toml');
  const target = process.platform === 'win32'
    ? (arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc')
    : (arch === 'arm64' ? 'aarch64-pc-windows-gnu' : 'x86_64-pc-windows-gnu');
  // electron-packager copies extraResource by basename; the app expects
  // exactly `tinyasr-worker.exe` in Resources/ on every platform.
  const output = path.join(root, '.build', 'tinyasr-worker.exe');
  ensureTarget(target);
  const env = { ...process.env, GIT_CONFIG_COUNT: '0' };
  if (process.platform !== 'win32') {
    env.CC = arch === 'arm64' ? 'aarch64-w64-mingw32-gcc' : 'x86_64-w64-mingw32-gcc';
    env.CXX = arch === 'arm64' ? 'aarch64-w64-mingw32-g++' : 'x86_64-w64-mingw32-g++';
    env.AR = arch === 'arm64' ? 'aarch64-w64-mingw32-ar' : 'x86_64-w64-mingw32-ar';
    env.RUSTFLAGS = `${process.env.RUSTFLAGS ?? ''} --remap-path-prefix=${require('node:os').homedir()}=/build-home --remap-path-prefix=${root}=/build`.trim();
  }
  try {
    execFileSync('cargo', ['build', '--release', '--locked', '--target', target, '--manifest-path', manifest], {
      stdio: 'inherit', env,
    });
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.copyFileSync(path.join(root, 'native', 'tinyasr', 'target', target, 'release', 'tinyasr-worker.exe'), output);
    fs.chmodSync(output, 0o755);
    return output;
  } catch (error) {
    if (required) throw error;
    console.warn('tinyasr-worker.exe was not built; the tinyASR engine will be unavailable in this Windows build.');
    return null;
  }
}

if (require.main === module) compileTinyAsr({ required: true });
module.exports = { compileTinyAsr, compileTinyAsrWindows };
