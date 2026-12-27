const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const scenario = require('./helpers/app-scenario.cjs');

function editor(options = {}, commitEdits) {
  let quit;
  const window = Object.assign(new EventTarget(), {
    artemio: { commitEdits, onFlushEdits(fn) { quit = fn; } },
  });
  const document = new EventTarget();
  const script = require.resolve('../src/renderer/shared/autosave.js');
  vm.runInNewContext(fs.readFileSync(script, 'utf8'), { window, document, setTimeout, clearTimeout, Date });
  const labels = [];
  const queue = window.createArtemioAutosave({ ...options, status: text => labels.push(text) });
  return { ...queue, labels, quit, window };
}

test('autosave combines keystrokes, checkpoints continuous typing and drains on blur', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const queue = editor(), values = [];
  for (let i = 0; i < 10; i++) {
    queue.schedule('mode', () => values.push(i));
    t.mock.timers.tick(200);
  }
  await new Promise(setImmediate);
  assert.deepEqual(values, [9]);
  queue.schedule('mode', () => values.push(10));
  queue.window.dispatchEvent(new Event('blur'));
  await new Promise(setImmediate);
  assert.deepEqual(values, [9, 10]);
  assert.equal(queue.pending(), false);
  assert.equal(queue.labels.at(-1), 'Saved');
});

test('a concurrent flush waits for the final edit and for newly queued fields', async () => {
  const queue = editor(), first = Promise.withResolvers(), values = [];
  queue.schedule('text', async () => { values.push(1); await first.promise; });
  const flush = queue.flush('text');
  await new Promise(setImmediate);
  const quit = queue.quit();
  queue.schedule('text', () => values.push(2));
  queue.schedule('text', () => values.push(3));
  queue.schedule('mode', () => values.push(4));
  first.resolve();
  assert.ok(await quit);
  assert.ok(await flush);
  assert.deepEqual(values, [1, 3, 4]);
  assert.equal(queue.pending(), false);
});

test('failed commits retry only the disk write, never the successful creation', async () => {
  let writes = 0, creates = 0;
  const queue = editor({}, async () => ++writes > 1);
  queue.schedule('memory', () => { creates++; });
  assert.equal(await queue.flush(), false);
  assert.equal(queue.labels.at(-1), 'Changes not saved');
  assert.equal(await queue.quit(), true);
  assert.equal(creates, 1);
  assert.equal(writes, 2);
  assert.equal(queue.labels.at(-1), 'Saved');
});

test('invalid edits stay pending until corrected or discarded, independent edits still save', async () => {
  let busy = true;
  const queue = editor({ paused: key => key === 'mode' && busy });
  const writes = [];
  queue.schedule('mode', () => writes.push('mode'));
  queue.schedule('dictionary', () => false);
  queue.schedule('theme', () => writes.push('theme'));
  assert.equal(await queue.flush(), false);
  assert.deepEqual(writes, ['theme']);
  assert.ok(queue.pending('mode'));
  queue.cancel('dictionary');
  busy = false;
  assert.ok(await queue.flush());
  assert.deepEqual(writes, ['theme', 'mode']);
  assert.equal(queue.pending(), false);
});

test('shutdown accepts an acknowledgement only from the requested window', async () => {
  const h = scenario({ preserveTimers: true });
  const panel = h.application.windows.state.win.webContents;
  const requests = [];
  const dashboard = { send: (...args) => requests.push(args) };
  h.application.windows.state.dashboard = { webContents: dashboard, isDestroyed: () => false };
  panel.send = (...args) => requests.push(args);
  const quit = h.application.ipc.flushEdits();
  const reply = h.ipc.get('edits-flushed');
  const [[name, first], [, second]] = requests;
  assert.equal(name, 'flush-edits');
  assert.notEqual(first, second);
  reply({ sender: panel }, first, true);
  reply({ sender: dashboard }, first, false);
  reply({ sender: panel }, second, true);
  assert.equal(await quit, false);
  assert.equal(await h.ipc.get('commit-edits')({ sender: {} }), false);
});

test('late IPC messages from a closed dashboard cannot read the destroyed window', async () => {
  const h = scenario();
  h.application.windows.state.dashboard = {
    isDestroyed: () => true,
    get webContents() { throw new Error('Object has been destroyed'); },
  };
  const event = { sender: {} };
  assert.equal((await h.ipc.get('action')(event, 'search-history')).ok, false);
  assert.equal(await h.ipc.get('commit-edits')(event), false);
});
