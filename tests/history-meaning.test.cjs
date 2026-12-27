const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DIMENSIONS } = require('../src/knowledge/vector-format.cjs');
const scenario = require('./helpers/app-scenario.cjs');

function fixture() {
  const app = scenario();
  const documents = [];
  const { sessions, materials } = app.application;
  materials.state.materialProfiles = [{ id: 'secret', name: 'Other profile' }];
  const model = materials.state.semanticIndex = {
    async embed(texts, query) {
      if (!query) documents.push(...texts);
      const values = new Float32Array(texts.length * DIMENSIONS);
      texts.forEach((text, i) => { values[i * DIMENSIONS + (query || text.includes('reimbursement') ? 0 : 1)] = 1; });
      return values;
    },
  };
  const search = (query = 'refund') => app.action('search-history', { query, profileId: 'global', semantic: true });
  const exact = app.chat();
  exact.notes = 'Refund policy';
  const speech = sessions.newSession();
  app.speak('Monday reimbursement', { id: 'line' });
  const note = sessions.newSession();
  note.noteFiles = [{ name: 'trip', format: 'md', text: 'Claim reimbursement' }];
  const chat = sessions.newSession();
  chat.messages.push({ role: 'user', text: 'reimbursement for taxi' });
  sessions.state.sessions.push(...['secret', 'incognito'].map(name => ({
    ...sessions.sessionRecord('general'), notes: name + ' reimbursement', incognito: name === 'incognito',
    materialProfileId: name === 'secret' ? 'secret' : 'global',
  })));
  async function index() {
    assert.equal(await app.application.persistence.flush(), true);
    await sessions.historyMeaning.start();
  }
  return { app, model, sessions, search, documents, exact, speech, note, chat, index };
}

test('semantic history respects scopes, ranks exact matches first and reuses only unchanged vectors', async () => {
  const { app, search, documents, exact, speech, note, chat, index } = fixture();
  await index();
  const { hits } = await search();
  assert.equal(hits[0].id, exact.id);
  assert.equal(hits.length, 4);
  assert.equal(hits.find(row => row.id === speech.id).transcriptEntry, 'line');
  assert.equal(hits.find(row => row.id === note.id).noteIndex, 0);
  assert.equal(hits.find(row => row.id === chat.id).source, 'chat');
  assert.ok(!documents.some(text => text.includes('incognito')));
  assert.ok(documents.includes('secret reimbursement'));
  assert.ok(!hits.some(hit => hit.snippet.includes('secret')));
  documents.length = 0;
  await search();
  assert.deepEqual(documents, []);
  speech.transcript[0].text = 'Other topic';
  assert.ok(!(await search()).hits.some(row => row.id === speech.id));
  app.historyStore.markChanged(speech);
  await index();
  assert.deepEqual(documents, ['Other topic']);
  speech.transcriptReplies = [{ role: 'assistant', text: 'reimbursement approved', transcriptEntry: 'line' }];
  app.historyStore.markChanged(speech);
  await index();
  assert.equal((await search()).hits.find(row => row.id === speech.id).transcriptEntry, 'line');
});

test('semantic history falls back to literal matches and drops cancelled or deleted results', async () => {
  const { search, model, exact, speech, sessions, index } = fixture();
  await index();
  const original = model.embed;
  model.embed = async () => { throw new Error('offline'); };
  const { hits, unavailable } = await search();
  assert.ok(unavailable);
  assert.deepEqual(hits.map(hit => hit.id), [exact.id]);
  let pending = Promise.withResolvers();
  model.embed = async (...args) => { await pending.promise; return original(...args); };
  const first = search();
  await search('');
  pending.resolve();
  assert.deepEqual((await first).hits, []);
  pending = Promise.withResolvers();
  const second = search();
  sessions.state.sessions = sessions.state.sessions.filter(chat => chat !== speech && chat !== exact);
  pending.resolve();
  assert.equal((await second).hits.length, 2);
});

test('search returns partial hits while a batch is pending and picks up autosaved edits in the background', async () => {
  const { app, sessions, search, model, chat, documents, index, exact } = fixture();
  const hold = Promise.withResolvers();
  const started = Promise.withResolvers();
  const embed = model.embed;
  model.embed = async (texts, query) => {
    if (!query) {
      started.resolve();
      await hold.promise;
    }
    return embed(texts, query);
  };
  const indexing = index();
  await started.promise;
  const partial = await search();
  assert.equal(partial.indexing, true);
  assert.deepEqual(partial.hits.map(hit => hit.id), [exact.id]);
  hold.resolve();
  await indexing;
  assert.equal((await search()).indexing, false);
  documents.length = 0;
  chat.messages.push({ role: 'user', text: 'New expense' });
  assert.equal(await app.application.persistence.flush(), true);
  const updated = Promise.withResolvers();
  model.embed = async (texts, query) => {
    const values = await embed(texts, query);
    if (!query) updated.resolve();
    return values;
  };
  const timer = setTimeout(() => updated.reject(new Error('Autosave did not schedule indexing')), 3000);
  try {
    await updated.promise;
    assert.deepEqual(documents, ['New expense']);
  } finally {
    clearTimeout(timer);
    sessions.historyMeaning.stop();
  }
});

test('a fresh app loads the index from SQLite without embedding saved passages again', async t => {
  const dataDir = await require('./helpers/test-directory.cjs')(t, 'semantic-restart');
  const first = scenario({dataDir});
  const { model, documents } = fixture();
  first.application.materials.state.semanticIndex = model;
  first.chat().notes = 'Claim reimbursement';
  assert.equal(await first.application.persistence.flush(), true);
  await first.application.sessions.historyMeaning.start();
  assert.deepEqual(documents, ['Claim reimbursement']);
  await first.application.persistence.closeHistory();
  documents.length = 0;
  const reopened = scenario({dataDir});
  reopened.application.materials.state.semanticIndex = model;
  await reopened.application.persistence.restoreHistory({systemLocale:'en'});
  await reopened.application.sessions.historyMeaning.start();
  const result = await reopened.action('search-history', {query:'refund',semantic:true});
  assert.equal(result.hits[0].snippet, 'Claim reimbursement');
  assert.deepEqual(documents, []);
});
