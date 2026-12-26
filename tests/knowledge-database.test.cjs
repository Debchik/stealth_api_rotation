const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const testDirectory = require('./helpers/test-directory.cjs');
const { KnowledgeBase } = require('../src/knowledge/library.cjs');
const { SemanticIndex } = require('../src/knowledge/semantic-index.cjs');
const { DIMENSIONS, vectorKey } = require('../src/knowledge/vector-format.cjs');

async function fixture(t) {
  const handles = [];
  t.after(async () => { for (const handle of handles.reverse()) await handle.close(); });
  const root = await testDirectory(t, 'knowledge-database');
  const directory = path.join(root, 'knowledge');
  const file = path.join(root, 'knowledge.sqlite');
  await fs.mkdir(directory);
  return {
    directory, file,
    library(options) {
      const library = new KnowledgeBase(directory, options);
      handles.push(library);
      return library;
    },
    index({ documents, store }) {
      const index = new SemanticIndex({ documents, store, directory, onChange() {} });
      handles.push(index);
      return index;
    },
  };
}

function inspect(file, action) {
  const db = new DatabaseSync(file);
  try { return action(db); } finally { db.close(); }
}

function unit(column = 0) {
  const vector = new Float32Array(DIMENSIONS);
  vector[column] = 1;
  return vector;
}

test('migration imports compatible vectors once, retries malformed files and never revives removals', async t => {
  const f = await fixture(t);
  const vectors = path.join(f.directory, 'semantic', 'vectors');
  await fs.mkdir(vectors, { recursive: true });
  const id = randomUUID(), note = randomUUID(), bad = randomUUID();
  const data = { name: 'Порядок', text: 'Утверждён в июне.\0\nПродолжение.', profileId: 'work', enabled: true };
  const key = vectorKey([data.name + '\n' + data.text]);
  const original = JSON.stringify(data);
  const legacy = path.join(f.directory, id + '.json');
  await fs.writeFile(legacy, original);
  await fs.writeFile(path.join(f.directory, note + '.json'), JSON.stringify({ name: 'Name', text: 'June', memory: true }));
  await fs.writeFile(path.join(f.directory, bad + '.json'), '{');
  const cached = Buffer.concat([Buffer.from(key, 'hex'), Buffer.from(unit().buffer)]);
  for (const item of [id, note]) await fs.writeFile(path.join(vectors, item + '.bin'), cached);
  const first = f.library();
  assert.equal(await first.load(), 1);
  assert.equal(first.store.file, f.file);
  if (process.platform !== 'win32' || process.arch !== 'arm64') {
    assert.equal(first.vectorExtension, 'v0.1.9');
  }
  assert.equal(first.documents.get(note).profileId, 'global');
  assert.deepEqual(await first.read(id), data);
  const index = f.index(first);
  const calls = [];
  index.embed = async ([text], query) => {
    if (!query) calls.push(text);
    return unit(query ? 0 : 1);
  };
  await index.indexAll();
  assert.deepEqual(calls, ['Name\nJune']);
  assert.equal(index.uncached.size, 0);
  assert.ok([...index.vectors.values()].every(value => typeof value === 'string'));
  assert.equal((await index.search('deadline', first.searchableIds('work')))[0].documentId, id);
  await first.setEnabled(id, false, 'work');
  assert.deepEqual(await index.search('deadline'), []);
  await first.remove(note);
  assert.deepEqual([...(await first.store.vectorKeys()).keys()], [id]);
  await first.close();

  await fs.writeFile(path.join(f.directory, bad + '.json'), JSON.stringify({ name: 'Recovered', text: 'Available again.' }));
  const again = f.library({ native: false });
  assert.equal(await again.load(), 0);
  assert.equal(again.vectorExtension, undefined);
  assert.equal(again.documents.get(id).enabled, false);
  assert.ok(again.documents.has(bad));
  assert.ok(!again.documents.has(note));
  await again.setEnabled(id, true, 'work');
  const fallback = f.index(again);
  fallback.embed = async (_texts, query) => unit(query ? 0 : 1);
  await fallback.indexAll();
  assert.equal((await fallback.search('deadline'))[0].documentId, id);
  assert.equal(await fs.readFile(legacy, 'utf8'), original);
  assert.deepEqual(await fs.readFile(path.join(vectors, id + '.bin')), cached);
  inspect(f.file, db => {
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });
});

