const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { EventEmitter, once } = require('node:events');
const { syncServer } = require('../scripts/sync-server.cjs');
const { credentials, unseal, remoteStore } = require('../src/main/sync/vault.cjs');
const { createSync } = require('../src/main/sync/service.cjs');
const scenario = require('./helpers/app-scenario.cjs');
const testDirectory = require('./helpers/test-directory.cjs');

const secret = () => randomBytes(32).toString('base64url');

async function endpoint(t) {
  const file = path.join(await testDirectory(t, 'sync-server'), 'history.enc');
  const token = secret();
  const server = syncServer(file, token);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = 'http://127.0.0.1:' + server.address().port + '/sync';
  return { file, auth: { url, token, key: secret() } };
}

async function device(t, fileSystem) {
  const dataDir = await testDirectory(t, 'sync-device');
  const reviews = [], decisions = [];
  class Review extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      ipc: new EventEmitter(), setWindowOpenHandler() {},
      send: (_, data) => { reviews.push(data); this.webContents.ipc.emit('review-ready'); },
    });
    async loadFile() {}
    setContentProtection() {}
    show() { this.webContents.ipc.emit('review-decision', {}, decisions.shift() ?? true); }
    isDestroyed() { return false; }
    destroy() { this.emit('closed'); }
  }
  const app = scenario({ dataDir, fileSystem, BrowserWindow: Review });
  const { sync, sessions } = app.application;
  await sync.loadSync();
  t.after(() => sync.stopSync());
  const run = (operation, fields) => app.action('history-sync', { operation, ...fields });
  const find = id => sessions.state.sessions.find(row => row.id === id);
  return { ...app, dataDir, decisions, reviews, sync, sessions, find, configure: run, Review };
}

test('encrypted storage checks authentication, revision conditions, key and integrity', async t => {
  const { auth, file } = await endpoint(t);
  const remote = remoteStore(credentials(auth), new AbortController().signal);
  for (const fields of [{ url: 'http://example.org/sync' }, { url: 'https://host/?token=0' },
    { token: auth.key }, { key: 'short' }, { token: '' }]) assert.throws(() => credentials({ ...auth, ...fields }));
  assert.equal((await fetch(auth.url)).status, 401);
  assert.deepEqual((await remote.read()).records, []);
  const data = [['chat', { text: 'only on trusted devices' }]];
  const tag = await remote.write(data);
  assert.equal((await remote.read(tag)).unchanged, true);
  assert.deepEqual((await remote.read()).records, data);
  const stale = await Promise.all([remote.write(data, tag), remote.write(data, tag)]);
  assert.equal(stale.filter(Boolean).length, 1);
  assert.equal(await remote.write([]), false);
  const bytes = await fs.readFile(file);
  assert.equal(bytes.includes('trusted devices'), false);
  assert.throws(() => unseal(bytes, secret()), /decrypt/);
  bytes[bytes.length - 1] ^= 1;
  assert.throws(() => unseal(bytes, auth.key), /decrypt/);
});

