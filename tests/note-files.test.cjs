const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const scenario = require('./helpers/app-scenario.cjs');
const testDirectory = require('./helpers/test-directory.cjs');
const { bindNotepad } = require('../src/main/windows/notepad.cjs');
const { noteFile, exportName, exportNote } = require('../src/conversation/note-files.cjs');
const { fromDelta, runs } = require('../src/shared/note-text.js');
const { bounds } = require('../src/shared/note-canvas.js');
const { localHistory } = require('../src/main/sync/merge.cjs');

const question = { name: 'Уточнить', format: 'txt', text: 'Обсудить бюджет' };
const plan = { name: 'План', format: 'md', text: '## Отчёт\n\n- [ ] Проверить [[T1]]' };
const sketch = {
  name: 'Схема', format: 'canvas', text: 'Проект <script> & 🚀',
  shapes: [
    { tool: 'pen', color: '#252a36', weight: 4, points: [-50, 20, 1, 100, 10, 30] },
    { tool: 'arrow', color: '#3869d4', weight: 2, points: [5, 0, 100, 90] },
    { tool: 'text', color: '#158567', weight: 2, points: [10, 0], label: 'Проект <script> & 🚀', width: 220 },
  ],
};

test('canvas labels are searchable, shapes survive a restart and SVG is cropped to the drawing', async t => {
  const dataDir = await testDirectory(t, 'note-canvas');
  const app = scenario({ dataDir });
  assert.ok(await editor(app).edit(0, { ...sketch, text: 'forged', html: '<img>' }));
  const { canvasId } = app.chat().noteFiles[0];
  assert.ok(canvasId);
  assert.deepEqual(app.chat().noteFiles[0], { ...sketch, canvasId });
  const id = app.chat().id;
  assert.equal((await app.action('search-history', 'Проект'))[0], id);
  assert.doesNotMatch(JSON.stringify(app.snapshot()), /Проект <script>|forged/);
  await app.historyStore.close();
  const next = scenario({ dataDir });
  await next.run('restoreHistory({})');
  const [file] = next.run('sessions.find(s => s.noteFiles).noteFiles');
  assert.deepEqual(file, { ...sketch, canvasId });
  const doc = editor(next);
  assert.ok(await doc.edit(0, { ...sketch, name: 'New title', canvasId: 'legacy-7' }));
  assert.equal(next.chat().noteFiles[0].canvasId, canvasId);
  assert.ok(await doc.edit(0, null));
  assert.ok(await doc.edit(0, sketch));
  assert.notEqual(next.chat().noteFiles[0].canvasId, canvasId);
  assert.equal(exportName(file), 'Схема.svg');
  const svg = exportNote(file);
  assert.match(svg, /Проект &lt;script&gt; &amp; 🚀/);
  assert.doesNotMatch(svg, /<script>|<img/);
  assert.ok(bounds(file.shapes).x < -50);
  assert.ok(bounds(file.shapes).w >= 280);
});

test('canvas imports accept only bounded coordinates, known tools and numeric widths', () => {
  const stroke = sketch.shapes[0];
  for (const fields of [
    { points: [1, 2, 3] }, { points: [NaN, 0] }, { points: [0, Infinity] },
    { points: [0, 1000001] }, { tool: 'html' }, { color: 'url(https://example.com)' },
    { weight: -1 }, { tool: 'text', label: 'missing width', points: [0, 0] },
  ]) assert.equal(noteFile({ ...sketch, shapes: [{ ...stroke, ...fields }] }), undefined);
  assert.equal(noteFile({ ...sketch, shapes: Array(10001).fill(stroke) }), undefined);
  assert.equal(noteFile({ ...sketch, shapes: null }), undefined);
  assert.deepEqual(noteFile({ ...sketch, shapes: [] }), { name: 'Схема', format: 'canvas', shapes: [], text: '' });
});

