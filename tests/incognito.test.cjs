const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { CodexClient } = require('../src/providers/codex/client.cjs');
const scenario = require('./helpers/app-scenario.cjs');
const testDirectory = require('./helpers/test-directory.cjs');

const secret = 'canaryIncognito842';

test('incognito stays out of SQLite, search, profile exports and recovery while open and after restart', async t => {
  const root = await testDirectory(t, 'incognito');
  const dataDir = path.join(root, 'profile');
  await fs.mkdir(dataDir);
  const app = scenario({ dataDir, fileSystem: fs, preserveTimers: true });
  const selected = app.chat();
  selected.title = 'Keep this conversation';
  app.run('newSession().title = "More recent chat"');
  await app.action('session', selected.id);
  app.run('startRecovery()');
  assert.equal(await app.run('flush()'), true);
  selected.draft = 'unsaved normal edit';
  const state = await app.action('start', { incognito: true });
  const sessionId = state.session.id;
  assert.equal(state.session.incognito, true);
  assert.equal(app.application.sessions.hasHistory(app.chat()), false);
  assert.notEqual(sessionId, selected.id);
  assert.equal(state.session.messages.length, 0);
  assert.equal(state.session.draft, undefined);
  app.audio.emit('transcript', { sessionId, source: 'Computer', at: 1, text: secret + ' spoken' });
  assert.equal(app.chat().transcript[0].text, secret + ' spoken');
  await app.ipc.get('save-draft')({}, { sessionId, text: secret + ' draft' });
  await app.action('save-teleprompter', { sessionId, text: secret + ' script' });
  await app.send({ text: secret + ' question' });
  app.codex.emit('delta', secret + ' streaming');
  assert.equal(await app.run('flush()'), true);
  app.complete({ text: ' answer' });
  app.chat().notes = secret + ' notes';
  app.run('preferences.uiLocale = "es"');
  assert.equal(await app.run('flush()'), true);
  assert.equal(app.snapshot().session.draft, secret + ' draft');
  assert.equal(app.snapshot().sessions.length, 2);
  assert.equal((await app.action('search-history', secret)).length, 0);
  assert.equal((await app.action('search-history', { query: secret, profileId: '' })).length, 0);
  assert.equal((await app.action('response-statistics', [sessionId])).length, 0);
  assert.equal(await app.action('branch-chat', { sessionId, messageIndex: 0 }), false);
  assert.equal(await app.action('save-memory', { sessionId, profileId: 'global', text: secret }), false);
  assert.equal(await app.action('export'), false);
  await assert.rejects(app.action('export-json', { scope: 'history', ids: [sessionId] }), /saved chat/);
  const filePath = path.join(root, 'export.json');
  app.electron.dialog.showSaveDialog = async () => ({ filePath });
  assert.equal(await app.action('export-json', { scope: 'profile' }), true);
  const exported = await fs.readFile(filePath, 'utf8');
  assert.equal(JSON.parse(exported).chats.length, 2);
  assert.ok(!exported.includes(secret) && !exported.includes(sessionId));
  app.run('sessionRunning = listening = true');
  assert.equal(await app.run('flush()'), true);
  assert.equal(app.run('captureRecovery()'), undefined);
  // Inspect the WAL before closing the writer. A later delete cannot hide a prior insert.
  for (const file of await fs.readdir(dataDir)) {
    if (!file.startsWith('history.sqlite')) continue;
    const bytes = await fs.readFile(path.join(dataDir, file));
    assert.ok(!bytes.includes(secret) && !bytes.includes(sessionId), file);
  }
  await app.run('closeHistory()');
  const reopened = scenario({ dataDir });
  await reopened.run('restoreHistory({})');
  reopened.run('restoreActiveSession()');
  assert.equal(reopened.chat().id, selected.id);
  assert.equal(reopened.chat().draft, 'unsaved normal edit');
  assert.equal(reopened.snapshot().preferences.uiLocale, 'es');
  assert.equal(reopened.run('startRecovery()'), false);
  assert.equal(reopened.run('sessionRunning'), false);
  reopened.run('finishRecovery()');
});

test('the history writer drops temporary records and their recovery metadata from a mixed snapshot', async () => {
  const app = scenario();
  const regular = app.chat();
  await app.action('new-incognito');
  const chat = app.chat();
  chat.draft = secret;
  await app.historyStore.write({
    sessions: [chat, regular], activeId: chat.id,
    recovery: { version: 1, sessionId: chat.id, mode: 'listen' },
  });
  const stored = await app.historyStore.load({});
  assert.deepEqual(stored.sessions.map(session => session.id), [regular.id]);
  assert.equal(stored.activeId, regular.id);
  assert.equal(stored.recovery, undefined);
});