test('two profiles share approved text only, preserve active edits and reconcile conflicts and deletions', async t => {
  const { auth, file } = await endpoint(t);
  const alice = await device(t), bob = await device(t);
  assert.equal(alice.snapshot().historySync.enabled, false);
  assert.equal((await alice.ipc.get('action')({ sender: {} }, 'history-sync', { operation: 'generate' })).ok, false);
  auth.key = await alice.configure('generate');
  const chat = alice.chat();
  chat.messages.push({ role: 'user', text: 'written words', images: [{ path: 'private' }] });
  chat.title = 'First meeting';
  chat.notes = 'meeting notes';
  alice.speak('spoken words');
  chat.codexProject = { folders: [{ path: '/private', identity: 'private' }] };
  chat.draft = 'private draft';
  chat.attachments = [{ kind: 'document', text: 'private' }];
  alice.sessions.state.sessions.push({ ...chat, id: 'hidden', incognito: true });
  alice.decisions.push(false);
  assert.equal(await alice.configure('enable', auth), false);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  assert.equal(await alice.configure('enable', auth), true);
  const stored = await fs.readFile(file);
  const decoded = unseal(stored, auth.key);
  assert.equal(decoded.length, 1);
  assert.doesNotMatch(JSON.stringify(decoded), /private|hidden/);
  assert.ok(alice.snapshot().historySync.sessionOnly);
  assert.ok(!JSON.stringify([alice.reviews, alice.snapshot().historySync]).includes(auth.key));
  await assert.rejects(bob.configure('enable', { ...auth, key: secret() }), /decrypt/);
  assert.deepEqual(await fs.readFile(file), stored);
  assert.equal(await bob.configure('enable', auth), true);
  const copy = bob.find(chat.id);
  assert.equal(copy.notes, chat.notes);
  assert.equal(copy.transcript[0].text, 'spoken words');
  assert.equal(copy.messages[0].text, 'written words');
  assert.equal(copy.codexProject, undefined);
  assert.deepEqual(copy.attachments, []);
  copy.notes = 'remote update';
  await bob.configure('now');
  await alice.configure('now');
  assert.equal(alice.chat(), chat);
  assert.equal(chat.notes, 'meeting notes');
  assert.equal(alice.snapshot().historySync.deferred, true);
  alice.sessions.newSession();
  await alice.configure('now');
  assert.equal(alice.find(chat.id).notes, 'remote update');
  assert.ok(alice.sessions.state.sessions.some(item => item.syncLocalOnly && item.draft === 'private draft'));
  alice.find(chat.id).notes = 'alice edit';
  copy.notes = 'bob edit';
  await Promise.all([alice.configure('now'), bob.configure('now')]);
  await alice.configure('now');
  await bob.configure('now');
  for (const profile of [alice, bob]) {
    const notes = profile.sessions.state.sessions.filter(row => row.title === chat.title && !row.syncLocalOnly && !row.incognito).map(row => row.notes);
    assert.deepEqual([...notes].sort(), ['alice edit', 'bob edit']);
  }
  bob.sessions.state.sessions = bob.sessions.state.sessions.filter(row => row.id !== chat.id);
  await bob.configure('now');
  await alice.configure('now');
  assert.equal(alice.find(chat.id), undefined);
  assert.equal(new Map(unseal(await fs.readFile(file), auth.key)).get(chat.id), null);
  await bob.configure('disable');
  assert.equal(await bob.configure('now'), false);
  assert.equal(bob.snapshot().historySync.enabled, false);
});

test('saved credentials restore through secure storage and deferred updates survive restart', async t => {
  const { auth } = await endpoint(t);
  const app = await device(t), peer = await device(t);
  const safeStorage = {
    isAsyncEncryptionAvailable: () => true,
    encryptStringAsync: async text => Buffer.from(text),
    decryptStringAsync: async bytes => ({ result: bytes.toString() }),
  };
  function service() {
    const sync = createSync({ dataDir: app.dataDir }, app.application, { safeStorage, BrowserWindow: app.Review });
    t.after(() => sync.stopSync());
    return sync;
  }
  const first = service();
  app.chat().notes = 'drafted here';
  assert.ok(await app.application.persistence.flush());
  await first.actions['history-sync']({ operation: 'enable', ...auth });
  const config = path.join(app.dataDir, 'sync.json');
  assert.ok(!(await fs.readFile(config, 'utf8')).includes(auth.key));
  const recovered = await device(t);
  await fs.copyFile(config, path.join(recovered.dataDir, 'sync.json'));
  const restore = createSync({ dataDir: recovered.dataDir }, recovered.application, { safeStorage, BrowserWindow: recovered.Review });
  t.after(() => restore.stopSync());
  await restore.loadSync();
  await restore.actions['history-sync']({ operation: 'now' });
  assert.equal(recovered.find(app.chat().id).notes, 'drafted here');
  await restore.stopSync();
  await peer.configure('enable', auth);
  const { id } = app.chat();
  peer.find(id).notes = 'updated elsewhere';
  await peer.configure('now');
  await first.actions['history-sync']({ operation: 'now' });
  assert.ok(first.syncStatus().deferred);
  await first.stopSync();
  app.sessions.newSession();
  const second = service();
  await second.loadSync();
  assert.ok(second.syncStatus().enabled);
  await second.actions['history-sync']({ operation: 'now' });
  assert.equal(app.find(id).notes, 'updated elsewhere');
  await second.actions['history-sync']({ operation: 'disable' });
  await assert.rejects(fs.stat(config), { code: 'ENOENT' });
});