test('the global notes shortcut can be reassigned or disabled and preserves existing shortcuts', async () => {
  const app = scenario();
  let toggles = 0;
  app.application.windows.detached.toggleNotepad = () => toggles++;
  await app.register();
  const chord = 'Control+Alt+M';
  assert.equal(app.snapshot().preferences.shortcuts.notepad, chord);
  app.shortcuts.get(chord)();
  await Promise.resolve();
  assert.equal(toggles, 1);
  const assign = notepad => app.action('preferences', { shortcuts: { ...app.snapshot().preferences.shortcuts, notepad } });
  await assign('Control+Shift+F9');
  assert.equal(app.shortcuts.has(chord), false);
  app.shortcuts.get('Control+Shift+F9')();
  await Promise.resolve();
  assert.equal(toggles, 2);
  await assign('');
  assert.equal(app.shortcuts.has('Control+Shift+F9'), false);
  assert.equal(app.run("mergeShortcuts({ listen: 'Ctrl+Option+M' }).notepad"), '');
  assert.equal(app.run("mergeShortcuts({ notepad: '' }).notepad"), '');
});

test('rich text stores clean ranges, including the final paragraph, without changing searchable text', async () => {
  const file = {
    name: 'Сводка', format: 'rtf',
    ...fromDelta([
      { insert: 'До встречи', attributes: { font: 'Georgia', size: '20pt', bold: true, link: 'ignored' } },
      { insert: '\n', attributes: { align: 'center' } },
      { insert: 'Звонок 📞' }, { insert: '\n', attributes: { list: 'unchecked' } },
    ]),
  };
  assert.equal(file.text, 'До встречи\nЗвонок 📞');
  assert.equal(file.styles.at(-1).end, file.text.length + 1);
  assert.deepEqual(fromDelta([...runs(file)]), { text: file.text, styles: file.styles });
  assert.ok(!JSON.stringify(file).includes('ignored'));
  const app = scenario();
  assert.ok(await editor(app).edit(0, file));
  assert.deepEqual((await app.historyStore.load()).sessions[0].noteFiles, [file]);
  assert.equal((await app.action('search-history', 'Звонок'))[0], app.chat().id);
  assert.ok(!JSON.stringify(app.snapshot()).includes('Звонок 📞'));
});

test('rich note validation strips unsafe attributes and rejects overlapping or out-of-range spans', () => {
  const file = { format: 'rtf', name: 'Title', text: 'example' };
  const span = { start: 0, end: 3, italic: true };
  const clean = noteFile({ ...file, styles: [{ ...span, color: 'var(--x)', font: 'other', size: '9999pt', html: '<img>' }] });
  assert.deepEqual(clean.styles, [span]);
  for (const styles of [[span, span], [{ ...span, end: 9 }], [{ ...span, start: -1 }], [null], 'bad']) {
    assert.equal(noteFile({ ...file, styles }), undefined);
  }
});

test('RTF escapes literal markup, Unicode and tabs and writes color, font size and list markers', () => {
  const file = {
    format: 'rtf', name: 'Test',
    ...fromDelta([
      { insert: '{\\b} Я\t😀', attributes: { size: '18pt', color: '#ff8000', underline: true } },
      { insert: '\n', attributes: { list: 'ordered' } },
    ]),
  };
  const output = exportNote(file);
  for (const part of ['{\\rtf1', '\\red255\\green128\\blue0;', '\\fs36\\ul\\cf1', '1.\\tab ', '\\{\\\\b\\}', '\\u1071?', '\\u-10179?\\u-8704?']) {
    assert.ok(output.includes(part), part);
  }
  assert.equal(exportNote(plan), plan.text);
});

function editor(app, dialog = {}, hide) {
  const handlers = new Map();
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame: {}, ipc: { handle: (name, fn) => handlers.set(name, fn), on: (name, fn) => handlers.set(name, fn) },
  });
  const window = { webContents, isDestroyed: () => false, isVisible: () => true };
  bindNotepad(window, app.application, undefined, dialog, hide);
  const event = { senderFrame: webContents.mainFrame };
  return {
    handlers,
    put: bytes => handlers.get('put-note-image')(event, bytes),
    read: id => handlers.get('read-note-image')(event, id),
    hide: () => handlers.get('hide-notepad')(event),
    edit: (index, file) => handlers.get('edit-note')(event, index, file),
    exportFile: (index, png) => handlers.get('export-note')(event, index, png),
  };
}