test('private turns replay only the open chat and a stale send or transcript cannot enter another chat', async () => {
  const app = scenario();
  const original = app.chat();
  original.title = 'Normal chat';
  original.messages.push({ role: 'user', text: 'ordinary message' });
  await app.action('new-incognito');
  const sessionId = app.chat().id;
  const first = await app.send({ text: secret });
  assert.equal(first.ephemeral, true);
  assert.equal(first.incognito, true);
  assert.ok(!first.text.includes('ordinary message'));
  await assert.rejects(app.action('new'), /current answer/);
  app.complete({ thread: 'provider-id', text: 'first response' });
  assert.equal(app.chat().threadId, null);
  const followup = await app.send({ text: 'Explain further' });
  assert.equal(followup.threadId, null);
  assert.ok(followup.text.includes(secret) && followup.text.includes('first response'));
  app.complete({ text: 'second response' });
  await app.action('session', original.id);
  assert.equal(app.chat(), original);
  assert.equal(app.application.sessions.sessionById(sessionId), undefined);
  await app.ipc.get('save-draft')({}, { sessionId, text: secret });
  assert.equal(await app.action('ask', { sessionId, text: secret }), false);
  app.audio.emit('transcript', { sessionId, source: 'Computer', at: 2, text: secret });
  assert.ok(!JSON.stringify(app.chat()).includes(secret));
  await assert.rejects(app.action('session', sessionId), /not found/);
  const next = await app.send({ text: 'normal followup' });
  assert.ok(!next.ephemeral && !next.text.includes(secret));
  app.complete({ text: 'normal reply' });
  await app.run('flush()');
  const saved = await app.historyStore.load({});
  assert.equal(saved.sessions.length, 1);
  assert.equal(saved.sessions[0].messages.at(-1).text, 'normal reply');
});

test('ending a recording keeps private notes available without teaching profile memory', async () => {
  const app = scenario();
  app.run('preferences.autoNotes = preferences.knowledgeSearch = true');
  await app.action('automatic-memory', { profileId: 'global', enabled: true });
  const statement = 'I prefer concise answers.';
  assert.equal(typeof app.application.materials.prepareMemory(app.chat(), statement), 'function');
  await app.action('new-incognito');
  const session = app.chat();
  assert.equal(app.application.materials.prepareMemory(session, statement), undefined);
  app.audio.emit('transcript', { sessionId: session.id, source: 'Computer', at: 1, text: secret });
  await app.action('end-session');
  const request = app.calls.at(-1);
  assert.equal(request.ephemeral, true);
  assert.equal(request.incognito, true);
  assert.ok(request.text.includes(secret));
  app.complete({ text: secret + ' summary' });
  assert.equal(app.chat(), session);
  assert.ok(session.notes.includes(secret));
  await app.run('flush()');
  assert.ok(!JSON.stringify(await app.historyStore.load({})).includes(secret));
});

test('New meeting and Close both exit incognito even with no messages or only a draft', async () => {
  const app = scenario();
  await app.action('new-incognito');
  const first = app.chat();
  await app.action('start', { mini: true });
  assert.equal(app.chat(), first);
  await app.action('start', { newChat: true });
  assert.ok(!app.chat().incognito);
  await app.action('new-incognito');
  const id = app.chat().id;
  await app.ipc.get('save-draft')({}, { sessionId: id, text: secret });
  await app.action('close-chat', first.id);
  assert.equal(app.chat().id, id);
  await app.action('close-chat', id);
  assert.ok(!app.chat().incognito);
  assert.equal(app.chat().draft, undefined);
  assert.equal(app.snapshot().sessions.length, 0);
});

test('Codex opens a disposable thread and unsubscribes without publishing it as a saved chat', async () => {
  const client = new CodexClient('/tmp');
  const rpc = client.rpc = new EventEmitter();
  const calls = [];
  rpc.request = async (method, params) => {
    calls.push({ method, params });
    if (method === 'thread/start') return { thread: { id: 'temporary' } };
    if (method === 'turn/start') return { turn: { id: 'turn' } };
  };
  client.watch(rpc);
  client.thread = 'regular';
  client.on('thread', () => assert.fail('Unexpected persistent thread'));
  const result = await client.ask({ text: secret, threadId: null, ephemeral: true, incognito: true });
  assert.equal(result.threadId, undefined);
  assert.equal(calls[0].method, 'thread/start');
  assert.equal(calls[0].params.ephemeral, true);
  assert.equal(calls[1].params.threadId, 'temporary');
  rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'temporary', turn: { id: 'turn' } } });
  assert.equal(client.thread, null);
  assert.equal(client.instructionProfiles.has('temporary'), false);
  assert.deepEqual(calls.at(-1), { method: 'thread/unsubscribe', params: { threadId: 'temporary' } });
});

test('Live in incognito has no persistent thread, even after captions arrive', async () => {
  const app = scenario({ preserveTimers: true });
  await app.action('new-incognito');
  const session = app.chat();
  app.codex.runLive = async request => {
    assert.equal(request.ephemeral, true);
    assert.equal(request.threadId, null);
    request.onThread('disposable');
    request.onCaption('user', secret, true);
    request.onSdp('answer');
    await new Promise(resolve => request.signal.addEventListener('abort', resolve, { once: true }));
  };
  const id = await app.action('live-begin', session.id);
  assert.equal(await app.action('live-offer', { id, sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' }), 'answer');
  assert.equal(session.messages[0].text, secret);
  assert.equal(session.threadId, null);
  assert.equal(await app.run('flush()'), true);
  assert.ok(!JSON.stringify(await app.historyStore.load({})).includes(secret));
  await app.action('new');
  assert.ok(!app.snapshot().live && !app.chat().incognito);
  assert.equal(await app.run('flush()'), true);
  assert.ok(!JSON.stringify(await app.historyStore.load({})).includes(secret));
});
