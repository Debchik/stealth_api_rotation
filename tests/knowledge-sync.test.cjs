const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const scenario = require('./helpers/app-scenario.cjs');
const testDirectory = require('./helpers/test-directory.cjs');
const { KnowledgeBase } = require('../src/knowledge/library.cjs');
const { LinkedSources } = require('../src/knowledge/linked-sources.cjs');
const { retrieveKnowledge } = require('../src/knowledge/retrieval.cjs');
const { SemanticIndex } = require('../src/knowledge/semantic-index.cjs');

async function fixture(t) {
  const apps = [];
  t.after(() => Promise.all(apps.map(app => app.run('closeMaterials()'))));
  const temp = await testDirectory(t, 'sync');
  const dataDir = path.join(temp, 'data');
  const root = path.join(temp, 'матан');
  const put = async (name, body) => {
    const file = path.join(root, name);
    await fs.mkdir(path.dirname(file), { recursive:true });
    await fs.writeFile(file, body);
    return file;
  };
  const open = () => {
    const app = scenario({ dataDir, fileSystem:fs });
    app.electron.dialog.showOpenDialog = async () => ({ filePaths:[root] });
    apps.push(app);
    return app;
  };
  return { app:open(), open, root, dataDir, temp, put };
}

const list = app => app.snapshot().knowledgeDocuments;
const refresh = app => app.run('refreshKnowledge()');
const search = (app, query) => app.run('knowledgeBase').search(query);
const change = (folderPath, enabled) => ({ profileId:'global', folderPath, enabled });

async function eventually(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await delay(50);
  }
  assert.fail('Expected background update within five seconds');
}

test('Obsidian indexes only visible Markdown notes and keeps the vault local to its profile', async t => {
  const { app, root, put, temp } = await fixture(t);
  const note = await put('Курс/План.MD', 'Зачёт назначен на пятницу. [[Конспект]]');
  await put('Конспект.md', 'Другие сведения.');
  await put('audio.mp3', 'Attachment.');
  await put('export.txt', 'Text.');
  await put('notes.canvas', 'Canvas.');
  await put('.trash/Удалено.md', 'Deleted.');
  await put('.obsidian/plugins/README.md', 'Settings.');
  if (process.platform !== 'win32') {
    const outside = path.join(temp, 'outside.md');
    await fs.writeFile(outside, 'Outside.');
    await fs.symlink(outside, path.join(root, 'link.md'));
  }
  const extract = t.mock.fn(app.run('extractDocument'));
  app.run('fn => { extractDocument = fn; }')(extract);
  app.run("materialProfiles = [{id:'course', name:'Course'}]");
  app.electron.dialog.showOpenDialog = async (_, options) => {
    assert.deepEqual(Array.from(options.properties), ['openDirectory']);
    assert.match(options.title, /Obsidian/);
    return { filePaths: [root] };
  };
  await app.action('connect-obsidian', 'course');
  await app.action('connect-obsidian', 'course');
  assert.equal(extract.mock.callCount(), 2);
  assert.equal(list(app).length, 2);
  assert.ok(list(app).every(doc => doc.obsidian && doc.linked && doc.profileId === 'course'));
  assert.ok(!JSON.stringify(list(app)).includes(temp));
  assert.doesNotMatch(JSON.stringify(list(app)), /пятницу|fileIdentity|folderKey/);
  assert.doesNotMatch((await app.send('Зачёт')).text, /пятницу/);
  app.complete({text:'Unknown'});
  await app.action('material-profile', 'course');
  for (const question of ['Зачёт', 'Когда сдавать экзамен по [[План]]?']) {
    const request = await app.send(question);
    assert.match(request.text, /пятницу/);
    assert.doesNotMatch(request.text, /Другие сведения/);
    assert.equal(app.chat().messages.at(-2).context.knowledgeSources[0].name, 'матан/Курс/План.MD');
    app.complete({ text:'Friday' });
  }
  // A retry reconstructed from saved history still knows which text the user entered.
  delete app.chat().lastPreparedRequest;
  await app.action('retry');
  assert.match(app.calls.at(-1).text, /пятницу/);
  app.complete({text:'Friday'});
  const removed = list(app).find(doc => doc.name === 'Конспект.md');
  await app.action('remove-knowledge-document', removed.id);
  await app.action('connect-obsidian', 'course');
  assert.deepEqual(list(app).map(doc => doc.name), ['План.MD']);
  await app.action('widget-preferences', {knowledgeSearch:false});
  assert.doesNotMatch((await app.send('[[План]]')).text, /пятницу/);
  app.complete({text:'Unknown'});
  await app.action('widget-preferences', {knowledgeSearch:true});
  await app.action('mode', 'plain');
  assert.doesNotMatch((await app.send('[[План]]')).text, /пятницу/);
  app.complete({text:'Unknown'});
  await app.action('remove-knowledge-folder', { profileId:'course', folderPath:'матан' });
  await put('new.md', 'After disconnect.');
  await refresh(app);
  assert.deepEqual(list(app), []);
  assert.equal(await fs.readFile(note, 'utf8'), 'Зачёт назначен на пятницу. [[Конспект]]');
});

