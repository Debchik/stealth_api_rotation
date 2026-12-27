const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function compileWindowFocus() {
  const output = path.join('.build', 'ArtemioWindowFocus.node');
  fs.mkdirSync('.build', { recursive: true });
  // Node-API uses the headers shipped with Node and resolves symbols in Electron.
  const include = path.resolve(path.dirname(process.execPath), '../include/node');
  execFileSync('/usr/bin/xcrun', [
    'clang', '-O2', '-fobjc-arc', '-mmacosx-version-min=15.0', '-bundle', '-undefined', 'dynamic_lookup',
    '-framework', 'AppKit', '-framework', 'QuartzCore', '-I', include, 'native/macos/WindowFocus.m', '-o', output,
  ], { stdio: 'inherit' });
  return output;
}

if (require.main === module) compileWindowFocus();
module.exports = { compileWindowFocus };
