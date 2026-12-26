const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { runCommand } = require('../src/main/cli-commands.cjs');
const scenario = require('./helpers/app-scenario.cjs');

function fixture() {
  const app = scenario();
  const command = (...argv) => runCommand(app.application, argv);
  return { ...app, command };
}

test('CLI status reports the active session without disclosing chat or account contents', async () => {
  const { application, chat, command } = fixture();
  Object.assign(chat(), { draft: 'private draft', notes: 'private notes' });
  application.providers.state.account = { email: 'private@example.test' };
  const status = await command('status');
  assert.equal(status.sessionId, chat().id);
  assert.equal(status.provider, 'codex');
  assert.equal(status.connected, true);
  assert.equal(status.busy, false);
  assert.equal(status.recording, 'idle');
  assert.doesNotMatch(JSON.stringify(status), /private/);
});

test('CLI can export an inactive chat in place, then restore its conversation mode', async () => {
  const { chat, command } = fixture();
  const first = chat();
  first.notes = 'Saved conversation';
  assert.equal((await command('mode', 'interview')).mode, 'interview');
  const second = await command('new');
  assert.notEqual(second.sessionId, first.id);
  await command('mode', 'plain');
  const [saved] = await command('chats');
  assert.equal(saved.id, first.id);
  assert.equal(saved.active, false);
  assert.match((await command('export', saved.id)).text, /Saved conversation/);
  assert.equal(chat().id, second.sessionId);
  await assert.rejects(command('chat', 'missing'));
  assert.equal(chat().id, second.sessionId);
  const restored = await command('chat', first.id);
  assert.equal(restored.sessionId, first.id);
  assert.equal(restored.mode, 'interview');
});

test('CLI new leaves unsent drafts and attachments in the previous chat', async () => {
  const { chat, command } = fixture();
  const previous = chat();
  previous.draft = 'Unsent';
  previous.attachments.push({ kind: 'document', name: 'draft.txt', text: 'Private' });
  const fresh = await command('new');
  assert.notEqual(fresh.sessionId, previous.id);
  assert.ok(!chat().draft);
  assert.equal(chat().attachments.length, 0);
  assert.equal((await command('new')).sessionId, fresh.sessionId);
  await command('chat', previous.id);
  assert.equal(chat().draft, 'Unsent');
  assert.equal(chat().attachments[0].name, 'draft.txt');
});

test('CLI recording commands are idempotent and finish a paused session only once', async () => {
  const { audio, chat, command } = fixture();
  const events = [];
  Object.assign(audio, {
    usesCodex: () => false, engineLabel: () => 'Fixture',
    async start() { events.push('start'); audio.emit('listening', true); },
    async stop() { events.push('stop'); audio.emit('listening', false); },
    async drain() { events.push('drain'); },
  });
  for (const [action, expected] of [['start', 'recording'], ['pause', 'paused'], ['stop', 'idle']]) {
    assert.equal((await command('record', action)).recording, expected);
    const count = events.length;
    assert.equal((await command('record', action)).recording, expected);
    assert.equal(events.length, count);
  }
  assert.equal(events.filter(event => event === 'start').length, 1);
  assert.equal(events.filter(event => event === 'drain').length, 1);
  assert.ok(chat().endedAt);
});

test('CLI refuses to start recording during setup, Live or another audio operation', async () => {
  const { application, command } = fixture();
  const recording = application.recording.state;
  const dispatched = [];
  application.actions.action = async name => dispatched.push(name);
  recording.permissionsOnboarding = true;
  await assert.rejects(command('record', 'start'));
  recording.permissionsOnboarding = false;
  recording.audioBusy = true;
  await assert.rejects(command('record', 'start'));
  recording.audioBusy = false;
  application.live.liveStatus = () => ({ phase: 'connected' });
  await assert.rejects(command('record', 'start'));
  assert.deepEqual(dispatched, []);
});