test('a vault stays Markdown-only after restart and unavailable notes cannot enter search or a pending preview', async t => {
  t.mock.method(SemanticIndex.prototype, 'refresh', () => {});
  const { app, open, put, root } = await fixture(t);
  const original = await put('old.md', 'Saffron receipt.');
  await app.action('connect-obsidian');
  const [{ id }] = list(app);
  await app.run('closeMaterials()');
  await fs.rename(original, path.join(root, 'moved.md'));
  await put('attachment.txt', 'Unwanted.');
  await put('other.md', 'Other.');
  const next = open();
  await next.run('loadMaterials()');
  await eventually(() => list(next).length === 2 && !next.snapshot().importingKnowledge);
  const library = next.run('knowledgeBase');
  const find = (question, guard) => retrieveKnowledge(library, null, question, null, 'global', guard);
  assert.ok(list(next).every(doc => doc.obsidian && doc.linked));
  assert.equal(library.documents.get(id).name, 'moved.md');
  for (const q of ['Saffron', '[[moved]]', 'folder tree']) assert.deepEqual(await find(q, {includeMemory:false}), []);
  const keyword = {}, reference = {};
  assert.equal((await find('Saffron', keyword)).length, 1);
  assert.equal((await find('[[moved]]', reference)).length, 1);
  await fs.unlink(path.join(root, 'moved.md'));
  await refresh(next);
  assert.equal(keyword.current(), false);
  assert.equal(reference.current(), false);
  assert.deepEqual(await find('[[moved]]'), []);
  assert.deepEqual(await find('Saffron'), []);
  assert.doesNotMatch((await find('folder tree'))[0].text, /moved/);
  await put('moved.md', 'Updated receipt.');
  await refresh(next);
  assert.equal((await find('[[moved]]'))[0].text, 'Updated receipt.');
  await next.action('set-knowledge-folder-enabled', change('матан', false));
  await put('new.md', 'Saffron.');
  await refresh(next);
  assert.deepEqual(await find('[[new]]'), []);
  assert.deepEqual(await find('Saffron'), []);
});

test('typed wikilinks select unambiguous enabled notes by title or path without following embedded links', async () => {
  const library = new KnowledgeBase('unused');
  const add = (id, folderPath, text, enabled = true) => library.indexDocument(id, 'Plan.md', text, 'work', { folderPath, obsidian:true, enabled });
  add('a', 'Vault/Team', 'Introduction. '.repeat(120) + '\n# Launch\nMay 10.');
  add('b', 'Vault/Archive', 'Archived.', false);
  library.indexDocument('c', 'Brief.md', 'See [[Plan]].', 'work', { folderPath:'Vault', obsidian:true });
  library.indexDocument('d', 'Brief.md', 'Other profile.', 'personal', { folderPath:'Vault', obsidian:true });
  library.indexDocument('e', 'Plan.md', 'Ordinary file.', 'work', { folderPath:'Folder' });
  const find = question => retrieveKnowledge(library, null, question, null, 'work');
  for (const question of ['[[Plan]]', '[[Archive/Plan]]', '[[Folder/Plan]]', '[[../Plan]]', '[[missing]]']) {
    assert.deepEqual(await find(question), []);
  }
  const notes = await find('Compare [[team/plan.md#Launch|milestone]] and [[Brief]]');
  assert.deepEqual(notes.map(item => item.name), ['Vault/Team/Plan.md', 'Vault/Brief.md']);
  assert.match(notes[0].text, /May 10/);
  assert.deepEqual((await find('[[Brief]]')).map(row => row.text), ['See [[Plan]].']);
  assert.deepEqual((await find('[[Vault/Team/Plan]] only in folder Archive')), []);
});

