const test = require('node:test');
const assert = require('node:assert/strict');
const scenario = require('./helpers/app-scenario.cjs');
const testDirectory = require('./helpers/test-directory.cjs');

const branch = (app, messageIndex) => app.action('branch-chat', { sessionId: app.chat().id, messageIndex });
const removeBranch = (app, chat) => app.action('delete-branch', { sessionId: app.chat().id, branchId: chat.id });

test('a branch freezes the selected answer and starts an independent provider thread', async () => {
  const app = scenario();
  const source = app.chat();
  app.run("materialProfiles = [{id:'project', name:'Project'}]");
  await app.action('mode', 'interview');
  await app.action('material-profile', 'project');
  await app.action('screen');
  const first = await app.send('Pick a city');
  app.complete({ thread: 'original', text: 'Tallinn' });
  source.messages[1].transcriptEntry = 'speech';
  await app.action('retry');
  app.complete({ text: 'Stockholm' });
  await app.action('select-answer-version', { sessionId: source.id, messageIndex: 1, step: -1 });
  app.speak('Later speech', { id: 'later' });
  await app.send('Later question');
  app.complete({ text: 'Later answer' });
  await app.action('screen');
  source.draft = 'Draft';
  source.notes = 'Notes';
  source.codexProject = { folders: [{ path: '/project', identity: 'fixture' }], withoutConfirmation: true };
  const before = structuredClone(source);

  await branch(app, 1);
  const { session, modeId, materialProfileId } = app.snapshot();
  assert.notEqual(session.id, source.id);
  assert.deepEqual(session.branch, { sessionId: source.id, messageIndex: 1, number: 1 });
  assert.deepEqual([modeId, materialProfileId], ['interview', 'project']);
  assert.deepEqual(session.messages.map(m => m.text), ['Pick a city', 'Tallinn']);
  for (const key of ['answerVersions', 'selectedAnswerVersion', 'responseTiming', 'transcriptEntry']) {
    assert.equal(app.chat().messages[1][key], undefined);
  }
  assert.deepEqual([session.attachments, session.transcript, session.sentTranscriptKeys], [[], [], []]);
  assert.ok(!session.notes && !session.draft && !session.lastPreparedRequest && !session.codexProject);
  assert.equal(app.calls.length, 3);
  const next = await app.send('Which country?');
  assert.ok(!next.threadId);
  assert.match(next.text, /Pick a city.*Tallinn.*Which country/s);
  assert.doesNotMatch(next.text, /Stockholm|Later/);
  assert.deepEqual(next.images, first.images);
  app.complete({ thread: 'alternative', text: 'Estonia' });
  app.chat().messages[0].images[0].name = 'Changed';
  assert.equal((await app.send('Continue')).threadId, 'alternative');
  app.complete({ text: 'OK' });
  await app.action('session', source.id);
  assert.deepEqual(structuredClone(app.chat()), before);
});

test('branching from a linked chat keeps the effective mode and detaches its remote history', async () => {
  const app = scenario();
  app.run("selectedProvider = 'claude'; connectedClaudeHome = '/fixture/profile'");
  const source = app.chat();
  source.claudeTarget = { id: 'remote', home: '/fixture/profile' };
  source.messages.push({ role: 'user', text: 'Question' }, { role: 'assistant', text: 'Saved answer' });
  await branch(app, 1);
  assert.equal(app.snapshot().modeId, 'plain');
  assert.equal(app.snapshot().claudeProfileChoice, '/fixture/profile');
  const request = await app.send('Continue');
  app.complete({ text: 'OK' });
  assert.ok(!request.threadId && !request.existingClaudeChat);
  assert.match(request.text, /Saved answer/);
  assert.equal(source.claudeTarget.id, 'remote');
});

test('branching at a user message keeps its API model and excludes the original reply', async () => {
  const app = scenario();
  app.run("selectedProvider = 'ollama'");
  await app.send('Original question');
  app.complete({ text: 'Original answer' });
  await branch(app, 0);
  assert.deepEqual(app.snapshot().session.apiSelection, { provider: 'ollama', model: 'fixture' });
  const request = await app.send('Add this detail');
  app.complete({ text: 'OK' });
  assert.deepEqual(request.history.map(m => [m.role, m.text]), [['user', 'Original question']]);
});

test('invalid, stale and unfinished branch points leave the active chat unchanged', async () => {
  const app = scenario();
  const source = app.chat();
  source.messages.push({ role: 'user', text: 'Question' }, { role: 'user', text: 'Quote', transcriptQuote: true },
    ...['failed', 'working', 'interrupted'].map(state => ({ role: 'assistant', text: 'Partial', state })));
  for (const index of [-1, '0', 0.5, 1, 2, 3, 4, 5]) assert.equal(await branch(app, index), false);
  assert.equal(await app.action('branch-chat', { sessionId: 'stale', messageIndex: 0 }), false);
  app.run('busy = true');
  await assert.rejects(branch(app, 0), /before changing sessions/);
  assert.equal(app.chat(), source);
  assert.deepEqual(app.snapshot().branches, []);
});