test('CLI ask handles both inline and delayed provider completion, including failed turns', async () => {
  const { calls, chat, codex, command, complete } = fixture();
  const send = codex.ask;
  codex.ask = async () => complete({ text: 'First answer' });
  assert.equal((await command('ask', 'First')).text, 'First answer');
  codex.ask = send;
  const second = command('ask', 'Второй вопрос');
  await nextTurn();
  assert.equal(calls.at(-1).text, 'Второй вопрос');
  assert.equal((await command('status')).busy, true);
  await assert.rejects(command('new'));
  codex.emit('delta', 'New ');
  complete({ text: 'answer' });
  assert.equal((await second).text, 'New answer');
  assert.equal(chat().messages.at(-1).state, 'completed');
  codex.ask = async () => complete({ status: 'failed' });
  await assert.rejects(command('ask', 'Third'));
});

test('CLI ask respects a declined request preview without sending anything', async () => {
  const { action, application, calls, chat, command } = fixture();
  application.settings.state.preferences.previewRequests = true;
  const rejected = assert.rejects(command('ask', 'Question'));
  await nextTurn();
  const { id } = application.answers.state.requestPreview;
  await action('resolve-request-preview', { id, send: false });
  await rejected;
  assert.equal(calls.length, 0);
  assert.equal(chat().messages.length, 0);
});

test('CLI cancel interrupts a pending answer and never returns partial text as success', async () => {
  const { chat, codex, command, complete } = fixture();
  codex.interrupt = async () => complete({ status: 'interrupted' });
  const rejected = assert.rejects(command('ask', 'Question'));
  await nextTurn();
  codex.emit('delta', 'Unfinished');
  await command('cancel');
  await rejected;
  assert.equal(chat().messages.at(-1).state, 'interrupted');
  assert.equal((await command('status')).busy, false);
});

test('Disconnecting a CLI caller releases its listeners and the desktop can still finish the answer', async () => {
  const { application, chat, codex, complete } = fixture();
  const controller = new AbortController();
  const listeners = () => ['completed', 'disconnected'].map(name => codex.listenerCount(name));
  const before = listeners();
  const result = runCommand(application, ['ask', 'Question'], controller.signal);
  await nextTurn();
  assert.equal(chat().messages.at(-1).state, 'working');
  controller.abort();
  await assert.rejects(result, { name: 'AbortError' });
  assert.deepEqual(listeners(), before);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  complete({ text: 'Finished in the desktop app' });
  assert.equal(chat().messages.at(-1).state, 'completed');
});

test('CLI never exports or switches away from an incognito chat', async () => {
  const { action, chat, command } = fixture();
  await action('new-incognito');
  chat().notes = 'Private notes';
  assert.equal(chat().incognito, true);
  await assert.rejects(command('export'), /incognito/);
  await assert.rejects(command('new'), /incognito/);
  assert.equal(chat().incognito, true);
});

test('CLI refuses to quit with pending work or uncommitted edits', async () => {
  const { application, command } = fixture();
  let requests = 0;
  application.lifecycle.requestQuit = async options => {
    requests++;
    assert.equal(options.interactive, false);
    return false;
  };
  application.recording.state.sessionRunning = true;
  await assert.rejects(command('quit'), /recording/);
  assert.equal(requests, 0);
  application.recording.state.sessionRunning = false;
  await assert.rejects(command('quit'), /unsaved/);
  assert.equal(requests, 1);
});

test('model and mode listings include only user-facing choices', async () => {
  const { application, command } = fixture();
  application.providers.state.models.push({ model: 'next', displayName: 'Next', internal: 'secret' });
  application.providers.state.models.push({ model: '', displayName: 'Profile default' });
  await command('model', 'next');
  const models = await command('models');
  assert.ok(models.every(item => item.id));
  assert.equal(models.find(item => item.active).id, 'next');
  assert.doesNotMatch(JSON.stringify(models), /secret/);
  assert.equal((await command('modes')).find(item => item.active).id, 'general');
  await assert.rejects(command('model', 'unknown'));
  assert.equal((await command('status')).model, 'next');
});
