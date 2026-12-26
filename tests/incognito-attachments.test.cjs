const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const scenario = require('./helpers/app-scenario.cjs');
const { routeRequest } = require('../src/providers/chat-routing.cjs');
const { codexImageInput } = require('../src/providers/image-attachment.cjs');

test('incognito screenshots stay in memory across preview, retry and follow-up requests', async () => {
  const writes = [], removals = [];
  const app = scenario({ fileSystem: {
    writeFile: async file => writes.push(file),
    rm: async file => removals.push(file),
  } });
  await app.action('screen');
  const ordinary = app.chat().attachments[0].path;
  assert.equal(path.extname(ordinary), '.png');
  await app.action('new-incognito');
  await app.action('screen');
  const image = app.chat().attachments[0];
  assert.equal(image.path, undefined);
  assert.equal(await app.action('image-preview', image.id), image.preview);
  assert.deepEqual(structuredClone(image), app.snapshot().session.attachments[0]);

  const request = await app.send('Explain the screenshot');
  assert.deepEqual(request.images[0], Buffer.from('PNG'));
  app.complete({ text:'A chart' });
  assert.equal(await app.action('image-preview', image.id), image.preview);
  await app.action('retry');
  assert.equal(app.calls.at(-1).images[0], request.images[0]);
  app.complete({ text:'A bar chart' });
  const direct = routeRequest(app.chat(), 'ollama', { prompt:'More', images:[] });
  assert.equal(direct.history[0].images[0], request.images[0]);
  const followup = await app.send('More');
  assert.equal(followup.images[0], request.images[0]);
  app.complete({ text:'Details' });
  await app.action('new');
  assert.equal(await app.action('image-preview', image.id), null);
  assert.deepEqual(writes, [ordinary]);
  assert.deepEqual(removals, []);
});

test('incognito file imports keep PNGs and pasted text out of the data directory', async () => {
  const writes = [];
  const app = scenario({
    fileSystem: {
      stat: async () => ({ size: 12, isFile: () => true }),
      readFile: async () => Buffer.from('PNG'),
      writeFile: async file => writes.push(file),
    },
    execFile: (_cmd, _args, _options, callback) => callback(null, { stdout: '{"text":"OCR"}' }),
  });
  await app.action('new-incognito');
  const files = [{ path: '/first.png' }, { name:'secret.txt', bytes:Buffer.from('Clipboard text') }];
  const panel = { sender: app.run('win.webContents') };
  assert.equal(await app.ipc.get('attach-files')(panel, app.chat().id, files), true);
  assert.equal(app.chat().attachments[0].path, undefined);
  const request = await app.send('Read these');
  assert.match(request.text, /Clipboard text/);
  assert.match(request.text, /OCR/);
  assert.deepEqual(request.images[0], Buffer.from('PNG'));
  assert.deepEqual(writes, []);
});

test('late incognito captures and file selections cannot attach to a regular chat', async () => {
  const writes = [];
  const app = scenario({ fileSystem: { writeFile: async file => writes.push(file) } });
  await app.action('new-incognito');
  const capture = app.action('screen');
  app.run('newSession()');
  await capture;
  assert.equal(app.chat().attachments.length, 0);
  await app.action('new-incognito');
  const picker = Promise.withResolvers();
  app.electron.dialog.showOpenDialog = () => picker.promise;
  const selection = app.action('image');
  app.run('newSession()');
  picker.resolve({ filePaths: ['/private.png'] });
  await selection;
  assert.equal(app.chat().attachments.length, 0);
  assert.deepEqual(writes, []);
});

test('Codex distinguishes in-memory PNGs from JPEG screen-context frames', () => {
  for (const [mime, signature] of [['image/png', '89504e47'], ['image/jpeg', 'ffd8ffe0']]) {
    const bytes = Buffer.from(signature, 'hex');
    assert.deepEqual(codexImageInput(bytes), { type: 'image', url: `data:${mime};base64,${bytes.toString('base64')}` });
  }
});