test('only typed links request a note directly, subject to the same five-excerpt budget', async () => {
  const app = scenario();
  const library = app.run('knowledgeBase');
  for (let i = 0; i < 6; i++) {
    library.indexDocument(String(i), i + '.md', 'Secret ' + i, 'global', { folderPath:'Vault', obsidian:true });
  }
  const links = '[[0]] [[1]] [[2]] [[3]] [[4]] [[5]]';
  const screen = await app.send({ text:'', screenText:links });
  assert.doesNotMatch(screen.text, /Secret/);
  app.complete({text:'Unknown'});
  const typed = await app.send(links);
  assert.equal(typed.text.match(/Secret/g).length, 5);
  assert.doesNotMatch(typed.text, /Secret 5/);
  app.complete({text:'Done'});
});

test('Obsidian rejects attachment-only folders and never silently switches an existing folder to a different source type', async t => {
  const { app, put } = await fixture(t);
  await put('attachment.txt', 'Private attachment.');
  await app.action('connect-obsidian');
  assert.match(app.snapshot().problem, /No Markdown notes/);
  assert.deepEqual(list(app), []);
  await put('Note.md', 'Note body.');
  await app.action('connect-obsidian');
  await app.action('add-knowledge-folder');
  assert.match(app.snapshot().problem, /already connected/);
  assert.deepEqual(list(app).map(doc => doc.name), ['Note.md']);
  assert.equal(app.snapshot().importingKnowledge, false);
});

test('restart picks up edits, renames and additions, then watches ongoing changes without import actions', async t => {
  t.mock.method(SemanticIndex.prototype, 'refresh', () => {});
  const { app, open, root, put, dataDir, temp } = await fixture(t);
  const old = await put('лекции/задачи.md', 'Before restart.');
  await app.action('add-knowledge-folder');
  const id = list(app)[0].id;
  assert.ok(list(app)[0].linked);
  const database = path.join(dataDir, 'knowledge.sqlite');
  if (process.platform !== 'win32') assert.equal((await fs.stat(database)).mode & 0o777, 0o600);
  await assert.rejects(fs.stat(path.join(dataDir, 'knowledge', 'sources.json')), { code:'ENOENT' });
  assert.equal((await app.run('knowledgeBase').store.getSources())[0].path, await fs.realpath(root));
  await fs.writeFile(old, 'Updated calculus manuscript.');
  await fs.rename(path.dirname(old), path.join(root, 'семинары'));
  const added = await put('новое.md', 'Fresh text.');
  const next = open();
  await next.run('loadMaterials()');
  await eventually(() => list(next).length === 2 && !next.snapshot().importingKnowledge);
  assert.equal(list(next).find(doc => doc.id === id).folderPath, 'матан/семинары');
  assert.equal(search(next, 'before').length, 0);
  assert.equal(search(next, 'updated').length, 1);
  assert.doesNotMatch(JSON.stringify(list(next)), /fileIdentity|fileStamp|folderKey|sources.json/);
  assert.ok(!JSON.stringify(list(next)).includes(temp));
  await fs.writeFile(added, 'Automatic refresh in progress.');
  await eventually(() => search(next, 'automatic').length && !next.snapshot().importingKnowledge);
  assert.equal(search(next, 'fresh').length, 0);
});

test('a legacy source stays linked after migration and later sync choices only update SQLite', async t => {
  const temp = await testDirectory(t, 'source-migration');
  const directory = path.join(temp, 'knowledge');
  const file = path.join(directory, 'sources.json');
  const key = randomUUID();
  const original = JSON.stringify([{
    path: path.join(temp, 'notes.txt'), profileId: 'global', key, folder: false, ignored: [], disabled: [],
  }]);
  await fs.mkdir(directory);
  await fs.writeFile(file, original);
  await fs.writeFile(path.join(directory, key + '.json'), JSON.stringify({ name: 'notes.txt', text: 'Original.' }));
  for (const first of [true, false]) {
    const library = new KnowledgeBase(directory);
    try {
      await library.load();
      const links = new LinkedSources({ library });
      await links.load();
      assert.equal(library.documents.get(key).linked, first);
      if (first) {
        links.sources[0].paused = true;
        await links.save();
      } else assert.equal(links.sources[0].paused, true);
    } finally { await library.close(); }
  }
  assert.equal(await fs.readFile(file, 'utf8'), original);
});