test('failed migration rolls back and a newer database is never overwritten by legacy files', async t => {
  const f = await fixture(t);
  const id = randomUUID();
  await fs.writeFile(path.join(f.directory, id + '.json'), JSON.stringify({ name: 'Old', text: 'Local note' }));
  const sources = path.join(f.directory, 'sources.json');
  await fs.writeFile(sources, '{}');
  const library = f.library();
  await assert.rejects(library.load(), /Invalid knowledge sources/);
  await assert.rejects(library.add('test', 'should not persist'), /Invalid knowledge sources/);
  inspect(f.file, db => assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0));
  await fs.writeFile(sources, '[]');
  assert.equal(await library.load(), 0);
  assert.deepEqual([...library.documents.keys()], [id]);
  await library.close();
  inspect(f.file, db => db.exec('PRAGMA user_version = 99'));
  const newer = f.library();
  await assert.rejects(newer.load(), /Unsupported/);
  await assert.rejects(newer.remove(id), /Unsupported/);
  inspect(f.file, db => assert.equal(db.prepare('SELECT id FROM documents').get().id, id));
});

test('a late embedding batch cannot overwrite edited material or resurrect a deleted note', async t => {
  const f = await fixture(t);
  const library = f.library();
  const id = await library.add('Plan', 'First version', 'work', { memory: true });
  const index = f.index(library);
  index.embed = async () => unit();
  await index.indexAll();
  const old = library.documents.get(id);
  const oldKey = index.vectors.get(id);
  await library.updateMemory(id, 'Plan', 'New version', true);
  assert.equal((await library.store.vectorKeys()).size, 0);
  assert.equal(await library.store.putVectors(id, old.contentRevision, oldKey, unit()), false);
  assert.deepEqual(await index.search('version'), []);
  await index.indexAll();
  const current = library.documents.get(id);
  assert.notEqual(index.vectors.get(id), oldKey);
  assert.equal((await index.search('version'))[0].text, 'New version');
  await library.remove(id);
  assert.equal(await library.store.putVectors(id, current.contentRevision, index.vectors.get(id), unit()), false);
  inspect(f.file, db => assert.equal(db.prepare('SELECT count(*) AS n FROM chunk_vectors').get().n, 0));
});

test('an aborted vector write preserves the previous cache and retries without running E5 again', async t => {
  const f = await fixture(t);
  const library = f.library();
  const id = await library.add('Memo', 'Original text');
  const revision = library.documents.get(id).contentRevision;
  await library.store.putVectors(id, revision, 'outdated', unit(1));
  inspect(f.file, db => db.exec(`CREATE TRIGGER blocked BEFORE INSERT ON chunk_vectors
    BEGIN SELECT RAISE(ABORT, 'disk full'); END;`));
  const index = f.index(library);
  let embedded = 0;
  index.embed = async (_texts, query) => {
    if (!query) embedded++;
    return unit();
  };
  index.refresh();
  await index.indexing;
  assert.equal(index.status, 'partial');
  assert.equal((await library.store.vectorKeys()).get(id).signature, 'outdated');
  assert.equal((await index.search('memo'))[0].documentId, id);
  inspect(f.file, db => db.exec('DROP TRIGGER blocked'));
  index.refresh();
  await index.indexing;
  assert.equal(embedded, 1);
  assert.equal(index.status, 'ready');
  assert.equal((await library.store.vectorKeys()).get(id).signature, index.vectors.get(id));
});

test('a stale library stops re-embedding after a concurrent deletion', async t => {
  const f = await fixture(t);
  const library = f.library();
  const id = await library.add('Plan', 'First version');
  const other = f.library();
  await other.load();
  await other.remove(id);
  const index = f.index(library);
  let attempts = 0;
  index.embed = async () => {
    if (++attempts > 1) throw new Error('Duplicate attempt');
    return unit();
  };
  index.refresh();
  await index.indexing;
  assert.equal(index.status, 'unavailable');
  assert.equal(index.indexing, null);
  assert.equal(attempts, 1);
  assert.equal((await library.store.vectorKeys()).size, 0);
});

test('a broken legacy cache directory does not block migration of readable documents', async t => {
  const f = await fixture(t);
  const id = randomUUID();
  await fs.writeFile(path.join(f.directory, id + '.json'), JSON.stringify({ name: 'Local', text: 'Still readable' }));
  await fs.writeFile(path.join(f.directory, 'semantic'), 'not a directory');
  const library = f.library();
  assert.equal(await library.load(), 0);
  assert.equal((await library.read(id)).text, 'Still readable');
  assert.equal((await library.store.vectorKeys()).size, 0);
});
