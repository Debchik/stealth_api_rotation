const testDirectory = require('./helpers/test-directory.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { DATABASE, readHistory } = require('../src/main/history-database.cjs');
const { HistoryStore } = require('../src/main/history-store.cjs');
const { selectedAnswer } = require('../src/conversation/answer-versions.cjs');

test('loading history upgrades legacy modes, interrupted messages and preferences', async t => {
  const directory = await testDirectory(t, 'history');
  const store = new HistoryStore(directory);
  t.after(() => store.close());
  const file = path.join(directory, 'history.json');
  const saved = {
    activeId: 'original',
    selectedProvider: 'claude',
    preferences: { knowledgeBase: false, screenUse: true, theme: 'old-theme', shortcuts: { assist: '' } },
    modes: [{
      id: 'custom', name: 'Custom', instructions: 'My prompt', context: ' Background ',
      files: [{ id: 'reference', name: 'Notes', text: 'Keep my notes' }],
    }],
    sessions: [{
      id: 'original', transcriptThreadId: 'voice-thread',
      messages: [{ role: 'assistant', kind: 'latest', state: 'working', text: 'Partial reply' }],
    }],
    audioPid: 'app-source',
    quickReplyAttachments: [[{ id: 'image' }], 'invalid'],
  };
  await fs.writeFile(file, JSON.stringify(saved));

  const restored = await store.load({ applicationAudio: false });
  assert.equal(restored.activeId, 'original');
  assert.equal(restored.selectedProvider, 'claude');
  assert.equal(restored.audioPid, '');
  assert.equal(restored.preferences.speechToText, 'gigaam');
  assert.equal(restored.preferences.theme, 'dark');
  assert.equal(restored.preferences.screenUse, false);
  assert.equal(restored.preferences.systemContext, false);
  assert.equal(restored.preferences.shortcuts.assist, '');
  assert.equal(restored.modes[0].instructions, 'My prompt');
  assert.equal(restored.modes[0].context, '');
  assert.deepEqual(restored.modes[0].files, []);
  assert.equal(restored.modes.find(mode => mode.id === 'exam').name, 'Exam');
  assert.deepEqual(restored.modes.map(mode => mode.id), [
    'custom', 'assessment', 'exam', 'exam-practice', 'project-defense', 'negotiations', 'troubleshooting', 'interpreter', 'plain',
  ]);
  assert.equal(restored.modeId, 'general');
  assert.deepEqual(restored.contextItems.map(({ name, text, enabled }) => [name, text, enabled]), [
    ['Custom background', 'Background', false],
    ['Notes', 'Keep my notes', false],
  ]);
  assert.deepEqual(restored.sessions[0], {
    id: 'original', threadId: 'voice-thread', conversationVersion: 2, transcript: [], attachments: [], sentTranscriptKeys: [],
    messages: [{ role: 'assistant', kind: 'latest', state: 'interrupted', text: 'Partial reply' }],
  });
  assert.deepEqual(restored.quickReplyAttachments.slice(0, 2), [[{ id: 'image' }], []]);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), saved);
});

test('upgrading a saved list does not duplicate new modes or reset their edited prompts', async t => {
  const directory = await testDirectory(t, 'history');
  const store = new HistoryStore(directory);
  t.after(() => store.close());
  await store.write({ modeId: 'exam', modes: [{ id: 'exam', name: 'My exam', instructions: 'My exam instructions' }] });
  const first = await store.load({ applicationAudio: false });
  assert.equal(first.modeId, 'exam');
  assert.equal(first.modes.find(mode => mode.id === 'exam').instructions, 'My exam instructions');
  const practice = first.modes.find(mode => mode.id === 'exam-practice');
  practice.instructions = 'Use my own practice questions';
  await store.write(first);
  const second = await store.load({ applicationAudio: false });
  assert.deepEqual(second.modes, first.modes);
});

test('history restores the selected version even if the latest regeneration was interrupted by a restart', async t => {
  const directory = await testDirectory(t, 'history');
  const store = new HistoryStore(directory);
  t.after(() => store.close());
  const first = { role: 'assistant', state: 'completed', text: 'First answer' };
  const second = { role: 'assistant', state: 'completed', text: 'Second answer' };
  const completed = { ...second, answerVersions: [first], selectedAnswerVersion: 0 };
  const working = { role: 'assistant', state: 'working', text: 'Partial replacement', answerVersions: [first, second], selectedAnswerVersion: 0 };
  await store.write({ sessions: [{ messages: [completed, working] }] });

  const { sessions } = await store.load({ applicationAudio: false });
  assert.deepEqual(sessions[0].messages, [completed, completed]);
  assert.deepEqual(selectedAnswer(sessions[0].messages[1]), first);
});