test('moving an unchecked file preserves its ID even with a replacement at its old path and a renamed root', async t => {
  const { app, root, put, temp } = await fixture(t);
  const file = await put('модуль 1/notes.txt', 'Old record.');
  await app.action('add-knowledge-folder');
  const { id } = list(app)[0];
  await app.action('set-knowledge-enabled', { id, enabled:false, profileId:'global' });
  await fs.mkdir(path.join(root, 'модуль 2'));
  await fs.rename(file, path.join(root, 'модуль 2/renamed.txt'));
  await put('модуль 1/notes.txt', 'Replacement text.');
  await fs.rename(root, path.join(temp, 'курс'));
  await refresh(app);
  const renamed = list(app).find(doc => doc.id === id);
  assert.equal(renamed.folderPath, 'курс/модуль 2');
  assert.equal(renamed.name, 'renamed.txt');
  assert.equal(renamed.enabled, false);
  assert.equal(list(app).length, 2);
  assert.equal(search(app, 'old').length, 0);
  assert.equal(search(app, 'replacement')[0].name, 'курс/модуль 1/notes.txt');
});

test('moving an enabled file or a whole directory into an unchecked branch excludes it across restarts', async t => {
  const { app, root, put, dataDir } = await fixture(t);
  const file = await put('alpha.txt', 'Public.');
  await put('drafts/beta.txt', 'Saffron notes.');
  await put('private/old.txt', 'Archived.');
  await app.action('add-knowledge-folder');
  await app.action('set-knowledge-folder-enabled', change('матан/private', false));
  await fs.rename(file, path.join(root, 'private/alpha.txt'));
  await put('private/alpha.txt', 'Saffron receipt.');
  await fs.rename(path.join(root, 'drafts'), path.join(root, 'private/drafts'));
  await refresh(app);
  assert.equal(list(app).length, 3);
  assert.ok(list(app).every(doc => !doc.enabled && doc.folderPath.startsWith('матан/private')));
  const reopened = new KnowledgeBase(path.join(dataDir, 'knowledge'));
  try {
    await reopened.load();
    assert.deepEqual(await retrieveKnowledge(reopened, null, 'Saffron', null, 'global'), []);
  } finally { await reopened.close(); }

  // An individual opt-in is still respected on subsequent edits in the same folder.
  const { id } = list(app).find(doc => doc.name === 'alpha.txt');
  await app.action('set-knowledge-enabled', { id, profileId: 'global', enabled: true });
  await put('private/alpha.txt', 'Saffron invoice.');
  await refresh(app);
  assert.deepEqual(search(app, 'Saffron').map(hit => hit.text), ['Saffron invoice.']);
});

test('a failed extraction after a move into an unchecked branch also excludes the last saved copy', async t => {
  const { app, root, put } = await fixture(t);
  const file = await put('prior.txt', 'Saffron receipt.');
  await put('private/old.txt', 'Archived.');
  await app.action('add-knowledge-folder');
  await app.action('set-knowledge-folder-enabled', change('матан/private', false));
  await fs.rename(file, path.join(root, 'private/prior.txt'));
  await put('private/prior.txt', Buffer.from([0, 0xff, 1]));
  await refresh(app);
  const saved = list(app).find(doc => doc.name === 'prior.txt');
  assert.ok(saved.unavailable);
  assert.equal(saved.folderPath, 'матан/private');
  assert.deepEqual(search(app, 'Saffron'), []);
});

