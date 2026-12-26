const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const scenario = require('./helpers/app-scenario.cjs');
const testDirectory = require('./helpers/test-directory.cjs');
const { KnowledgeBase } = require('../src/knowledge/library.cjs');
const { retrieveKnowledge } = require('../src/knowledge/retrieval.cjs');
const { SemanticIndex } = require('../src/knowledge/semantic-index.cjs');
const { DIMENSIONS } = require('../src/knowledge/embedding-model.cjs');

async function fixture(t) {
  const temp = await testDirectory(t, 'folders');
  const dataDir = path.join(temp, 'app');
  const folder = path.join(temp, 'private', 'матан');
  await fs.mkdir(folder, { recursive: true });
  const put = async (relative, text) => {
    const file = path.join(folder, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  };
  const readFile = t.mock.fn(fs.readFile);
  const app = scenario({ dataDir, fileSystem: { ...fs, readFile } });
  app.electron.dialog.showOpenDialog = async (_, options) => {
    assert.deepEqual(Array.from(options.properties), ['openDirectory']);
    return { filePaths: [folder] };
  };
  return { app, temp, folder, dataDir, put, readFile };
}

test('nested knowledge import preserves the selected root, skips hidden files and links and continues past bad files', async t => {
  const { app, temp, folder, dataDir, put } = await fixture(t);
  await put('данные.csv', 'x,y\n1,2');
  await put('модуль 1/лекции/задачи.md', 'Предел функции равен единице.');
  await put('модуль 2/лекции/задачи.md', 'Предел функции равен двойке.');
  await put('модуль 2/лекции/архив.zip', Buffer.from([0, 0xff, 1]));
  await put('.private/secret.md', 'hidden');
  await put('модуль 2/.env', 'hidden');
  if (process.platform !== 'win32') {
    await fs.writeFile(path.join(temp, 'outside.txt'), 'external');
    await fs.symlink(path.join(temp, 'outside.txt'), path.join(folder, 'pointer.txt'));
    await fs.symlink(folder, path.join(folder, 'loop'));
  }
  await app.action('add-knowledge-folder', 'global');
  const snapshot = app.snapshot();
  assert.equal(snapshot.importingKnowledge, false);
  assert.match(snapshot.problem, /матан\/модуль 2\/лекции\/архив.zip/);
  const documents = snapshot.knowledgeDocuments;
  assert.equal(documents.length, 3);
  assert.deepEqual(documents.map(doc => doc.folderPath).sort(), ['матан', 'матан/модуль 1/лекции', 'матан/модуль 2/лекции']);
  assert.doesNotMatch(JSON.stringify(documents), /private|folderKey|единице/);
  const request = await app.send('Какой предел функции в модуле 2?');
  const expected = 'матан/модуль 2/лекции/задачи.md';
  assert.ok(request.text.includes(expected));
  assert.match(request.text, /двойке/);
  assert.doesNotMatch(request.text, /private|единице|модуль 1|архив|данные.csv/);
  assert.equal(app.chat().messages.at(-2).context.knowledgeSources[0].name, expected);
  app.complete({ text:'2' });
  await app.run('flush()');
  await fs.rename(folder, path.join(temp, 'moved'));
  const library = new KnowledgeBase(path.join(dataDir, 'knowledge'));
  assert.equal(await library.load(), 0);
  assert.equal(library.search('предел функции из модуля 2')[0].name, expected);
  assert.equal(library.search('предел функции за 2 модуль')[0].name, expected);
  const listing = await retrieveKnowledge(library, null, 'Какие файлы в папке матан?', null, 'global');
  assert.match(listing[0].text, /матан\/данные.csv/);
  assert.ok(listing[0].text.includes(expected));
  assert.match(listing[0].text, /матан\/модуль 1\/лекции\/задачи.md/);
  assert.doesNotMatch(listing[0].text, /единице|двойке|архив|private/);
});

test('numbered scopes select the right sources while embedding and reranking focus on content', async t => {
  const { temp } = await fixture(t);
  const library = new KnowledgeBase(temp);
  for (const n of [1, 2, 12]) {
    await library.add('notes.md', 'Lecture notes on quadratic forms.', 'math', { folderPath: 'Course/Module ' + n });
  }
  const semantic = new SemanticIndex({ documents: library.documents, directory: temp, onChange() {} });
  t.after(() => semantic.close());
  const inputs = [];
  semantic.embed = async texts => {
    inputs.push(...texts);
    const vector = new Float32Array(DIMENSIONS);
    vector[0] = 1;
    return vector;
  };
  semantic.refresh();
  await semantic.indexing;
  assert.ok(inputs.some(input => /^notes(?:\.md)?\nLecture notes on quadratic forms\.$/u.test(input)));
  let pairs;
  semantic.scorePairs = async (_, texts) => {
    pairs ??= texts;
    return texts.map(() => 3);
  };
  const results = await retrieveKnowledge(library, semantic, 'Quadratic forms from module 2', null, 'math');
  assert.deepEqual(results.map(row => row.name), ['Course/Module 2/notes.md']);
  assert.equal(pairs[0], 'Lecture notes on quadratic forms.');
  assert.equal(pairs.length, 1);
});

test('a strict folder search cannot fall back to another module or a folder named after the topic', async () => {
  const library = new KnowledgeBase('unused');
  const add = (id, folderPath) => library.indexDocument(id, 'rates.md', 'Mercury costs $' + id + '.', 'global', { folderPath });
  const find = query => retrieveKnowledge(library, null, query, null, 'global');
  add('10', 'курс/модуль 1');
  assert.deepEqual(await find('Mercury только в модуле 2'), []);
  assert.deepEqual(await find('Mercury только в 2 модуле'), []);
  add('20', 'Mercury/Module 1');
  assert.deepEqual(await find('Mercury only in Module 2'), []);
  assert.deepEqual(await find('Mercury только в папке Архив'), []);
  assert.equal(library.searchableIds('global', 'Только в папке Архив найди Mercury').size, 0);
  assert.equal(library.searchableIds('global', 'Only in Module 2 find Mercury').size, 0);
  add('30', 'курс/модуль 2');
  assert.deepEqual((await find('Mercury только в модуле 2')).map(row => row.name), ['курс/модуль 2/rates.md']);
  assert.deepEqual((await find('Mercury только в 2 модуле')).map(row => row.name), ['курс/модуль 2/rates.md']);
  assert.deepEqual((await find('Mercury только в папке Mercury')).map(row => row.name), ['Mercury/Module 1/rates.md']);
  assert.equal((await find('Mercury')).length, 3);
});

test('a strict folder selects the longest full name before checking access, including for a leading scope', async () => {
  const library = new KnowledgeBase('unused');
  const find = async query => (await retrieveKnowledge(library, null, query, null, 'global')).map(row => row.name);
  library.indexDocument('short', 'rates.md', 'Mercury costs $10.', 'global', { folderPath: 'Курс/Архив' });
  library.indexDocument('long', 'rates.md', 'Mercury costs $20.', 'global', { folderPath: 'Курс/Архив банка' });
  library.indexDocument('memo', 'Rates', 'Mercury costs $30.', 'global', { memory: true });
  const queries = ['Mercury только в папке Архив банка', 'Только в папке Архив банка найди Mercury',
    'Only in Курс/Архив банка find Mercury', 'Mercury only in “Архив банка”'];
  for (const q of queries) assert.deepEqual(await find(q), ['Курс/Архив банка/rates.md'], q);
  const listing = 'Какие файлы в папке Архив банка?';
  assert.equal((await retrieveKnowledge(library, null, listing, null, 'global'))[0].text, 'Курс/Архив банка/rates.md');
  library.documents.get('long').enabled = false;
  for (const q of queries) assert.deepEqual(await find(q), [], q);
  assert.deepEqual(await find(listing), []);
  assert.deepEqual(await find('Mercury только в папке Архив музея'), []);
  assert.deepEqual(await find('Mercury только в папке Архив'), ['Курс/Архив/rates.md']);
  const natural = 'Когда курьер работает только в воскресенье?';
  assert.deepEqual(library.searchPlan('global', natural), { documentIds: new Set(['short', 'memo']), query: natural });
});

async function temporaryLibrary(t) {
  let library;
  t.after(() => library?.close());
  library = new KnowledgeBase(await testDirectory(t, 'scope'));
  return library;
}

test('a folder move during retrieval invalidates keyword and vector hits outside the requested module', async t => {
  const library = await temporaryLibrary(t);
  const id = await library.add('doc.md', 'Saffron.', 'global', { folderPath: 'Course/Module 2' });
  const doc = library.documents.get(id);
  const semantic = { search: async () => {
    await library.relabelFile({ previous: doc, folderPath: 'Course/Module 3' });
    return doc.chunks;
  } };
  assert.deepEqual(await retrieveKnowledge(library, semantic, 'Saffron only in Module 2', null, 'global'), []);
  const guard = {};
  const results = await retrieveKnowledge(library, null, 'Saffron only in Module 3', null, 'global', guard);
  assert.equal(results[0].name, 'Course/Module 3/doc.md');
  assert.ok(guard.current());
  await library.relabelFile({ previous: doc, folderPath: 'Course/Module 4' });
  assert.equal(guard.current(), false);
  // A known bare name is a restriction even if it disappears during the await.
  await library.relabelFile({ previous: doc, folderPath: 'Course/Archive' });
  assert.deepEqual(await retrieveKnowledge(library, semantic, 'Saffron only in Archive', null, 'global'), []);
});

test('pending listings and memory excerpts become stale when their material changes', async t => {
  const library = await temporaryLibrary(t);
  const file = await library.add('doc.md', 'Current.', 'work', { folderPath: 'Course' });
  const note = await library.add('Notes', 'Saffron.', 'work', { memory: true });
  const folders = {}, memory = {};
  assert.equal((await retrieveKnowledge(library, null, 'List files in folder Course', null, 'work', folders))[0].text, 'Course/doc.md');
  assert.equal((await retrieveKnowledge(library, null, 'Saffron', null, 'work', memory))[0].memory, true);
  assert.ok(folders.current() && memory.current());
  await library.setEnabled(file, false, 'work');
  assert.equal(folders.current(), false);
  assert.equal(memory.current(), true);
  await library.updateMemory(note, 'Notes', 'Current decision.', true);
  assert.equal(memory.current(), false);
});

test('a strict module path requires both its parent and its number', async () => {
  const library = new KnowledgeBase('unused');
  const add = (id, folderPath) => library.indexDocument(id, 'rates.md', 'Mercury costs $' + id + '.', 'global', { folderPath });
  const find = async query => (await retrieveKnowledge(library, null, query, null, 'global')).map(row => row.name);
  add('10', 'курс/модуль 1');
  add('20', 'Course/Module 1');
  add('30', 'Other/Module 2');
  const russian = 'Mercury только в папке курс/модуль 2';
  const english = 'Mercury only in Course/Module 2';
  assert.deepEqual(await find(russian), []);
  assert.deepEqual(await find(russian + '/лекции'), []);
  assert.deepEqual(await find(english), []);
  add('40', 'курс/модуль 2/лекции');
  add('50', 'Course/Module 2');
  assert.deepEqual(await find(russian), ['курс/модуль 2/лекции/rates.md']);
  assert.deepEqual(await find(russian + '/лекции'), ['курс/модуль 2/лекции/rates.md']);
  assert.equal(library.searchableIds('global', russian + '/семинары').size, 0);
  assert.deepEqual(await find(english), ['Course/Module 2/rates.md']);
  assert.deepEqual(await find('Only in Course/Module 2 find Mercury'), ['Course/Module 2/rates.md']);
});

test('a strict folder path must exist as a whole even without a module number', async () => {
  const library = new KnowledgeBase('unused');
  const add = (id, folderPath) => library.indexDocument(id, 'rates.md', 'Mercury costs $' + id + '.', 'global', { folderPath });
  const find = async query => (await retrieveKnowledge(library, null, query, null, 'global')).map(row => row.name);
  add('10', 'Course/Notes');
  add('20', 'Archive/Lectures');
  add('30', 'Course/Extra/Lectures');
  const query = 'Mercury only in Course/Lectures';
  assert.deepEqual(await find(query), []);
  assert.equal(library.searchableIds('global', 'Mercury только в папке Course/Lectures').size, 0);
  add('40', 'Course/Lectures/Spring');
  assert.deepEqual(await find(query), ['Course/Lectures/Spring/rates.md']);
  assert.deepEqual(await find('Only in folder Course/Lectures find Mercury'), ['Course/Lectures/Spring/rates.md']);
});

test('reimport updates the same copies, separate roots and profiles stay independent, removal never touches originals', async t => {
  const { app, temp, folder, put } = await fixture(t);
  await put('модуль 1/файл.txt', 'Old course material.');
  await put('модуль 10/файл.txt', 'Other course material.');
  await app.action('add-knowledge-folder', 'global');
  const before = app.snapshot().knowledgeDocuments.find(doc => doc.folderPath.endsWith('1'));
  await put('модуль 1/файл.txt', 'Updated course material.');
  await put('семинары/пример.txt', 'New course material.');
  await app.action('add-knowledge-folder', 'global');
  await app.action('set-knowledge-folder-enabled', { profileId:'global', folderPath:'матан/модуль 1', enabled:false });
  assert.equal(app.run("knowledgeBase.search('updated').length"), 0);
  assert.equal(app.run("knowledgeBase.search('матан модуль 1').length"), 0);
  assert.equal(app.run("knowledgeBase.search('other').length"), 1);
  await app.action('set-knowledge-folder-enabled', { profileId:'global', folderPath:'матан', enabled:true });
  const current = app.snapshot().knowledgeDocuments;
  assert.equal(current.length, 3);
  assert.equal(current.find(doc => doc.folderPath.endsWith('1')).id, before.id);
  assert.equal(app.run("knowledgeBase.search('old').length"), 0);
  assert.equal(app.run("knowledgeBase.search('updated').length"), 1);
  app.run("materialProfiles.push({ id: 'other', name: 'Other' })");
  await app.action('add-knowledge-folder', 'other');
  const otherRoot = path.join(temp, 'other', 'матан');
  await fs.mkdir(otherRoot, { recursive: true });
  await fs.writeFile(path.join(otherRoot, 'другой.txt'), 'Another course.');
  app.electron.dialog.showOpenDialog = async () => ({ filePaths: [otherRoot] });
  await app.action('add-knowledge-folder', 'global');
  await app.action('remove-knowledge-folder', { profileId:'global', folderPath:'матан/модуль 1' });
  const remaining = () => app.snapshot().knowledgeDocuments.filter(d => d.profileId === 'global').map(d => d.folderPath).sort();
  assert.deepEqual(remaining(), ['матан (2)', 'матан/модуль 10', 'матан/семинары']);
  await app.action('remove-knowledge-folder', { profileId:'global', folderPath:'матан' });
  assert.deepEqual(remaining(), ['матан (2)']);
  assert.equal(app.snapshot().knowledgeDocuments.length, 4);
  assert.equal(await fs.readFile(path.join(folder, 'модуль 1/файл.txt'), 'utf8'), 'Updated course material.');
  const listing = await retrieveKnowledge(app.run('knowledgeBase'), null, 'Покажи дерево папок', null, 'global');
  assert.equal(listing[0].text, 'матан (2)/другой.txt');
});

test('empty folders, cancellation and stopping during extraction all release the import lock', async t => {
  const { app, put } = await fixture(t);
  await app.action('add-knowledge-folder');
  assert.match(app.snapshot().problem, /No files|нет доступных файлов/);
  await put('first.md', 'Document');
  await put('second.md', 'Another document');
  app.run(`extractDocument = async () => {
    await action('stop-knowledge-import');
    return { name:'stopped.md', text:'Should not be saved.' };
  }`);
  await app.action('add-knowledge-folder');
  app.electron.dialog.showOpenDialog = async () => ({ canceled:true });
  await app.action('add-knowledge-folder');
  assert.equal(app.snapshot().knowledgeDocuments.length, 0);
  assert.equal(app.snapshot().knowledgeImport, undefined);
  assert.equal(app.snapshot().importingKnowledge, false);
});

test('unchecked files stay out of listings and search after reimport and restart', async t => {
  const { app, dataDir, put } = await fixture(t);
  await put('лекции/public.md', 'Открытые материалы.');
  await put('лекции/private.md', 'Личные материалы.');
  await app.action('add-knowledge-folder');
  const { id } = app.snapshot().knowledgeDocuments.find(item => item.name === 'private.md');
  await app.action('set-knowledge-enabled', { id, enabled: false, profileId: 'global' });
  await put('лекции/private.md', 'Скрытые материалы.');
  await app.action('add-knowledge-folder');
  const library = new KnowledgeBase(path.join(dataDir, 'knowledge'));
  assert.equal(await library.load(), 0);
  assert.equal(library.documents.get(id).enabled, false);
  assert.deepEqual(library.search('скрытые'), []);
  const listing = await retrieveKnowledge(library, null, 'Что в папке матан?', null, 'global');
  assert.equal(listing[0].text, 'матан/лекции/public.md');
  await library.setEnabled(id, true, 'global');
  assert.equal(library.search('скрытые')[0].name, 'матан/лекции/private.md');
});

test('large folder listings keep an overview of later modules within the excerpt budget', async () => {
  const library = new KnowledgeBase('unused');
  for (let i = 0; i < 300; i++) {
    library.indexDocument(String(i), 'Задача ' + i + '.md', 'Exercise.', 'course', { folderPath: 'матан/модуль 1/лекции' });
  }
  library.indexDocument('last', 'Тема.md', 'Topic.', 'course', { folderPath: 'матан/модуль 5/семинары' });
  const result = await retrieveKnowledge(library, null, 'Покажи дерево папок матан', null, 'course');
  assert.equal(result.length, 5);
  assert.ok(result.every(item => item.text.length <= 1200));
  assert.match(result[0].text, /матан\/модуль 5\/семинары\//);
  assert.ok(result.at(-1).text.endsWith('…'));
});

test('a second scan skips unchanged files and does not follow a link substituted during the import', async t => {
  const { app, temp, folder, put, readFile } = await fixture(t);
  await put('lecture.md', 'Unchanged lecture.');
  await app.action('add-knowledge-folder');
  readFile.mock.resetCalls();
  await app.action('add-knowledge-folder');
  assert.equal(readFile.mock.callCount(), 0);
  await put('lecture.md', 'Now changed.');
  await app.action('add-knowledge-folder');
  assert.equal(readFile.mock.callCount(), 1);
  assert.equal(app.run("knowledgeBase.search('changed').length"), 1);
  if (process.platform !== 'win32') {
    await put('first.md', 'First.');
    await put('seminar/note.md', 'Note.');
    const external = path.join(temp, 'external');
    await fs.mkdir(external);
    await fs.writeFile(path.join(external, 'note.md'), 'Outside.');
    readFile.mock.mockImplementationOnce(async (...args) => {
      await fs.rename(path.join(folder, 'seminar'), path.join(temp, 'moved'));
      await fs.symlink(external, path.join(folder, 'seminar'));
      return fs.readFile(...args);
    });
    await app.action('add-knowledge-folder');
    assert.equal(app.run("knowledgeBase.search('outside').length"), 0);
    assert.match(app.snapshot().problem, /матан\/seminar\/note.md/);
  }
});
