const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { compileCapture } = require('./compile-capture.cjs');
const { compileWindowFocus } = require('./compile-window-focus.cjs');

process.chdir(path.resolve(__dirname, '..'));
const { rememberApplication } = require(path.resolve(compileWindowFocus()));
assert.equal(typeof rememberApplication, 'function');
const intents = path.join('.build', 'DesktopIntentTests');
execFileSync('/usr/bin/xcrun', ['swiftc', '-parse-as-library', 'native/macos/DesktopIntents.swift',
  'tests/native/desktop-intents.swift', '-o', intents], { stdio: 'inherit' });
execFileSync(intents, [], { stdio: 'inherit' });
for (const [source, binary] of [['pcm', 'PCMTests'], ['synthesis', 'SpeechTests']]) {
  const output = path.join('.build', binary);
  compileCapture('tests/native/' + source + '.swift', output);
  execFileSync(output, [], { stdio: 'inherit' });
}
