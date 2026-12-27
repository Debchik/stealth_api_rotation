const test = require('node:test');
const assert = require('node:assert/strict');
const TabWindow = require('./helpers/tab-window.cjs');
const { bindNotepad } = require('../src/main/windows/notepad.cjs');

function editor() {
  const win = new TabWindow();
  win.show();
  const session = {
    id: 'one', noteIndex: 1, noteFiles: [
      { name: 'Plan.md', format: 'md', text: '# Plan' },
      { name: 'Sketch', format: 'canvas', shapes: [{ tool: 'image', image: 'pasted', points: [5, 6, 25, 16] }] },
      { name: 'CON', format: 'txt', text: 'Notes' },
    ],
  };
  const writes = [], dialogs = [], saves = [];
  const images = { async close() {} };
  const parts = {
    sessions: { active: () => session }, settings: { state: { preferences: { uiLocale: 'ru' } } },
    lifecycle: { state: {} }, attachments: { state: {}, openNoteImages: () => images },
    persistence: { save: () => saves.push(session.noteIndex) },
    presentation: { ui: text => text },
    transfer: { writeExport: (...args) => writes.push(args) },
  };
  const dialog = {
    async showSaveDialog(parent, options) {
      dialogs.push({ parent, ...options });
      return { filePath: '/chosen' };
    },
  };
  bindNotepad(win, parts, 0, dialog, () => win.hide());
  return { win, session, parts, images, dialog, writes, dialogs, saves };
}

test('editor load sends the requested index once, ignores foreign selections and never saves incognito navigation', () => {
  const { win, session, parts, saves } = editor();
  const web = win.webContents;
  web.emit('did-finish-load');
  assert.deepEqual(win.sent, [['tab-content', {
    locale: 'ru', files: session.noteFiles, index: 0, incognito: false, mac: process.platform === 'darwin',
  }]]);
  web.emit('did-finish-load');
  assert.equal(win.sent.at(-1)[1].index, 1);
  web.ipc.emit('select-note', { senderFrame: {} }, 0);
  for (const index of ['0', -1, 1, 3]) web.ipc.emit('select-note', win.event, index);
  assert.equal(session.noteIndex, 1);
  web.ipc.emit('select-note', win.event, 0);
  assert.equal(session.noteIndex, 0);
  session.incognito = true;
  web.ipc.emit('select-note', win.event, 2);
  assert.equal(session.noteIndex, 2);
  assert.deepEqual(saves, [0]);
  parts.sessions.active = () => ({ ...session });
  web.emit('did-finish-load');
  web.ipc.emit('select-note', win.event, 0);
  assert.equal(session.noteIndex, 2);
  assert.equal(win.sent.length, 2);
});

test('only the current editor consumes Cmd/Ctrl+N and repeats cannot create extra notes', () => {
  const { win, parts } = editor();
  let prevented = 0;
  const press = overrides => win.webContents.emit('before-input-event', { preventDefault: () => prevented++ },
    { type: 'keyDown', code: 'KeyN', meta: true, ...overrides });
  for (const input of [{ type: 'keyUp' }, { code: 'KeyM' }, { alt: true }, { shift: true }, { meta: false }]) press(input);
  press({});
  press({ meta: false, control: true });
  press({ isAutoRepeat: true });
  parts.lifecycle.state.quitting = true;
  press({});
  assert.equal(prevented, 3);
  assert.deepEqual(win.sent, [['tab-content', { create: true }], ['tab-content', { create: true }]]);
});

test('an empty editor starts without documents and ignores selections until a note exists', () => {
  const { win, session, saves } = editor();
  delete session.noteFiles;
  delete session.noteIndex;
  win.webContents.emit('did-finish-load');
  assert.deepEqual(win.sent[0][1].files, []);
  win.webContents.ipc.emit('select-note', win.event, 0);
  assert.equal(session.noteIndex, undefined);
  assert.deepEqual(saves, []);
});

test('a replaced session or closed editor cannot receive pending image bytes or IDs', async () => {
  for (const reason of ['switch', 'destroy', 'quit']) {
    const { win, session, parts, images } = editor();
    const read = Promise.withResolvers(), put = Promise.withResolvers();
    const calls = [];
    images.read = id => { calls.push(id); return read.promise; };
    images.put = bytes => { calls.push(bytes); return put.promise; };
    images.close = async () => { calls.push('close'); };
    const bytes = Buffer.from('private');
    const reading = win.invoke('read-note-image', 'pasted');
    const putting = win.invoke('put-note-image', bytes);
    if (reason === 'switch') parts.sessions.active = () => ({ ...session });
    if (reason === 'destroy') win.destroy();
    if (reason === 'quit') parts.lifecycle.state.quitting = true;
    read.resolve(bytes);
    put.resolve('new-id');
    assert.equal(await reading, undefined);
    assert.equal(await putting, undefined);
    assert.equal(await win.invoke('read-note-image', 'new-id'), undefined);
    assert.equal(await win.invoke('put-note-image', bytes), undefined);
    assert.deepEqual(calls, reason === 'destroy' ? ['pasted', bytes, 'close'] : ['pasted', bytes]);
  }
});

