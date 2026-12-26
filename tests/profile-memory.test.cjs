const test = require('node:test');
const assert = require('node:assert/strict');
const directory = require('./helpers/test-directory.cjs');
const scenario = require('./helpers/app-scenario.cjs');
const { KnowledgeBase } = require('../src/knowledge/library.cjs');
const { retrieveKnowledge } = require('../src/knowledge/retrieval.cjs');
const path = require('node:path');

async function setup(t) {
  const dataDir = await directory(t, 'profile-memory');
  const app = scenario({ dataDir });
  app.run("materialProfiles = [{id:'project', name:'Project'}]");
  const profileId = 'project';
  const save = values => app.action('save-memory', { profileId, ...values });
  const reopen = async () => {
    const library = new KnowledgeBase(path.join(dataDir, 'knowledge'));
    assert.equal(await library.load(), 0);
    return library;
  };
  return { app, save, reopen };
}

test('profile memories survive reopening and are sent as quoted sources only for matching questions', async t => {
  const { app, save, reopen } = await setup(t);
  const text = 'Velvet subscriptions cost 42 credits.';
  await save({ name: 'Rates', text });
  const [record] = app.snapshot().knowledgeDocuments;
  assert.equal(record.memory, true);
  assert.equal(record.text, undefined);
  const library = await reopen();
  const question = 'What do Velvet subscriptions cost?';
  assert.equal((await retrieveKnowledge(library, null, question, null, 'project'))[0].text, text);
  assert.deepEqual(await retrieveKnowledge(library, null, question, null, 'global'), []);
  assert.doesNotMatch((await app.send(question)).text, /42 credits/);
  app.complete({text:'No information'});
  await app.action('material-profile', 'project');
  const request = await app.send(question);
  assert.match(request.text, /quoted reference material.*42 credits/s);
  assert.doesNotMatch(request.instructions, /42 credits/);
  assert.equal(app.chat().messages.at(-2).context.knowledgeSources[0].memory, true);
  app.complete({ text:'OK' });
  assert.doesNotMatch((await app.send('How does a compiler work?')).text, /42 credits/);
  app.complete({ text:'OK' });
  await app.action('widget-preferences', {knowledgeSearch:false});
  assert.doesNotMatch((await app.send(question)).text, /42 credits/);
  app.complete({ text:'OK' });
  await app.action('widget-preferences', {knowledgeSearch:true});
  await app.action('mode', 'plain');
  assert.doesNotMatch((await app.send(question)).text, /42 credits/);
});

test('memory editing replaces the old index, honours disabled records and supports permanent removal', async t => {
  const { app, save, reopen } = await setup(t);
  await save({ text:'Velvet subscriptions cost 42 credits.' });
  const [{ id }] = app.snapshot().knowledgeDocuments;
  await assert.rejects(save({ text:' Velvet   subscriptions cost 42 credits. ' }), /already/);
  await assert.rejects(save({ text:'x'.repeat(1201) }), /1,200/);
  await assert.rejects(save({ id, profileId:'global', text:'wrong profile' }), /not found/);
  await save({ id, name:'Launch', text:'Aurora launches in April.' });
  assert.equal(app.run("knowledgeBase.rank('Velvet').length"), 0);
  assert.equal(app.run("knowledgeBase.rank('Aurora').length"), 1);
  assert.equal(await app.action('memory-text', id), 'Aurora launches in April.');
  await save({ id, enabled:false });
  assert.deepEqual(await retrieveKnowledge(await reopen(), null, 'Aurora', null, 'project'), []);
  await save({ id, enabled:true });
  const library = await reopen();
  assert.equal((await retrieveKnowledge(library, null, 'Aurora', null, 'project'))[0].name, 'Launch');
  await app.action('remove-knowledge-document', id);
  assert.deepEqual((await reopen()).list(), []);
  assert.equal(app.run("knowledgeBase.rank('Aurora').length"), 0);
});

test('editing an unnamed note drops its old title from search', async t => {
  const { app, save, reopen } = await setup(t);
  await save({ text: 'Velvet subscriptions cost 42 credits.' });
  const [{ id, name }] = app.snapshot().knowledgeDocuments;
  await save({ id, name, text: 'Aurora launches in April.' });
  const library = await reopen();
  assert.deepEqual(library.rank('Velvet'), []);
  assert.equal(library.rank('Aurora').length, 1);
});

test('refinement searches files and enabled notes in the selected profile with the same keyword filter', async t => {
  const { save, reopen } = await setup(t);
  await save({ name: 'Launch', text: 'Aurora launches in April.' });
  await save({ name: 'Paused', text: 'Aurora launches in June.', enabled: false });
  await save({ name: 'Other profile', text: 'Aurora launches in May.', profileId: 'global' });
  const library = await reopen();
  await library.add('schedule.md', 'Aurora launches on a Monday.', 'project');
  await library.add('outdated.md', 'Aurora launches on a Sunday.', 'project', { enabled: false });
  const query = 'What is the release date?';
  const search = refine => retrieveKnowledge(library, null, query, refine, 'project');
  assert.deepEqual(await search(), []);
  assert.deepEqual(await search(async () => '["Aurora compaction"]'), []);
  const matches = await search(async () => '["Aurora launches"]');
  assert.deepEqual(matches.map(row => row.name).sort(), ['Launch', 'schedule.md']);
  assert.equal(matches.find(row => row.name === 'Launch').memory, true);
});