test('pasted pictures are scoped to one chat, stay out of sync and survive a restart until deletion', async t => {
  const dataDir = await testDirectory(t, 'note-images');
  const app = scenario({ dataDir, fileSystem: fs });
  const doc = editor(app);
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const huge = Buffer.from(bytes);
  huge.writeUInt32BE(50000, 16);
  for (const bad of [huge, 'abc', Buffer.alloc(40)]) assert.equal(await doc.put(bad), undefined);
  const image = await doc.put(bytes);
  const background = { tool: 'image', image, points: [0, 0, 40, 40] };
  const file = { ...sketch, shapes: [background, ...sketch.shapes] };
  assert.deepEqual(await doc.read(image), bytes);
  assert.equal(await doc.handlers.get('read-note-image')({ senderFrame: {} }, image), undefined);
  for (const bad of ['../../a', 'file:///a', '00000000-0000-0000-0000-000000000000']) {
    assert.equal(await doc.read(bad), undefined);
    assert.equal(await doc.edit(0, { ...file, shapes: [{ ...background, image: bad }] }), false);
  }
  assert.equal(await doc.edit(0, file), true);
  assert.equal(app.application.sessions.sessionImages(app.chat()).length, 0);
  const id = app.chat().id;
  const { canvasId } = app.chat().noteFiles[0];
  assert.deepEqual(localHistory([app.chat()]).get(id).noteFiles[0], { ...sketch, canvasId });
  assert.ok(!JSON.stringify(app.snapshot()).includes(image));
  assert.deepEqual((await app.historyStore.load()).sessions[0].noteFiles, [{ ...file, canvasId }]);
  await app.historyStore.close();
  const next = scenario({ dataDir, fileSystem: fs });
  await next.run('restoreHistory({})');
  const restored = editor(next);
  assert.deepEqual(await restored.read(image), bytes);
  const disk = path.join(dataDir, 'images', image + '.png');
  await next.application.attachments.deleteUnusedImage({ path: disk });
  assert.deepEqual(await fs.readFile(disk), bytes);
  await next.action('new-incognito');
  assert.equal(await restored.read(image), undefined);
  const temporary = editor(next);
  assert.equal(await temporary.read(image), undefined);
  assert.equal(await temporary.edit(0, file), false);
  const privateId = await temporary.put(bytes);
  assert.ok(await temporary.edit(0, { ...sketch, shapes: [{ ...background, image: privateId }] }));
  assert.deepEqual(await editor(next).read(privateId), bytes);
  assert.deepEqual(await fs.readdir(path.dirname(disk)), [image + '.png']);
  next.electron.dialog.showMessageBox = async () => ({ response: 1 });
  await next.action('delete-history', [id]);
  assert.deepEqual(await fs.readdir(path.dirname(disk)), []);
});

test('only canvas notes can export PNG and incognito blocks both image formats', async () => {
  const app = scenario();
  const dialog = { showSaveDialog: () => assert.fail('No save dialog expected') };
  const doc = editor(app, dialog);
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  await doc.edit(0, question);
  assert.equal(await doc.exportFile(0, png), false);
  await doc.edit(1, sketch);
  assert.equal(await doc.exportFile(1, Buffer.from('other data')), false);
  await app.action('new-incognito');
  const privateDoc = editor(app, dialog);
  assert.equal(await privateDoc.edit(0, { ...sketch, name: 'private-only' }), true);
  assert.equal(await privateDoc.exportFile(0), false);
  assert.equal(await privateDoc.exportFile(0, png), false);
  await app.run('flush()');
  assert.doesNotMatch(JSON.stringify(await app.historyStore.load()), /private-only/);
});

test('only the current editor frame can hide its notes', async () => {
  const app = scenario();
  let hides = 0;
  const old = editor(app, {}, () => hides++);
  old.handlers.get('hide-notepad')({ senderFrame: {} });
  assert.equal(hides, 0);
  old.hide();
  assert.equal(hides, 1);
  await old.edit(0, question);
  const previous = app.chat();
  await app.action('new');
  assert.notEqual(app.chat(), previous);
  old.hide();
  assert.equal(hides, 1);
});

