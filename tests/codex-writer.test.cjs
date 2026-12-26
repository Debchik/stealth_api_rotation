const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { CodexClient } = require('../src/providers/codex/client.cjs');
const scenario = require('./helpers/app-scenario.cjs');

const original = '019ac17c-1234-7000-8000-0123456789ab';
const copy = '019ac17c-1234-7000-8000-0123456789ac';
function conflict() {
  return Object.assign(new Error(`thread ${original} already has an active writer`), { code: -32600 });
}

async function linkedChat(response) {
  const app = scenario();
  const client = new CodexClient('/tmp');
  const rpc = client.rpc = new EventEmitter();
  client.watch(rpc);
  const calls = [], dialogs = [];
  let locked = true;
  rpc.request = async (method, params) => {
    calls.push({ method, params });
    if (method === 'thread/resume' && locked) throw conflict();
    if (method === 'thread/resume') return { thread: { id: params.threadId } };
    if (method === 'thread/fork') return { thread: { id: copy, forkedFromId: original } };
    if (method === 'thread/inject_items') return {};
    if (method === 'thread/unsubscribe') {
      rpc.emit('notification', { method: 'thread/closed', params });
      return { status: 'unsubscribed' };
    }
    assert.equal(method, 'turn/start');
    return { turn: { id: 'turn' } };
  };
  app.electron.dialog.showMessageBox = async (_window, options) => {
    dialogs.push(options);
    if (response === 0) locked = false;
    return { response };
  };
  app.codex.readCodexThread = async id => ({ id, title: 'Linked chat', model: 'fixture' });
  app.codex.ask = request => client.ask(request);
  for (const event of ['thread', 'completed']) client.on(event, (...args) => app.codex.emit(event, ...args));
  app.run(`
    preferences.uiLocale = 'ru';
    materialProfiles = [{ id: 'work', name: 'Work' }];
    contextItems = [{ name: 'Project', text: 'Project background', enabled: true, profileId: 'work' }];
    knowledgeBase.indexDocument('work-doc', 'work.txt', 'Velvet subscriptions cost 42 credits.', 'work');
  `);
  await app.action('use-codex-chat', original);
  await app.action('material-profile', 'work');
  app.speak('How much do Velvet subscriptions cost?', { id: 'speech', source: 'Me' });
  return { app, client, calls, dialogs };
}

test('a busy Codex chat can resume in place with one copy of the pending speech and materials', async () => {
  const { app, calls, dialogs } = await linkedChat(0);
  await app.send({ kind: 'assist' });
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].message, /другом/);
  assert.deepEqual(calls.map(c => c.method), ['thread/resume', 'thread/resume', 'thread/inject_items', 'turn/start']);
  assert.ok(calls.every(c => c.params.threadId === original));
  assert.match(calls[2].params.items[0].content[0].text, /Project background/);
  assert.match(calls[3].params.input[0].text, /42 credits.*How much/s);
  assert.equal(app.chat().messages.length, 2);
  assert.equal(app.chat().sentTranscriptKeys.length, 1);
});

test('only an explicit copy choice redirects the linked chat and subsequent messages', async () => {
  const { app, client, calls, dialogs } = await linkedChat(1);
  await app.send({ kind: 'assist' });
  assert.deepEqual(calls.map(c => c.method), ['thread/resume', 'thread/fork', 'thread/inject_items', 'turn/start']);
  assert.equal(calls[1].params.threadId, original);
  assert.equal(calls[1].params.sandbox, 'read-only');
  assert.equal(calls[1].params.deferGoalContinuation, true);
  assert.equal(calls[2].params.threadId, copy);
  assert.match(calls[2].params.items[0].content[0].text, /Project background/);
  assert.equal(calls[3].params.threadId, copy);
  assert.match(calls[3].params.input[0].text, /42 credits.*How much/s);
  assert.equal(app.chat().codexTarget.id, copy);
  assert.equal(app.chat().providerState.codex.threadId, copy);
  assert.equal(app.chat().materialProfileId, 'work');
  assert.equal(app.chat().codexTarget.model, 'fixture');
  assert.match(app.chat().title, /Копия/);
  client.rpc.emit('notification', { method: 'turn/completed', params: { threadId: copy, turn: { id: 'turn', status: 'completed' } } });
  await app.send('Continue');
  assert.equal(dialogs.length, 1);
  assert.ok(calls.slice(2).every(c => c.params.threadId === copy));
  assert.equal(calls.at(-1).method, 'turn/start');
});