test('renaming a linked root keeps offline copies in the same tree so removing it stops sync', async t => {
  const { app, root, put, temp, dataDir } = await fixture(t);
  const missing = await put('notes/old.md', 'Archived lecture.');
  await put('current.md', 'Current lecture.');
  await app.action('add-knowledge-folder');
  await fs.unlink(missing);
  await fs.rename(root, path.join(temp, 'курс'));
  await refresh(app);
  const offline = list(app).find(doc => doc.unavailable);
  assert.equal(offline.folderPath, 'курс/notes');
  assert.equal(search(app, 'archived')[0].name, 'курс/notes/old.md');
  const reopened = new KnowledgeBase(path.join(dataDir, 'knowledge'));
  try {
    await reopened.load();
    assert.equal(reopened.documents.get(offline.id).folderPath, 'курс/notes');
  } finally { await reopened.close(); }
  await app.action('remove-knowledge-folder', change('курс'));
  await refresh(app);
  assert.equal(list(app).length, 0);
});

test('one missing cached document cannot block updates to other documents in a renamed root', async t => {
  const { app, root, put, temp } = await fixture(t);
  const missing = await put('old.md', 'Archived lecture.');
  await put('current.md', 'First version.');
  await app.action('add-knowledge-folder');
  const { id } = list(app).find(doc => doc.name === 'old.md');
  await fs.unlink(missing);
  await app.run('knowledgeBase').store.remove(id);
  await put('current.md', 'Updated lecture.');
  await fs.rename(root, path.join(temp, 'курс'));
  await refresh(app);
  assert.deepEqual(search(app, 'updated').map(doc => doc.name), ['курс/current.md']);
  assert.ok(!list(app).find(doc => doc.name === 'current.md').unavailable);
  assert.equal(search(app, 'archived')[0].name, 'курс/old.md');
  await app.action('remove-knowledge-folder', change('курс'));
  await refresh(app);
  assert.equal(list(app).length, 0);
});

test('standalone files survive atomic replacement and rename, keep the last copy offline and relink after a move', async t => {
  const { app, put, temp } = await fixture(t);
  const file = await put('initial.md', 'Original content.');
  app.electron.dialog.showOpenDialog = async () => ({ filePaths:[file] });
  await app.action('add-knowledge-files');
  const { id } = list(app)[0];
  const replacement = await put('scratch.md', 'Replacement content.');
  await fs.rename(replacement, file);
  await refresh(app);
  assert.equal(search(app, 'replacement')[0].name, 'initial.md');
  await fs.rename(file, replacement);
  await refresh(app);
  assert.equal(list(app)[0].name, 'scratch.md');
  const moved = path.join(temp, 'moved.md');
  await fs.rename(replacement, moved);
  await refresh(app);
  assert.ok(list(app)[0].unavailable);
  assert.equal(search(app, 'replacement').length, 1);
  app.electron.dialog.showOpenDialog = async () => ({ filePaths:[moved] });
  await app.action('link-knowledge-file', { id, profileId:'global' });
  await fs.writeFile(moved, 'Current content.');
  await refresh(app);
  assert.equal(list(app).length, 1);
  assert.equal(list(app)[0].id, id);
  assert.ok(!list(app)[0].unavailable);
  assert.equal(search(app, 'current')[0].name, 'moved.md');
  await app.action('remove-knowledge-document', id);
  await refresh(app);
  assert.equal(list(app).length, 0);
});

test('manual removals, disabled subtrees and symlink boundaries survive automatic updates', async t => {
  const { app, root, put, temp } = await fixture(t);
  const file = await put('forget.md', 'Discard.');
  await put('disabled/one.md', 'First.');
  await put('ignored/one.md', 'Other.');
  await put('keep.md', 'Keep.');
  await app.action('add-knowledge-folder');
  await app.action('set-knowledge-folder-enabled', change('матан/disabled', false));
  await app.action('remove-knowledge-folder', change('матан/ignored'));
  await app.action('remove-knowledge-document', list(app).find(doc => doc.name === 'forget.md').id);
  await fs.rename(file, path.join(root, 'renamed.md'));
  await put('ignored/two.md', 'Ignored.');
  await put('disabled/deeper/two.md', 'Private.');
  if (process.platform !== 'win32') {
    const outside = path.join(temp, 'outside.txt');
    await fs.writeFile(outside, 'Outside.');
    await fs.unlink(path.join(root, 'keep.md'));
    await fs.symlink(outside, path.join(root, 'keep.md'));
  }
  await refresh(app);
  assert.equal(list(app).length, 3);
  assert.equal(list(app).filter(doc => doc.enabled).length, 1);
  assert.equal(search(app, 'private').length, 0);
  assert.equal(search(app, 'outside').length, 0);
  assert.equal(search(app, 'keep').length, 1);
  await app.action('remove-knowledge-folder', change('матан'));
  await put('new.md', 'Another.');
  await refresh(app);
  assert.equal(list(app).length, 0);
});