test('a chat with only personal notes survives restart and has indexed, file-specific matches', async t => {
  const dataDir = await testDirectory(t, 'note-files');
  const app = scenario({ dataDir, preserveTimers: true });
  const { edit } = editor(app);
  const id = app.chat().id;
  assert.equal(app.snapshot().sessions.length, 0);
  assert.ok(await edit(0, question));
  assert.ok(await edit(1, plan));
  assert.equal(app.snapshot().session.noteCount, 2);
  assert.equal(app.snapshot().sessions[0].hasNotes, true);
  assert.doesNotMatch(JSON.stringify(app.snapshot()), /Уточнить|бюджет|Проверить/);
  const exported = app.application.sessions.exportText(app.chat());
  assert.ok(exported.includes('План.md\n' + plan.text));
  assert.ok(exported.includes('Уточнить.txt\n' + question.text));
  await app.action('new');
  assert.notEqual(app.chat().id, id);
  assert.ok(await app.run('flush()'));
  await app.historyStore.close();

  const next = scenario({ dataDir });
  await next.run('restoreHistory({})');
  assert.deepEqual(next.run('sessions[1].noteFiles'), [question, plan]);
  for (const [query, index] of [['уточнить.txt', 0], ['отчет', 1], ['ПЛАН.MD', 1]]) {
    assert.ok((await next.historyStore.candidates(query)).has(id));
    const [hit] = await next.action('search-history', { query, profileId: '' });
    assert.equal(hit.id, id);
    assert.equal(hit.source, 'noteFile');
    assert.equal(hit.noteIndex, index);
  }
  assert.equal((await next.action('search-history', 'бюджет'))[0], id);
});

test('manual notes are not provider context and generating session notes leaves them intact', async () => {
  const app = scenario();
  const { edit } = editor(app);
  await edit(0, { name: 'localTitle523', text: 'localText543', format: 'txt' });
  app.speak('Confirm the launch date.');
  for (const request of [{ text: 'When?' }, { kind: 'notes' }]) {
    const call = await app.send(request);
    assert.doesNotMatch(JSON.stringify(call), /localTitle523|localText543/);
    app.complete({ text: 'Friday' });
  }
  assert.equal(app.chat().notes, 'Friday');
  assert.equal(app.chat().noteFiles[0].text, 'localText543');
});

test('only the current editor can change its files and incognito never writes or exports them', async () => {
  const app = scenario();
  const old = editor(app);
  assert.equal(await old.handlers.get('edit-note')({ senderFrame: {} }, 0, question), false);
  for (const invalid of [-1, 0.5, '0', 2]) assert.equal(await old.edit(invalid, question), false);
  for (const file of [null, {}, { ...question, format: '../html' }, { ...plan, text: [] }]) {
    assert.equal(await old.edit(0, file), false);
  }
  assert.equal(app.chat().noteFiles, undefined);
  await old.edit(0, question);
  await old.edit(1, plan);
  await old.edit(0, null);
  assert.deepEqual(app.chat().noteFiles, [plan]);
  await old.edit(0, null);
  assert.equal(app.snapshot().sessions.length, 0);
  await app.action('new-incognito');
  assert.equal(await old.edit(0, plan), false);
  const privateEditor = editor(app, { showSaveDialog: () => assert.fail('Unexpected export') });
  assert.equal(await privateEditor.edit(0, plan), true);
  assert.equal(await privateEditor.exportFile(0), false);
  assert.equal(app.chat().noteFiles[0].name, plan.name);
  assert.ok(await app.run('flush()'));
  assert.doesNotMatch(JSON.stringify(await app.historyStore.load()), /Проверить \[\[T1\]\]/);
  assert.equal((await app.action('search-history', 'Отчёт')).length, 0);
});

test('export names stay in the selected directory with the selected extension', () => {
  assert.equal(exportName({ ...plan, name: 'CON' }), '_CON.md');
  assert.equal(exportName({ ...plan, name: 'План.txt' }), 'План.md');
  const name = exportName({ ...plan, name: '../..\\task:\u202etxt' });
  assert.doesNotMatch(name, /[/\\:\u202e]/);
  assert.match(name, /\.md$/);
});
