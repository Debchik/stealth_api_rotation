// Run from the repository root with electron tests/smoke/stream-renderer.cjs
const { app, BrowserWindow, ipcMain } = require('electron');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { setTimeout: wait } = require('node:timers/promises');
const scenario = require('../helpers/app-scenario.cjs');
fs.mkdirSync('.build', { recursive: true });
const profile = fs.mkdtempSync(path.resolve('.build', 'render-benchmark-'));
app.setPath('userData', profile);
app.dock?.hide();

function usage(pid) {
  const [stamp, rss] = execFileSync('/bin/ps', ['-o', 'time=,rss=', '-p', String(pid)], { encoding: 'utf8' }).trim().split(/\s+/);
  return { cpuMs: Math.round(stamp.split(':').reduce((n, s) => 60 * n + Number(s), 0) * 1000), rssKiB: Number(rss) };
}

async function measure() {
  const h = scenario();
  const state = h.snapshot();
  state.busy = true;
  const streamId = 12;
  state.session.messages = [{ role: 'assistant', state: 'working', streamId, text: 'Start.\n\n' }];
  const win = new BrowserWindow({ show: false, width: 690, height: 630, frame: false,
    webPreferences: { backgroundThrottling: false, preload: path.resolve('src/main/preload.cjs') } });
  const wc = win.webContents;
  ipcMain.handle('snapshot', () => state);
  ipcMain.handle('action', () => ({ ok: true }));
  ipcMain.handle('save-draft', () => true);
  const errors = [];
  wc.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  await win.loadFile(path.resolve('src/renderer/panel/index.html'));
  await wait(400);
  const js = code => wc.executeJavaScript(code);
  const target = 'document.querySelector("#messages .markdown")';
  assert.match(await js(target + '.textContent'), /Start/);
  const packet = { sessionId: state.session.id, streamId, list: 'messages', index: 0 };
  const pid = wc.getOSProcessId();
  let length = state.session.messages[0].text.length;
  wc.send('answer-start', packet);
  const before = usage(pid);
  const started = Date.now();
  let peak = before.rssKiB;
  const batches = 160;
  for (let i = 1; i <= batches; i++) {
    const chunk = '**Step ' + i + '** — ' + 'Compute a value, then update the total. '.repeat(3) +
      (i % 3 ? '\n\n' : '\n\n```js\nconst value = ' + i + ';\nconsole.log(value);\n```\n\n');
    wc.send('answer-delta', { ...packet, offset: length, chunk });
    length += chunk.length;
    state.session.messages[0].text += chunk;
    await wait(25);
    if (i % 10 === 0) peak = Math.max(peak, usage(pid).rssKiB);
  }
  for (let i = 0; i < 250 && !await js(target + '.textContent.includes("Step 160")'); i++) await wait(50);
  assert.equal(await js(target + '.querySelectorAll("strong").length'), batches);
  assert.equal(await js(target + '.querySelectorAll("pre code").length'), 53);
  const after = usage(pid);
  const durationMs = Date.now() - started;
  wc.send('answer-complete', { ...packet, status: 'completed', length });
  state.session.messages[0].state = 'completed';
  delete state.session.messages[0].streamId;
  state.busy = false;
  wc.send('state', state);
  await wait(280);
  assert.equal(await js(target + '.querySelectorAll(".code-run").length'), 53);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ batches, length, durationMs, cpuMs: after.cpuMs - before.cpuMs,
    beforeKiB: before.rssKiB, afterKiB: after.rssKiB, peakKiB: Math.max(peak, after.rssKiB) }));
  win.destroy();
}
app.whenReady().then(measure).then(() => app.quit(), error => { console.error(error); app.exit(1); });
app.on('quit', () => { fs.rmSync(profile, { force: true, recursive: true }); });