test('queued snapshots survive a failed SQLite transaction without losing the previous commit', async t => {
  const directory = await testDirectory(t, 'rollback');
  const store = new HistoryStore(directory);
  t.after(() => store.close());
  const state = { activeId: 'original', sessions: [{ id: 'chat', messages: [{ text: 'Before' }] }] };
  await store.write(state);
  const db = new DatabaseSync(path.join(directory, DATABASE));
  t.after(() => db.close());
  db.exec(`CREATE TRIGGER reject_bad_save BEFORE UPDATE ON settings
    WHEN new.name = 'activeId' AND new.payload = '"fail"'
    BEGIN SELECT RAISE(ABORT, 'disk error'); END`);
  state.activeId = 'fail';
  state.sessions[0].messages[0].text = 'Uncommitted';
  await assert.rejects(store.write(state), /disk error/);
  assert.equal(readHistory(directory).sessions[0].messages[0].text, 'Before');
  assert.deepEqual([...await store.candidates('before')], ['chat']);
  assert.deepEqual([...await store.candidates('uncommitted')], []);

  const failed = assert.rejects(store.write(state), /disk error/);
  state.activeId = 'second';
  state.sessions[0].messages[0].text = 'After';
  const success = store.write(state);
  state.activeId = 'changed after enqueue';
  state.sessions[0].messages.length = 0;
  await Promise.all([failed, success]);
  const saved = readHistory(directory);
  assert.equal(saved.activeId, 'second');
  assert.equal(saved.sessions[0].messages[0].text, 'After');
  assert.deepEqual([...await store.candidates('after')], ['chat']);
});

test('legacy history selects the last assistant thread before restoring an interrupted answer version', async t => {
  const assistant = { role: 'assistant', kind: 'latest', state: 'working', text: 'partial',
    answerVersions: [{ role: 'assistant', kind: 'assist', state: 'completed', text: 'prior' }] };
  const chat = { threadId: 'original', transcriptThreadId: 'voice', messages: [assistant, { role: 'user', text: 'draft' }] };
  const sessions = [
    chat, { ...chat, conversationVersion: 2 },
    { ...chat, messages: [assistant, { role: 'assistant', kind: 'screen' }] },
  ];
  const directory = await testDirectory(t, 'legacy');
  await fs.writeFile(path.join(directory, 'history.json'), JSON.stringify({ sessions }));
  const store = new HistoryStore(directory);
  t.after(() => store.close());
  const result = await store.load({ applicationAudio: false });
  assert.deepEqual(result.sessions.map(entry => entry.threadId), ['voice', 'original', 'original']);
  assert.deepEqual(result.sessions.map(entry => entry.transcriptThreadId), [undefined, 'voice', undefined]);
  for (const entry of result.sessions) {
    assert.equal(entry.conversationVersion, 2);
    assert.deepEqual(entry.messages[0], assistant.answerVersions[0]);
  }
});

test('failed history reads block autosave and exit writes until a successful reload', async t => {
  const directory = await testDirectory(t, 'recovery');
  const file = path.join(directory, 'history.json');
  const store = new HistoryStore(directory);
  t.after(() => store.close());
  for (const damaged of ['{"sessions":[', '{"sessions":[{"messages":[]},{}]}', '[]', '{"sessions":false}',
    '{"sessions":[{"messages":[],"noteFiles":{}}]}', '{"sessions":[{"messages":[],"noteFiles":null}]}',
    '{"sessions":[{"messages":[],"transcript":[null]}]}', '{"sessions":[{"messages":[],"transcriptReplies":{}}]}']) {
    await fs.writeFile(file, damaged);
    await assert.rejects(store.load({}));
    await assert.rejects(store.write({ sessions: [] }));
    assert.equal(await fs.readFile(file, 'utf8'), damaged);
  }
  await fs.writeFile(file, '{"sessions":[]}');
  await store.load({});
  await store.write({ activeId: 'recovered' });
  assert.equal((await store.load({})).activeId, 'recovered');
});

test('migration commits once, preserves the JSON backup and never revives deleted chats', async t => {
  const directory = await testDirectory(t, 'migration-once');
  const file = path.join(directory, 'history.json');
  const store = new HistoryStore(directory);
  t.after(() => store.close());
  const original = JSON.stringify({
    activeId: 'legacy', sessions: [{ id: 'legacy', messages: [{ text: 'Keep until deleted' }] }],
    contextItems: [{ id: 'item', text: 'словарь' }],
    pendingKnowledgeRemovals: ['12345678-1234-1234-1234-123456789abc'],
  });
  await fs.writeFile(file, original);
  await assert.rejects(store.write({}), /Load existing history/);
  const state = await store.load();
  const saved = readHistory(directory);
  assert.equal(saved.sessions[0].messages[0].text, 'Keep until deleted');
  assert.deepEqual(saved.contextItems, state.contextItems);
  assert.deepEqual(saved.pendingKnowledgeRemovals, [...state.pendingKnowledgeRemovals]);
  assert.deepEqual([...await store.candidates('deleted')], ['legacy']);
  await store.write({ ...state, sessions: [], activeId: undefined });
  await store.close();

  const reopened = new HistoryStore(directory);
  t.after(() => reopened.close());
  await assert.rejects(reopened.write({ sessions: [] }), /before writing/);
  assert.deepEqual((await reopened.load()).sessions, []);
  assert.equal((await reopened.candidates('deleted')).size, 0);
  assert.equal(await fs.readFile(file, 'utf8'), original);
});