test('linking pre-sync folders and standalone documents updates existing entries in place', async t => {
  const { app, root, put, temp } = await fixture(t);
  await put('file.md', 'Updated text.');
  const folderKey = createHash('sha256').update(await fs.realpath(root)).digest('hex');
  const library = app.run('knowledgeBase');
  const first = await library.add('file.md', 'Old text.', 'global', { folderPath:'матан', folderKey, enabled:false });
  const renamed = await library.add('oldname.md', 'Unique lecture.', 'global', { folderPath:'матан', folderKey, enabled:false });
  await put('deeper/newname.md', 'Unique lecture.');
  const second = await library.add('summary.md', 'Old content.');
  const original = path.join(temp, 'summary.md');
  await fs.writeFile(original, 'Updated content.');
  await app.action('add-knowledge-folder');
  app.electron.dialog.showOpenDialog = async () => ({ filePaths:[original] });
  await app.action('link-knowledge-file', { id:second, profileId:'global' });
  assert.equal(list(app).length, 3);
  assert.ok(list(app).every(doc => doc.linked));
  assert.equal(library.documents.get(renamed).name, 'newname.md');
  assert.equal(library.documents.get(renamed).enabled, false);
  assert.equal(library.documents.get(first).enabled, false);
  assert.equal(library.documents.get(second).chunks[0].text, 'Updated content.');
  assert.equal(library.documents.get(first).chunks[0].text, 'Updated text.');
});

test('search finds code in misleadingly named subtrees and honors explicit scope and profile choices', async () => {
  const library = new KnowledgeBase('unused');
  const add = (id, folderPath, text, profile = 'math', enabled = true) =>
    library.indexDocument(id, 'main.py', text, profile, { folderPath, enabled });
  add('red-herring', 'курс/модуль 2/binary search', 'print("Hello world")');
  add('actual', 'курс/архив/музыка/src', 'def binarySearch(array, key): return bisect_left(array, key)');
  add('private', 'курс/модуль 2', 'def binary_search(array, key): pass', 'math', false);
  add('other', 'курс/модуль 2', 'def binarySearch(array, key): pass', 'other');
  const find = query => retrieveKnowledge(library, null, query, null, 'math');
  for (const query of ['binary search', 'binarysearch', 'binary_search', 'Где binarySearch из модуля 2?']) {
    assert.deepEqual((await find(query)).map(doc => doc.name), ['курс/архив/музыка/src/main.py']);
  }
  assert.deepEqual(await find('Найди binarySearch только в модуле 2'), []);
  assert.equal((await find('Какие файлы в модуле 2?'))[0].text, 'курс/модуль 2/binary search/main.py');
});

test('renaming a branch reuses the extracted text and carries over branch rules for future files', async t => {
  const { app, root, put } = await fixture(t);
  await put('drafts/a.md', 'Calculus.');
  await put('old/b.md', 'Archive.');
  await app.action('add-knowledge-folder');
  await app.action('set-knowledge-folder-enabled', change('матан/drafts', false));
  await app.action('remove-knowledge-folder', change('матан/old'));
  const original = app.run('extractDocument');
  const extract = t.mock.fn(original);
  app.run('fn => { extractDocument = fn; }')(extract);
  await fs.rename(path.join(root, 'drafts'), path.join(root, 'new'));
  await fs.rename(path.join(root, 'old'), path.join(root, 'moved'));
  await refresh(app);
  assert.equal(extract.mock.callCount(), 0);
  app.run('fn => { extractDocument = fn; }')(original);
  await put('new/lesson.md', 'Second.');
  await put('moved/lesson.md', 'Private.');
  await refresh(app);
  assert.equal(list(app).length, 2);
  assert.ok(list(app).every(doc => !doc.enabled && doc.folderPath === 'матан/new'));
  await app.action('set-knowledge-folder-enabled', change('матан/new', true));
  assert.equal(search(app, 'calculus')[0].name, 'матан/new/a.md');
});