test('sync waits for recording, drops stale reads, and restores the local chat on a failed disk write', async t => {
  const { auth } = await endpoint(t);
  const peer = await device(t), app = await device(t);
  const { id } = peer.chat();
  peer.chat().notes = 'before';
  await peer.configure('enable', auth);
  await app.configure('enable', auth);
  peer.chat().notes = 'after';
  await peer.configure('now');
  app.application.recording.state.sessionRunning = true;
  await assert.rejects(app.configure('now'), /idle/);
  app.application.recording.state.sessionRunning = false;
  const read = Promise.withResolvers(), resume = Promise.withResolvers();
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (...args) => {
    const response = await fetch(...args);
    read.resolve();
    await resume.promise;
    return response;
  });
  const pending = app.configure('now');
  await read.promise;
  app.find(id).notes = 'not saved';
  resume.resolve();
  await assert.rejects(pending, /idle/);
  assert.equal(app.find(id).notes, 'not saved');
  app.find(id).notes = 'before';
  const disk = t.mock.method(app.application.persistence, 'flush', async () => false);
  await assert.rejects(app.configure('now'), /save/);
  assert.equal(app.find(id).notes, 'before');
  disk.mock.restore();
  await app.configure('now');
  assert.equal(app.find(id).notes, 'after');
});

test('reconnecting after a remote deletion keeps disconnected edits only on this device', async t => {
  const { auth, file } = await endpoint(t);
  const a = await device(t), b = await device(t);
  const chat = a.chat();
  chat.notes = 'initial';
  await a.configure('enable', auth);
  await b.configure('enable', auth);
  await b.configure('disable');
  b.find(chat.id).notes = 'offline edit';
  a.sessions.newSession();
  a.sessions.state.sessions = a.sessions.state.sessions.filter(row => row !== chat);
  await a.configure('now');
  await b.configure('enable', auth);
  assert.ok(b.sessions.state.sessions.some(item => item.syncLocalOnly && item.notes === 'offline edit'));
  assert.equal(b.find(chat.id), undefined);
  assert.deepEqual(unseal(await fs.readFile(file), auth.key), [[chat.id, null]]);
});

