// Explicit check with known speech. Only counts from the active session are printed.
const { setTimeout: wait } = require('node:timers/promises');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { readHistory } = require('../../src/main/history-database.cjs');

async function check(expression, source) {
  const pattern = new RegExp(expression || 'college|graduation|three stories|connecting the dots', 'i');
  const directory = process.env.ARTEMIO_DATA_DIR || join(homedir(), 'Library/Application Support/Artёmio');
  const end = Date.now() + 25000;
  for (;;) {
    const saved = readHistory(directory);
    const current = saved?.sessions.find(session => session.id === saved.activeId);
    const words = [];
    for (const segment of current?.transcript || []) {
      if (segment.source === source) words.push(segment.text);
    }
    const count = words.length + ' ' + source + ' segments; ';
    if (words.length >= 2 && pattern.test(words.join(' '))) {
      console.log('PASS: ' + count + 'expected speech recognized.');
      return;
    }
    await wait(500);
    if (Date.now() >= end) throw new Error('Live capture failed: ' + count + 'expected speech not recognized.');
  }
}

check(process.argv[2], process.argv[3] || 'Computer').catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