test('removing a branch keeps its children in the picker and returns to the parent only for the active branch', async t => {
  const dataDir = await testDirectory(t, 'branch-removal');
  const app = scenario({ dataDir, preserveTimers: true });
  const root = app.chat();
  root.messages.push({ role: 'user', text: 'Start' }, { role: 'assistant', text: 'First answer' });
  root.draft = 'Original draft';
  await branch(app, 1);
  const middle = app.chat();
  middle.messages.push({ role: 'user', text: 'Later' });
  await branch(app, 2);
  const later = app.chat();
  await app.action('session', middle.id);
  await branch(app, 0);
  const earlier = app.chat();
  await app.run('flush()');
  app.electron.dialog.showMessageBox = async () => ({ response: 1 });

  const result = await removeBranch(app, middle);
  assert.equal(app.chat(), earlier);
  assert.deepEqual(result.branches.map(({ id, depth }) => [id, depth]), [[root.id, 0], [later.id, 1], [earlier.id, 1]]);
  assert.deepEqual({ ...result.session.branch }, { sessionId: root.id, messageIndex: 0, number: 3 });
  assert.deepEqual({ ...later.branch }, { sessionId: root.id, messageIndex: 1, number: 2 });
  assert.equal(later.messages.at(-1).text, 'Later');
  await removeBranch(app, earlier);
  assert.equal(app.chat(), root);
  assert.equal(root.draft, 'Original draft');
  await app.historyStore.close();

  const next = scenario({ dataDir });
  await next.run('restoreHistory({})');
  assert.equal(next.chat().id, root.id);
  assert.deepEqual(next.snapshot().branches.map(({ id }) => id), [root.id, later.id]);
  assert.deepEqual(next.snapshot().sessions.map(({ id }) => id), [later.id, root.id]);
  await next.historyStore.close();
});

test('the picker refuses unrelated, root and stale deletions and rechecks the selection after confirmation', async t => {
  const app = scenario();
  const unrelated = app.chat();
  unrelated.messages.push({ role: 'user', text: 'Other' });
  await branch(app, 0);
  const otherBranch = app.chat();
  await app.action('new');
  const root = app.chat();
  root.messages.push({ role: 'user', text: 'Start' });
  await branch(app, 0);
  const child = app.chat();
  const confirmation = Promise.withResolvers();
  const dialog = app.electron.dialog.showMessageBox = t.mock.fn(() => confirmation.promise);
  assert.equal(await removeBranch(app, root), null);
  assert.equal(await removeBranch(app, otherBranch), null);
  assert.equal(await app.action('delete-branch', { sessionId: root.id, branchId: child.id }), null);
  assert.equal(dialog.mock.callCount(), 0);
  const pending = removeBranch(app, child);
  assert.equal(await app.action('delete-history', [child.id]), null);
  await app.action('session', root.id);
  confirmation.resolve({ response: 1 });
  assert.equal(await pending, null);
  assert.equal(dialog.mock.callCount(), 1);
  assert.equal(app.snapshot().branches.length, 2);
  assert.equal(app.chat(), root);
});

test('failed branch deletion restores the active chat, its parent and all branch links', async t => {
  const app = scenario();
  const root = app.chat();
  root.messages.push({ role: 'user', text: 'Start' });
  await branch(app, 0);
  const middle = app.chat();
  await branch(app, 0);
  const leaf = app.chat();
  await app.action('session', middle.id);
  const before = app.snapshot().branches;
  app.electron.dialog.showMessageBox = async () => ({ response: 1 });
  app.run('listening = true');
  await assert.rejects(removeBranch(app, middle), /stop recording/);
  app.run('listening = false');
  t.mock.method(app.historyStore, 'write', async () => { throw new Error('disk full'); });
  await assert.rejects(removeBranch(app, middle), /Could not delete chats/);
  assert.equal(app.chat(), middle);
  assert.equal(leaf.branch.sessionId, middle.id);
  assert.deepEqual(app.snapshot().branches, before);
  assert.equal(app.snapshot().sessionSwitchLocked, false);
});

test('nested branches survive a SQLite restart and deleting ancestors preserves shared images', async t => {
  const dataDir = await testDirectory(t, 'branches');
  const app = scenario({ dataDir, preserveTimers: true });
  const root = app.chat();
  await app.action('screen');
  const { images } = await app.send('Screenshot');
  app.complete({ text: 'Response' });
  await branch(app, 1);
  const child = app.chat();
  await app.action('rename-session', 'Alternative');
  child.messages.push({ role: 'assistant', text: 'Live reply', live: true, state: 'completed' });
  await branch(app, 2);
  const leaf = app.chat();
  assert.equal(await app.run('flush()'), true);
  await app.historyStore.close();

  const removed = [];
  const next = scenario({ dataDir, fileSystem: { rm: async file => removed.push(file) } });
  await next.run('restoreHistory({})');
  assert.equal(next.chat().id, leaf.id);
  assert.equal(next.chat().branch.sessionId, child.id);
  const { branches } = next.snapshot();
  assert.deepEqual(branches.map(({ id, depth }) => [id, depth]), [[root.id, 0], [child.id, 1], [leaf.id, 2]]);
  assert.equal(branches[1].title, 'Alternative');
  next.electron.dialog.showMessageBox = async () => ({ response: 1 });
  await next.action('delete-history', [root.id, child.id]);
  assert.deepEqual(next.snapshot().branches, []);
  assert.equal(next.chat().messages.at(-1).text, 'Live reply');
  assert.deepEqual(removed, []);
  await next.action('delete-history', [leaf.id]);
  assert.deepEqual(removed, images);
});