test('cancelling a writer conflict preserves the link and unsent material for retry', async () => {
  const { app, calls, dialogs } = await linkedChat(2);
  app.chat().attachments.push({ id: 'a', path: '/a.png' });
  await assert.rejects(app.send({ kind: 'assist' }), /another/);
  assert.equal(dialogs[0].cancelId, 2);
  assert.deepEqual(calls.map(c => c.method), ['thread/resume']);
  assert.equal(app.chat().codexTarget.id, original);
  assert.equal(app.chat().sentTranscriptKeys.length, 0);
  assert.equal(app.chat().attachments.length, 1);
  assert.match(app.chat().messages.at(-1).error.key, /another/);
  assert.equal(app.snapshot().busy, false);
});

test('background replies report the writer conflict without prompting or branching', async () => {
  const { app, calls, dialogs } = await linkedChat(1);
  await assert.rejects(app.run("ask({ text: 'Question' }, [], { automatic: true })"), /another/);
  assert.equal(dialogs.length, 0);
  assert.deepEqual(calls.map(c => c.method), ['thread/resume']);
  assert.equal(app.chat().codexTarget.id, original);
});

test('leaving a linked chat releases the idle writer so another client can resume it', async () => {
  const { app, client, calls } = await linkedChat(0);
  app.codex.releaseCodexThread = id => client.releaseThread(id);
  await app.send('Continue');
  await client.releaseThread(original);
  assert.equal(calls.at(-1).method, 'turn/start');
  client.rpc.emit('notification', { method: 'turn/completed', params: { threadId: original, turn: { id: 'turn', status: 'completed' } } });
  await app.action('new');
  assert.equal(calls[1].params.config.thread_unload_delay_secs, 0);
  assert.deepEqual(calls.at(-1), { method: 'thread/unsubscribe', params: { threadId: original } });
  assert.equal(client.thread, null);
  await app.action('use-codex-chat', original);
  await app.send('Next question');
  assert.equal(calls.at(-3).method, 'thread/resume');
  assert.match(calls.at(-2).params.items[0].content[0].text, /Project background/);
});

test('deleting the active linked chat releases the Codex writer', async () => {
  const { app, client, calls } = await linkedChat(0);
  app.codex.releaseCodexThread = id => client.releaseThread(id);
  await app.send('Continue');
  client.rpc.emit('notification', { method: 'turn/completed', params: { threadId: original, turn: { id: 'turn', status: 'completed' } } });
  app.electron.dialog.showMessageBox = async () => ({ response: 1 });
  await app.action('delete-history', [app.chat().id]);
  assert.deepEqual(calls.at(-1), { method: 'thread/unsubscribe', params: { threadId: original } });
  assert.equal(client.thread, null);
});

test('unexpected resume IDs and unrelated RPC errors never redirect the question', async () => {
  for (const result of [{ thread: { id: copy } }, new Error('thread not found')]) {
    const { app, client, dialogs } = await linkedChat(1);
    client.rpc.request = async method => {
      assert.equal(method, 'thread/resume');
      if (result instanceof Error) throw result;
      return result;
    };
    await assert.rejects(app.send('Question'), /unavailable|not found/);
    assert.equal(dialogs.length, 0);
    assert.equal(app.chat().codexTarget.id, original);
  }
});

test('a failed copy leaves the original link intact and never sends the question', async () => {
  const { app, client, calls } = await linkedChat(1);
  const request = client.rpc.request;
  client.rpc.request = async (method, params) => {
    if (method === 'thread/fork') throw new Error('RPC failed');
    return request(method, params);
  };
  await assert.rejects(app.send('Question'), /could not create a copy/i);
  assert.equal(app.chat().codexTarget.id, original);
  assert.deepEqual(calls.map(c => c.method), ['thread/resume']);
  assert.equal(app.chat().sentTranscriptKeys.length, 0);
});