test('opt-in sync transfers images, settings, material text and workspaces, preserving text-only device choices', async t => {
  const { auth, file } = await endpoint(t);
  const a = await device(t), b = await device(t), c = await device(t);
  for (const app of [a, b]) app.run('fakeWin').setOpacity = value => assert.ok(value > 0 && value <= 1);
  const opts = { ...auth, scopes: { attachments: true, settings: true, workspaces: true, materials: true } };
  const chat = a.chat();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZVgAAAABJRU5ErkJggg==', 'base64');
  const id = 'a273f9fa-37e8-4690-831a-dd00fded57ba';
  const picture = path.join(a.dataDir, 'images', id + '.png');
  await fs.mkdir(path.dirname(picture), { recursive: true });
  await fs.writeFile(picture, png);
  chat.messages.push({ role: 'user', text: 'Image', sentDocuments: [{ name: 'file.txt', text: 'Submitted text', path: '/private' }], images: [{ name: 'Image', path: picture }] });
  chat.noteFiles = [{ name: 'Sketch', format: 'canvas', shapes: [{ tool: 'image', image: id, points: [0, 0, 10, 10] }] }];
  const prefs = a.application.settings.state.preferences;
  prefs.answerFontSize = 21;
  prefs.workspaces = [{ name: 'Demo', visible: 'panel', layout: { bounds: { x: 10, y: 10, width: 500, height: 300, minimum: 180 } } }];
  a.application.materials.state.contextItems = [{ id, kind: 'text', profileId: 'global', name: 'Guide', text: 'Example', enabled: false }];
  await a.application.materials.knowledgeBase.add('Notes', 'Example document', 'global');
  await a.configure('enable', opts);
  assert.doesNotMatch(JSON.stringify(unseal(await fs.readFile(file), auth.key)), /\/images\//);
  await c.configure('enable', auth);
  assert.equal(c.find(chat.id).messages[0].images, undefined);
  assert.equal(c.find(chat.id).messages[0].sentDocuments, undefined);
  c.find(chat.id).notes = 'edited via text-only device';
  await c.configure('now');
  await b.configure('enable', opts);
  const copy = b.find(chat.id);
  assert.equal(copy.notes, c.find(chat.id).notes);
  assert.deepEqual(copy.messages[0].sentDocuments, [{ name: 'file.txt', text: 'Submitted text' }]);
  assert.deepEqual(await fs.readFile(copy.messages[0].images[0].path), png);
  assert.notEqual(copy.noteFiles[0].shapes[0].image, id);
  assert.equal(b.application.settings.state.preferences.workspaces[0].name, 'Demo');
  assert.deepEqual(b.sync.syncStatus().pending.sort(), ['materials', 'settings']);
  for (const key of ['settings', 'materials']) await b.configure('resolve', { key, side: 'remote' });
  assert.equal(b.application.settings.state.preferences.answerFontSize, 21);
  assert.equal(b.application.materials.state.contextItems[0].text, 'Example');
  assert.equal(b.application.materials.knowledgeBase.list()[0].name, 'Notes');
  await b.configure('now');
  assert.deepEqual(b.sync.syncStatus().pending, []);
  assert.equal(b.sync.syncStatus().conflicts, 0);
  b.application.settings.state.preferences.answerFontSize = 19;
  await b.configure('now');
  await a.configure('now');
  assert.equal(a.application.settings.state.preferences.answerFontSize, 19);
  c.find(chat.id).notes = 'edited again';
  await c.configure('now');
  await b.configure('now');
  assert.equal(b.find(chat.id).notes, 'edited again');
  assert.equal(b.find(chat.id).messages[0].images[0].path, copy.messages[0].images[0].path);
  assert.deepEqual(await fs.readFile(copy.messages[0].images[0].path), png);
  assert.equal(b.sessions.state.sessions.filter(row => row.syncLocalOnly).length, 0);
});

test('renaming a canvas on a text-only device preserves its screenshot on the server and original device', async t => {
  const { auth, file } = await endpoint(t);
  const a = await device(t, fs), b = await device(t);
  const chat = a.chat();
  const id = 'a273f9fa-37e8-4690-831a-dd00fded57ba';
  const picture = path.join(a.dataDir, 'images', id + '.png');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await fs.mkdir(path.dirname(picture), { recursive: true });
  await fs.writeFile(picture, png);
  chat.noteFiles = [{ name: 'Sketch', format: 'canvas', shapes: [{ tool: 'image', image: id, points: [0, 0, 10, 10] }] }];
  await a.action('new');
  assert.notEqual(a.chat().id, chat.id);
  const storedImages = async () => Object.values(unseal(await fs.readFile(file), auth.key).images);
  await a.configure('enable', { ...auth, scopes: { attachments: true } });
  assert.deepEqual(await storedImages(), [png.toString('base64')]);
  await b.configure('enable', auth);
  const sketch = b.find(chat.id).noteFiles[0];
  assert.deepEqual(sketch.shapes, []);
  sketch.name = 'Renamed';
  assert.ok(await b.configure('now'));
  assert.ok(await a.configure('now'));

  const restored = a.find(chat.id).noteFiles[0];
  assert.equal(restored.name, 'Renamed');
  assert.deepEqual(await storedImages(), [png.toString('base64')]);
  assert.equal(restored.shapes[0].image, id);
  assert.deepEqual(await fs.readFile(picture), png);
  assert.ok(!a.sessions.state.sessions.some(item => item.syncLocalOnly));

  // Two drawings can have the same title. A different drawing must never
  // inherit the screenshot when an earlier tab is closed.
  const notes = b.find(chat.id).noteFiles;
  notes.unshift({ name: 'Renamed', format: 'canvas', canvasId: '70b10500-fb69-4fd8-86fd-1ad1d8ce3008', shapes: [] });
  await b.configure('now');
  await a.configure('now');
  const [empty, moved] = a.find(chat.id).noteFiles;
  assert.deepEqual(empty.shapes, []);
  assert.equal(moved.shapes[0].image, id);
  notes.shift();
  await b.configure('now');
  await a.configure('now');
  assert.equal(a.find(chat.id).noteFiles[0].shapes[0].image, id);

  // A replacement from an older client can still omit the background layer.
  notes.splice(0, 1, { name: 'Other', format: 'txt', text: 'Replacement' });
  await b.configure('now');
  await a.configure('now');
  assert.equal(a.find(chat.id).noteFiles[0].name, 'Other');
  const backup = a.sessions.state.sessions.find(item => item.syncLocalOnly);
  assert.equal(backup?.noteFiles[0].shapes[0].image, id);
  assert.deepEqual(await fs.readFile(picture), png);
});
