const test = require('node:test');
const assert = require('node:assert/strict');
const testDirectory = require('./helpers/test-directory.cjs');
const { readHistory } = require('../src/main/history-database.cjs');
const { HistoryStore } = require('../src/main/history-store.cjs');

function history(t, directory = ':memory:') {
  const store = new HistoryStore(directory);
  t.after(() => store.close());
  return store;
}

test('saving an incognito chat cannot expose it through history, search or crash recovery', async t => {
  const store = history(t);
  const regular = { id: 'public', messages: [{ role: 'user', text: 'searchable' }] };
  const secret = { id: 'private', incognito: true, messages: [{ role: 'user', text: 'confidential' }] };
  const archive = { id: 'archive', messages: [] };
  for (const activeId of ['private', 'public']) {
    const recovery = { version: 1, sessionId: activeId, mode: 'idle' };
    await store.write({ sessions: [secret, archive, regular], activeId, recovery }, { incremental: true });
    const saved = await store.load();
    assert.deepEqual(saved.sessions.map(s => s.id), ['archive', 'public']);
    assert.equal(saved.activeId, activeId === 'private' ? 'archive' : 'public');
    assert.deepEqual(saved.recovery, activeId === 'private' ? undefined : recovery);
    assert.deepEqual(await store.candidates('confidential'), new Set());
    assert.deepEqual(await store.candidates('searchable'), new Set(['public']));
  }
  await store.write({ sessions: [secret], activeId: secret.id });
  const empty = await store.load();
  assert.equal(empty.activeId, undefined);
  assert.deepEqual(empty.sessions, []);
});

test('legacy voice consent cannot authorize future project requests without confirmation', async t => {
  const store = history(t);
  const folder = { path: '/project', identity: 'original' };
  const projects = [
    { folder: folder.path, identity: folder.identity, withoutConfirmation: true },
    { folders: [null, { path: 4, identity: 'other' }, { path: '/other' }, folder], withoutConfirmation: true },
    { folders: [folder], withoutConfirmation: 'true' },
    { folders: [], folder: folder.path, identity: folder.identity, withoutConfirmation: true },
    { folder: '/unknown' },
  ];
  await store.write({ sessions: projects.map((codexProject, i) => ({ id: String(i), messages: [], codexProject })) });
  const { sessions } = await store.load();
  assert.deepEqual(sessions.map(s => s.codexProject), [
    { folders: [folder], withoutConfirmation: false },
    { folders: [folder], withoutConfirmation: true },
    { folders: [folder], withoutConfirmation: false },
    undefined, undefined,
  ]);
});

test('restoring archived replies redacts memory labels and keeps sources with their answer version', async t => {
  const directory = await testDirectory(t, 'archived-replies');
  const store = history(t, directory);
  const document = { id: 2, name: 'Minutes.pdf' };
  const knowledgeSources = [{ id: 1, memory: true, name: 'Private label', text: 'Private text' }, document];
  const clean = [{ id: 1, memory: true }, document];
  await store.write({ sessions: [{
    id: 'archive', lastPreparedRequest: { context: { knowledgeSources } },
    messages: [
      { role: 'user', text: 'Question', context: { knowledgeSources, tokens: 10 } },
      { role: 'assistant', text: 'Latest', selectedAnswerVersion: 0, answerVersions: [{ text: 'Older' }] },
    ],
    transcriptReplies: [{ role: 'assistant', knowledgeSources, answerVersions: [{ knowledgeSources }] }],
  }] });
  const [chat] = (await store.load()).sessions;
  assert.deepEqual(chat.messages[0].context, { tokens: 10 });
  assert.deepEqual(chat.messages[1].knowledgeSources, clean);
  assert.deepEqual(chat.lastPreparedRequest.context.knowledgeSources, clean);
  assert.deepEqual(chat.transcriptReplies[0].knowledgeSources, clean);
  assert.deepEqual(chat.transcriptReplies[0].answerVersions[0].knowledgeSources, clean);
  assert.doesNotMatch(JSON.stringify(chat), /Private/);
  assert.doesNotMatch(JSON.stringify(readHistory(directory).sessions), /Private/);
});

test('invalid saved notes block replacement of the unreadable history', async t => {
  const store = history(t);
  const noteFiles = [{ name: 'bad', format: 'md', text: 42 }];
  await store.write({ sessions: [{ id: 'damaged', messages: [], noteFiles }] });
  await assert.rejects(store.load(), /Invalid saved notes/);
  await assert.rejects(store.write({ sessions: [] }), /Invalid saved notes/);
  assert.equal(await store.candidates('damaged'), null);
});

test('history only restores well-formed memory policies and pending document IDs', async t => {
  const store = history(t);
  const policy = { profileId: 'work', excluded: ['private'] };
  const id = 'a0d16337-1402-4077-a918-50e2890acfed';
  await store.write({
    memoryPolicies: [null, { profileId: 5, excluded: [] }, { profileId: 'work', excluded: 'all' }, policy],
    pendingKnowledgeRemovals: [id, id, null, id.slice(1), id + '1', 'z'.repeat(36), '../' + id],
  });
  const restored = await store.load();
  assert.deepEqual(restored.memoryPolicies, [policy]);
  assert.deepEqual(restored.pendingKnowledgeRemovals, new Set([id]));
});

test('history keeps valid notes and bounded agenda items, repairing duplicate item IDs', async t => {
  const store = history(t);
  const item = { id: 'one', stage: 'A'.repeat(300), text: 'B'.repeat(300), done: false };
  const agenda = Array.from({ length: 60 }, () => ({ ...item }));
  const note = { name: 'Minutes', format: 'md', text: 'Meeting', path: '/local' };
  const invalid = [[...agenda, item], [null], ...[
    { stage: 1 }, { text: [] }, { stage: item.stage + 'X' }, { text: item.text + 'X' }, { done: 0 },
  ].map(patch => [item, { ...item, ...patch }])];
  await store.write({ sessions: [
    { id: 'ok', messages: [], noteFiles: [note], agenda },
    ...invalid.map((bad, i) => ({ id: String(i), messages: [], agenda: bad })),
  ] });
  const [valid, ...others] = (await store.load()).sessions;
  assert.deepEqual(valid.noteFiles, [{ name: 'Minutes', format: 'md', text: 'Meeting' }]);
  assert.deepEqual(valid.agenda[0], item);
  assert.equal(new Set(valid.agenda.map(entry => entry.id)).size, 60);
  for (const chat of others) assert.equal(chat.agenda, undefined, chat.id);
});
