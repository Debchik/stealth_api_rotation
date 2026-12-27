const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setImmediate: tick } = require('node:timers/promises');
const scenario = require('./helpers/app-scenario.cjs');

function setup(generate) {
  const app = scenario();
  app.codex.generateText = generate;
  const sessionId = app.chat().id;
  const task = (operation, fields = {}) => app.action('background-task', { sessionId, operation, ...fields });
  const start = text => task('start', { text, provider: 'codex', model: 'fixture' });
  return { app, task, start };
}

test('agents can break down a text task without reading or overwriting the chat or recording', async () => {
  const calls = [];
  const { app, task, start } = setup(async request => {
    calls.push(request);
    return calls.length === 1 ? 'NEXT: Check the result\nDraft' : 'Done!';
  });
  const session = app.chat();
  session.draft = 'sensitive';
  session.codexProject = { folders: ['sensitive'] };
  app.speak('sensitive');
  app.run('listening = true; busy = true');
  assert.equal(await start('Prepare a checklist'), true);
  await tick();
  const [entry] = await task('list');
  assert.equal(entry.result, 'Done!');
  assert.equal(entry.step, 2);
  assert.equal(entry.status, 'done');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].incognito, true);
  assert.equal(calls[0].model, 'fixture');
  assert.doesNotMatch(JSON.stringify(calls), /sensitive/);
  assert.deepEqual(JSON.parse(calls[1].text).work, [{ result: 'Draft', next: 'Check the result' }]);
  assert.equal(session.messages.length, 0);
  assert.equal(session.draft, 'sensitive');
  assert.equal(app.run('listening && busy'), true);
  assert.equal(app.snapshot().backgroundTasks.pending, 0);
  assert.doesNotMatch(JSON.stringify(app.snapshot()), /Prepare a checklist/);
  assert.equal(await task('remove', { id: entry.id }), true);
  assert.deepEqual(await task('list'), []);
});

test('each step waits for preview approval, including after closing and reopening the task list', async () => {
  let calls = 0;
  const { app, task, start } = setup(async () => { calls++; return 'NEXT: Review\nDraft'; });
  app.run('preferences.previewRequests = true');
  await start('Review this');
  const [{ id, preview, step }] = await task('list');
  assert.match(preview, /Review this/);
  assert.equal(calls, 0);
  assert.equal(await task('approve', { id, step }), true);
  await tick();
  assert.equal(calls, 1);
  assert.equal((await task('list'))[0].status, 'preview');
  assert.equal(await task('approve', { id, step }), false);
  assert.equal(await task('cancel', { id }), true);
  await tick();
  assert.equal(calls, 1);
  const [result] = await task('list');
  assert.equal(result.preview, undefined);
  assert.equal(result.status, 'cancelled');
});

test('cancellation discards late results, skips queued tasks and never interrupts a foreground answer', async () => {
  const pending = Promise.withResolvers();
  let signal, calls = 0;
  const { app, task, start } = setup(request => { signal = request.signal; calls++; return pending.promise; });
  await start('first');
  await start('second');
  const [first, second] = await task('list');
  assert.equal(first.status, 'working');
  assert.equal(second.status, 'queued');
  assert.equal(await task('remove', { id: first.id }), false);
  await task('cancel', { id: second.id });
  app.application.backgroundTasks.cancelAll();
  assert.equal(signal.aborted, true);
  pending.resolve('too late');
  await tick();
  assert.equal(calls, 1);
  assert.ok((await task('list')).every(item => !item.result && item.status === 'cancelled'));
});

test('agent loops end at four requests and errors let the next task proceed', async () => {
  let calls = 0;
  const { task, start } = setup(async () => {
    if (++calls === 1) throw new Error('confidential debug message');
    return 'NEXT: another round\nwork';
  });
  await start('failure');
  await start('loop');
  await tick();
  const [first, second] = await task('list');
  assert.equal(first.status, 'failed');
  assert.doesNotMatch(first.error, /confidential/);
  assert.equal(second.status, 'done');
  assert.equal(second.step, 4);
  assert.equal(calls, 5);
});

