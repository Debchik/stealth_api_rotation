const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { compileCapture } = require('./compile-capture.cjs');

process.chdir(path.resolve(__dirname, '..'));
for (const [source, binary] of [['pcm', 'PCMTests'], ['synthesis', 'SpeechTests']]) {
  const output = path.join('.build', binary);
  compileCapture('tests/native/' + source + '.swift', output);
  execFileSync(output, [], { stdio: 'inherit' });
}