test('bad legacy chat IDs leave the import uncommitted and retryable', async t => {
  const directory = await testDirectory(t, 'ids');
  const store = new HistoryStore(directory);
  t.after(() => store.close());
  const file = path.join(directory, 'history.json');
  for (const ids of [[1], ['a\0b'], ['\ud800'], ['same', 'same']]) {
    const original = JSON.stringify({ sessions: ids.map(id => ({ id, messages: [] })) });
    await fs.writeFile(file, original);
    await assert.rejects(store.load(), /chat ID/);
    await assert.rejects(store.write({ sessions: [] }));
    assert.equal(readHistory(directory), undefined);
    assert.equal(await fs.readFile(file, 'utf8'), original);
  }
  await fs.writeFile(file, '{"sessions":[{"messages":[]}]}');
  const saved = await store.load();
  assert.ok(saved.sessions[0].id);
  assert.equal(readHistory(directory).sessions[0].id, saved.sessions[0].id);
});

test('damaged or newer SQLite history blocks saving even if a legacy JSON file remains', async t => {
  const directory = await testDirectory(t, 'damaged-db');
  const store = new HistoryStore(directory);
  await store.write({ sessions: [{ id: 'db', messages: [{ text: 'SQLite' }] }] });
  await store.close();
  await fs.writeFile(path.join(directory, 'history.json'), '{"sessions":[]}');
  const file = path.join(directory, DATABASE);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA user_version=999');
  db.close();
  const next = new HistoryStore(directory);
  t.after(() => next.close());
  await assert.rejects(next.load(), /Unsupported history/);
  await assert.rejects(next.write({}), /Unsupported history/);
  const inspect = new DatabaseSync(file);
  assert.equal(inspect.prepare('PRAGMA user_version').get().user_version, 999);
  inspect.exec("PRAGMA user_version=1; DELETE FROM entries WHERE kind='messages'");
  inspect.close();
  await assert.rejects(next.load(), /Incomplete/);
  await assert.rejects(next.write({}), /Incomplete/);
});

test('WAL readers keep a stable view and only edited entries are rewritten', async t => {
  const directory = await testDirectory(t, 'wal');
  const store = new HistoryStore(directory);
  t.after(() => store.close());
  const a = { id: 'a', messages: [{ text: 'hello' }, { text: 'world' }], transcript: [{ text: 'one' }] };
  const b = { id: 'b', messages: [{ text: 'archive' }], modeId: 'demo' };
  const state = { activeId: 'a', sessions: [a, b], contextItems: [{ text: 'context' }] };
  const commit = () => store.write(state, { incremental: true });
  await commit();
  const file = path.join(directory, DATABASE);
  const reader = new DatabaseSync(file);
  t.after(() => reader.close());
  assert.equal(reader.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  if (process.platform !== 'win32') {
    for (const suffix of ['', '-wal', '-shm']) assert.equal((await fs.stat(file + suffix)).mode & 0o077, 0);
  }
  reader.exec(`
    CREATE TABLE updates (kind TEXT, position INTEGER);
    CREATE TRIGGER record_edits AFTER UPDATE ON entries BEGIN
      INSERT INTO updates VALUES (new.kind, new.position);
    END;
    CREATE TRIGGER unchanged_context BEFORE UPDATE ON profile_items BEGIN
      SELECT RAISE(ABORT, 'unexpected rewrite');
    END;
    BEGIN;
  `);
  const changes = () => reader.prepare('SELECT kind, position FROM updates').all().map(row => ({ ...row }));
  assert.deepEqual(changes(), []);
  a.messages[1].text = 'changed';
  // Reading inactive message bodies at all would defeat incremental snapshots.
  Object.defineProperty(b, 'messages', { configurable: true, enumerable: true, get() { throw new Error('archived chat read'); } });
  await commit();
  assert.deepEqual(changes(), []);
  reader.exec('COMMIT');
  assert.deepEqual(changes(), [{ kind: 'messages', position: 1 }]);
  await commit();
  assert.equal(changes().length, 1);
  Object.defineProperty(b, 'messages', { value: [{ text: 'archive' }], enumerable: true });
  b.modeId = 'general';
  b.materialProfileId = 'global';
  state.sessions.unshift({ id: 'c', messages: [] });
  await commit();
  const current = readHistory(directory);
  assert.deepEqual(current.sessions.map(chat => chat.id), ['c', 'a', 'b']);
  assert.equal(current.sessions[2].modeId, 'general');
  assert.equal(current.sessions[2].materialProfileId, 'global');
  assert.equal(changes().length, 1);
  assert.equal(reader.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  assert.deepEqual(reader.prepare('PRAGMA foreign_key_check').all(), []);
});