test('hidden, capturing, private and foreign editors cannot open a save dialog', async () => {
  const { win, session, parts, dialogs, writes } = editor();
  assert.equal(await win.handlers.get('export-note')({ senderFrame: {} }, 0), false);
  for (const index of ['0', -1, 3]) assert.equal(await win.invoke('export-note', index), false);
  win.hide();
  assert.equal(await win.invoke('export-note', 0), false);
  win.show();
  parts.attachments.state.capturing = true;
  assert.equal(await win.invoke('export-note', 0), false);
  parts.attachments.state.capturing = false;
  session.incognito = true;
  assert.equal(await win.invoke('export-note', 0), false);
  assert.deepEqual(dialogs, []);
  assert.deepEqual(writes, []);
});

test('a single save dialog owns the export and switching chats cancels its pending write', async () => {
  const { win, parts, dialog, writes } = editor();
  const pending = Promise.withResolvers();
  let opened = 0;
  dialog.showSaveDialog = () => { opened++; return pending.promise; };
  const first = win.invoke('export-note', 0);
  const duplicate = win.invoke('export-note', 0);
  parts.sessions.active = () => ({ id: 'next' });
  pending.resolve({ filePath: '/chosen' });
  assert.equal(await duplicate, false);
  assert.equal(opened, 1);
  assert.equal(await first, undefined);
  assert.deepEqual(writes, []);
});

test('an editor closed while preparing SVG images cannot finish exporting', async () => {
  const { win, images, writes } = editor();
  images.forExport = async () => {
    win.destroy();
    return new Map([['pasted', Buffer.from('private')]]);
  };
  assert.equal(await win.invoke('export-note', 1), undefined);
  assert.equal(win.isDestroyed(), true);
  assert.deepEqual(writes, []);
});

test('cancellation and write failure release the export lock, and only the selected destination is used', async () => {
  const { win, parts, dialog, dialogs, writes } = editor();
  const show = dialog.showSaveDialog;
  dialog.showSaveDialog = async () => ({ canceled: true, filePath: '/ignored' });
  assert.equal(await win.invoke('export-note', 0), undefined);
  assert.deepEqual(writes, []);
  dialog.showSaveDialog = show;
  const write = parts.transfer.writeExport;
  parts.transfer.writeExport = async () => { throw new Error('disk full'); };
  assert.equal(await win.invoke('export-note', 0), false);
  parts.transfer.writeExport = write;
  for (const index of [0, 2]) assert.equal(await win.invoke('export-note', index), true);
  assert.deepEqual(writes, [['/chosen', '# Plan'], ['/chosen', 'Notes']]);
  assert.equal(dialogs[1].parent, win);
  assert.equal(dialogs[1].title, 'Export note');
  assert.equal(dialogs[1].defaultPath, 'Plan.md');
  assert.deepEqual(dialogs[1].filters, [{ name: 'Markdown', extensions: ['md'] }]);
  assert.equal(dialogs[2].defaultPath, '_CON.txt');
  assert.deepEqual(dialogs[2].filters, [{ name: 'Text files', extensions: ['txt'] }]);
});

test('canvas exports embed the selected image in SVG or write the supplied PNG verbatim', async () => {
  const { win, images, dialogs, writes } = editor();
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  let reads = 0;
  images.forExport = async () => { reads++; return new Map([['pasted', png]]); };
  assert.equal(await win.invoke('export-note', 1), true);
  assert.equal(await win.invoke('export-note', 1, png), true);
  assert.equal(reads, 1);
  assert.deepEqual(dialogs.map(d => d.defaultPath), ['Sketch.svg', 'Sketch.png']);
  assert.deepEqual(dialogs[0].filters, [{ name: 'SVG', extensions: ['svg'] }]);
  assert.match(writes[0][1], /<image x="5" y="6" width="20" height="10"/);
  assert.ok(writes[0][1].includes('data:image/png;base64,' + png.toString('base64')));
  assert.deepEqual(writes[1], ['/chosen', png]);
});

test('RTF import rejects paths, foreign frames and non-RTF bytes before converting a document',
  { skip: process.platform !== 'darwin' }, async () => {
    const { win } = editor();
    const rtf = Buffer.from('{\\rtf1\\ansi Meeting notes}');
    assert.equal(await win.invoke('read-note-rtf', '/file.rtf'), undefined);
    assert.equal(await win.invoke('read-note-rtf', Buffer.from('text')), undefined);
    assert.equal(await win.handlers.get('read-note-rtf')({ senderFrame: {} }, rtf), undefined);
    assert.match(await win.invoke('read-note-rtf', rtf), /<w:t[^>]*>Meeting notes<\/w:t>/);
    const pending = win.invoke('read-note-rtf', rtf);
    win.destroy();
    assert.equal(await pending, undefined);
  });
