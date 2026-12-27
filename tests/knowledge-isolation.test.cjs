const test = require('node:test');
const assert = require('node:assert/strict');
const testDirectory = require('./helpers/test-directory.cjs');
const { KnowledgeBase, queryTerms, MEMORY_LIMIT } = require('../src/knowledge/library.cjs');

async function libraryFor(t) {
  const library = new KnowledgeBase(await testDirectory(t, 'knowledge-isolation'), { native: false });
  t.after(() => library.close());
  return library;
}

test('sync cannot overwrite a different profile, root, stale record or personal memory', async t => {
  const library = await libraryFor(t);
  const file = { name: 'policy.md', folderPath: 'Guides', stamp: 'first', identity: 'file-1' };
  const id = await library.importFile(file, 'original', 'work', 'root', true);
  const previous = library.documents.get(id);
  const memo = await library.add('Reminder', 'personal', 'work', { memory: true });
  const update = (doc, profile, root) => library.importFile({ ...file, previous: doc }, 'replacement', profile, root, true);
  for (const [doc, profile, root] of [
    [previous, 'home', 'root'], [previous, 'work', 'other'], [{ ...previous }, 'work', 'root'],
    [library.documents.get(memo), 'work', undefined],
  ]) {
    await assert.rejects(update(doc, profile, root), /Knowledge base item not found/);
  }
  await assert.rejects(library.updateMemory(id, 'Reminder', 'secret', true), /Memory not found/);
  await assert.rejects(library.add('bad', 'text', 'work', { folderPath: 'Guides/../other' }), /Invalid knowledge folder/);
  assert.deepEqual(library.searchableIds('home', 'original'), new Set());
  assert.equal(library.documents.get(memo).chunks[0].text, 'personal');
  assert.equal(library.documents.get(id).chunks[0].text, 'original');
  assert.equal(await update(previous, 'work', 'root'), id);
  await assert.rejects(update(previous, 'work', 'root'), /Knowledge base item not found/);
  assert.equal(library.documents.get(id).chunks[0].text, 'replacement');
});

test('an offline vault stays out of search until verified and private sources respect the profile policy', async t => {
  const library = await libraryFor(t);
  const vault = await library.importFile({ name: 'memo.md', folderPath: 'Vault' }, 'binarySearch', 'work', 'key', true, true);
  const normal = await library.add('Manual', 'binarySearch', 'work');
  const memory = await library.add('Private', 'binarySearch', 'work', { memory: true, automatic: true });
  await library.add('Others', 'binarySearch', 'home');
  await library.load();
  const ids = () => library.searchableIds('work', 'binarysearch');
  assert.deepEqual(ids(), new Set([normal, memory]));
  const doc = library.documents.get(vault);
  const before = library.revision;
  library.setUnavailable(doc, false);
  assert.ok(library.revision > before);
  assert.deepEqual(ids(), new Set([normal, memory, vault]));
  const safe = library.searchPlan('work', 'binarysearch', { includeMemory: false });
  assert.deepEqual(safe.documentIds, new Set([normal]));
  assert.deepEqual(library.rank(safe.query, safe.documentIds).map(hit => hit.documentId), [normal]);
  await library.setEnabled(vault, false, 'work');
  assert.deepEqual(ids(), new Set([normal, memory]));
  const disabled = library.revision;
  await library.setEnabled(vault, false, 'work');
  assert.equal(library.revision, disabled);
  await assert.rejects(library.setEnabled(vault, true, 'home'), /Knowledge base item not found/);
  await assert.rejects(library.setEnabled(vault, 'yes', 'work'), /Invalid search selection/);
  // A concurrent removal must not let an old in-memory index re-enable a missing file.
  await library.store.remove(vault);
  await assert.rejects(library.setEnabled(vault, true, 'work'), /Knowledge base item not found/);
  assert.equal(ids().has(vault), false);
  await assert.rejects(library.relabelFile({ previous: doc, folderPath: 'Moved' }), /Knowledge base item not found/);
  assert.equal(doc.folderPath, 'Vault');
});

test('manual edits revoke automatic memory provenance and invalid replacements leave the old text intact', async t => {
  const library = await libraryFor(t);
  const original = 'a'.repeat(MEMORY_LIMIT);
  const id = await library.add('Label', original, 'work', { memory: true, automatic: true });
  await library.updateMemory(id, 'New title', original, false);
  assert.equal(library.list()[0].automatic, true);
  assert.equal(library.list()[0].enabled, false);
  for (const invalid of ['  ', original + 'x']) {
    await assert.rejects(library.updateMemory(id, 'Bad', invalid, true), /Enter a memory/);
    assert.equal(library.documents.get(id).chunks[0].text, original);
  }
  await library.updateMemory(id, 'New title', 'User edit', true);
  assert.equal(library.list()[0].automatic, undefined);
  assert.equal(library.list()[0].enabled, true);
  assert.equal(library.list()[0].profileId, 'work');
});

test('legacy rename detection requires one unambiguous full-text match, including the last chunk', () => {
  const library = new KnowledgeBase('unused');
  const prefix = 'paragraph '.repeat(130);
  const text = prefix + 'alpha';
  for (const [id, tail] of [['one', 'alpha'], ['two', 'bravo'], ['copy', 'alpha']]) {
    library.indexDocument(id, id, prefix + tail, 'work');
  }
  const [one, two, copy] = library.documents.values();
  assert.equal(library.matchLegacyFile([one], 'different length'), undefined);
  assert.equal(library.matchLegacyFile([two], text), undefined);
  assert.equal(library.matchLegacyFile([one, two], text), one);
  assert.equal(library.matchLegacyFile([one, copy], text), undefined);
});

test('weak keyword matches never promote a private memory as an alternative excerpt', () => {
  const library = new KnowledgeBase('unused');
  library.indexDocument('near', 'Guide', 'amber ' + 'word '.repeat(11) + 'ruby', 'work');
  library.indexDocument('far', 'Book', 'amber ' + 'word '.repeat(12) + 'ruby', 'work');
  library.indexDocument('memo', 'Private', 'amber ruby', 'work', { memory: true });
  library.indexDocument('single', 'Index', 'amber', 'work');
  const docs = new Set(['near', 'far']);
  assert.deepEqual(library.rank('amber ruby jade', docs).map(hit => hit.documentId), ['near']);
  const alternatives = [];
  assert.deepEqual(library.rank('amber ruby jade diamond', undefined, alternatives), []);
  assert.deepEqual(new Set(alternatives.map(hit => hit.documentId)), docs);
  assert.deepEqual(queryTerms('your knowledge base'), []);
  assert.deepEqual(queryTerms('your budget'), ['budget']);
  assert.ok(queryTerms('your knowledge budget').includes('budget'));
});