test('only the main frames of the dashboard and panel can request background tasks', async () => {
  const { app } = setup(() => assert.fail('Unexpected request'));
  const state = app.application.windows.state;
  state.dashboard = { webContents: { mainFrame: {} } };
  state.win.webContents.mainFrame = {};
  const list = (sender, senderFrame) => app.ipc.get('action')({ sender, senderFrame }, 'background-task',
    { operation: 'list', sessionId: app.chat().id });
  for (const sender of [state.win.webContents, state.dashboard.webContents]) {
    assert.equal((await list(sender, {})).ok, false);
    const result = await list(sender, sender.mainFrame);
    assert.equal(result.ok, true);
    assert.deepEqual(result.value, []);
  }
});

test('tasks reject untrusted windows, expired selections, invalid prompts and incognito sessions', async () => {
  const { app, task, start } = setup(() => assert.fail('Unexpected request'));
  for (const command of ['background-task', 'named-workspace']) {
    assert.equal((await app.ipc.get('action')({ sender: {} }, command, {})).ok, false);
  }
  for (const text of ['   ', 'x'.repeat(16001), {}, null]) assert.equal(await start(text), false);
  assert.equal(await task('start', { text: 'a', provider: 'codex', model: 'other' }), false);
  assert.equal(await task('list', { sessionId: 'stale' }), false);
  app.chat().incognito = true;
  assert.equal(await start('test'), false);
  assert.equal(await task('list'), false);
});

test('three parallel workers reserve slots before accepting a fourth task', async () => {
  const requests = [];
  const { task } = setup(() => new Promise(resolve => requests.push(resolve)));
  for (let i = 0; i < 4; i++) await task('start', { text: 'task ' + i, provider: 'codex', model: 'fixture', parallel: true });
  assert.equal(requests.length, 3);
  assert.equal((await task('list'))[3].status, 'queued');
  requests[1]('Ready');
  await tick();
  assert.equal(requests.length, 4);
  requests.forEach(resolve => resolve('Done'));
  await tick();
  assert.ok((await task('list')).every(item => item.status === 'done'));
});

test('saved tasks resume at the next step on request after restart', async t => {
  const dataDir = await require('./helpers/test-directory.cjs')(t, 'saved-task');
  const app = scenario({ dataDir });
  const blocked = Promise.withResolvers();
  app.codex.generateText = async ({ signal, text }) => {
    if (!JSON.parse(text).work.length) return 'NEXT: Finish\nDraft';
    blocked.resolve();
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  };
  await app.action('background-task', { operation: 'start', sessionId: app.chat().id,
    text: 'Long task', saved: true, model: 'fixture', provider: 'codex' });
  await blocked.promise;
  await app.application.backgroundTasks.close();
  const second = scenario({ dataDir });
  const tasks = second.application.backgroundTasks;
  const action = (operation, id) => second.action('background-task', { sessionId: second.chat().id, operation, id });
  await tasks.loadTasks();
  const [entry] = await action('list');
  assert.equal(entry.status, 'paused');
  assert.equal(entry.turns, 24);
  const done = Promise.withResolvers();
  second.codex.generateText = async ({ text }) => { done.resolve(JSON.parse(text)); return 'Finished'; };
  assert.equal(await action('resume', entry.id), true);
  assert.deepEqual((await done.promise).work, [{ result: 'Draft', next: 'Finish' }]);
  await tick();
  await tasks.close();
  assert.equal((await actionAfterRestart()).result, 'Finished');
  async function actionAfterRestart() {
    const third = scenario({ dataDir });
    await third.application.backgroundTasks.loadTasks();
    return (await third.action('background-task', { sessionId: third.chat().id, operation: 'list' }))[0];
  }
});
