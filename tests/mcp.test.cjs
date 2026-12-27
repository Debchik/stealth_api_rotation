const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { createMcpStore, connection } = require('../src/main/mcp/config.cjs');
const scenario = require('./helpers/app-scenario.cjs');
const testDirectory = require('./helpers/test-directory.cjs');
const reply = require('./fixtures/mcp-server.cjs');

async function fixture(t) {
  const dataDir = await testDirectory(t, 'mcp');
  const reviews = [];
  const decisions = [];
  class Review extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      ipc: new EventEmitter(), setWindowOpenHandler() {},
      send: (name, data) => {
        assert.equal(name, 'review');
        reviews.push(data);
        this.webContents.ipc.emit('review-ready');
      },
    });
    async loadFile() {}
    setContentProtection() {}
    show() {
      const choose = decisions.shift() ?? true;
      if (typeof choose === 'function') choose(this);
      else this.webContents.ipc.emit('review-decision', {}, choose);
    }
    isDestroyed() { return false; }
    destroy() { this.emit('closed'); }
  }
  const app = scenario({ dataDir, BrowserWindow: Review });
  await app.application.mcp.load();
  const log = path.join(dataDir, 'calls');
  const program = { name: 'Fixtures', transport: 'stdio', command: process.execPath,
    args: [require.resolve('./fixtures/mcp-server.cjs'), log] };
  const configure = (operation, options) => app.action('mcp-settings', { operation, ...options });
  const enable = enabled => configure('enable', { enabled });
  const ask = (key, args) => app.action('mcp-ask', { sessionId: app.chat().id, text: 'Find my record', selection: { key, args } });
  async function connect(endpoint = program) {
    await enable(true);
    const { saved: id } = await configure('save', endpoint);
    const { servers: [server] } = await configure('refresh', { id });
    const keys = Object.fromEntries(server.items.map(item => [item.kind === 'resource' ? 'resource' : item.name, item.key]));
    const allow = (key, enabled = true) => configure('allow', { id, key, enabled });
    return { server, keys, id, allow };
  }
  return { ...app, reviews, decisions, program, configure, dataDir, ask, connect, enable, log };
}

test('MCP defaults off, rejects foreign IPC and cannot launch a program before consent', async t => {
  const app = await fixture(t);
  assert.equal(app.snapshot().mcp.enabled, false);
  assert.deepEqual(app.snapshot().mcp.tools, []);
  const ipc = app.ipc.get('action');
  for (const action of ['mcp-settings', 'mcp-describe', 'mcp-ask']) {
    assert.equal((await ipc({ sender: {} }, action, { operation: 'enable', enabled: true })).ok, false);
  }
  await assert.rejects(app.configure('save', app.program));
  await assert.rejects(app.ask('auto'));
  await app.enable(true);
  app.decisions.push(false);
  assert.equal(await app.configure('save', app.program), false);
  assert.equal((await app.configure('list')).servers.length, 0);
  assert.equal(app.reviews.length, 1);
  await assert.rejects(fs.stat(app.log), { code: 'ENOENT' });
});

test('stdio discovers paged tools, prompts and resources. Each call needs an explicit grant and review', async t => {
  const app = await fixture(t);
  const { keys, allow, server, id } = await app.connect();
  assert.equal(server.items.length, 4);
  assert.ok(server.items.every(item => !item.allowed));
  assert.deepEqual(app.snapshot().mcp.tools, []);
  await assert.rejects(app.ask(keys.lookup, { query: 'x' }));
  await allow(keys.lookup);
  assert.equal((await app.action('mcp-describe', keys.lookup)).inputSchema.required[0], 'query');
  assert.equal(await app.action('mcp-describe', keys.unlisted), undefined);
  await assert.rejects(app.ask(keys.lookup, {}), /JSON/);
  await assert.rejects(app.ask(keys.lookup, { query: 42 }), /JSON/);
  await assert.rejects(app.action('mcp-ask', {
    sessionId: app.chat().id, text: 'Old draft', selection: { key: 'auto', revision: app.snapshot().mcp.revision - 1 },
  }));
  app.decisions.push(false);
  assert.equal(await app.ask(keys.lookup, { query: 'unapproved' }), false);
  assert.doesNotMatch(await fs.readFile(app.log, 'utf8'), /tools\/call/);
  assert.equal(app.calls.length, 0);
  await app.ask(keys.lookup, { query: 'only-for-server' });
  assert.match(app.reviews.at(-1).changes[1].text, /only-for-server/);
  assert.match(app.calls.at(-1).text, /record-314/);
  assert.doesNotMatch(app.calls.at(-1).text, /only-for-server/);
  assert.doesNotMatch(JSON.stringify(app.chat().messages), /record-314|only-for-server/);
  app.complete({ text: 'ok' });
  await app.action('retry');
  assert.doesNotMatch(app.calls.at(-1).text, /record-314/);
  app.complete({ text: 'ok' });
  assert.equal((await fs.readFile(app.log, 'utf8')).split('tools/call').length, 2);
  await allow(keys.resource);
  await app.ask(keys.resource, {});
  assert.match(app.calls.at(-1).text, /resource-123/);
  app.complete({ text: 'ok' });
  await allow(keys.review);
  await app.ask(keys.review, { topic: 'launch' });
  assert.match(app.calls.at(-1).text, /prompt-launch/);
  app.complete({ text: 'ok' });
  await allow(keys.lookup, false);
  await assert.rejects(app.ask(keys.lookup, { query: 'x' }));
  await app.configure('toggle', { id, enabled: false });
  assert.deepEqual(app.snapshot().mcp.tools, []);
  await app.configure('remove', { id });
  assert.equal((await app.configure('list')).servers.length, 0);
});

test('automatic selection only sees the question and granted operations, reviews each call and stops on {}', async t => {
  const app = await fixture(t);
  const { keys, allow } = await app.connect();
  await allow(keys.lookup);
  await allow(keys.resource);
  app.speak('private transcript');
  const planned = [];
  app.codex.generateText = async request => {
    const data = JSON.parse(request.text);
    planned.push(data);
    assert.doesNotMatch(request.text, /private transcript|unlisted/);
    assert.equal(data.question, 'Find my record');
    assert.equal(data.operations.length, 2);
    if (data.results.length === 2) return '{}';
    return JSON.stringify(data.results.length ? { index: 1, arguments: {} } : { index: 0, arguments: { query: 'x' } });
  };
  await app.ask('auto');
  assert.equal(planned.length, 3);
  assert.equal(app.reviews.length, 3);
  assert.match(app.calls.at(-1).text, /record-314.*resource-123/);
  app.complete({ text: 'ok' });
  await app.action('new-incognito');
  assert.deepEqual(app.snapshot().mcp.tools, []);
  assert.equal(await app.ask('auto'), false);
  assert.equal(planned.length, 3);
});

test('Stop and disabling MCP while awaiting consent both prevent dispatch', async t => {
  const app = await fixture(t);
  const { keys, allow } = await app.connect();
  await allow(keys.lookup);
  for (const cancel of [() => app.action('stop'), () => app.enable(false)]) {
    const ready = Promise.withResolvers();
    app.decisions.push(ready.resolve);
    const sending = app.ask(keys.lookup, { query: 'pending' });
    const window = await ready.promise;
    assert.equal(app.snapshot().mcp.running, true);
    await cancel();
    window.webContents.ipc.emit('review-decision', {}, true);
    assert.equal(await sending, false);
    assert.equal(app.snapshot().mcp.running, false);
  }
  assert.equal(app.calls.length, 0);
  assert.doesNotMatch(await fs.readFile(app.log, 'utf8'), /tools\/call/);
  assert.equal((await createMcpStore({ dataDir: app.dataDir }).load()).enabled, false);
});

test('Streamable HTTP uses the configured token, rejects redirects and revokes changed definitions', async t => {
  const app = await fixture(t);
  const requests = [];
  let description, redirect = false;
  const peer = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const message = body ? JSON.parse(body) : {};
    requests.push({ path: req.url, auth: req.headers.authorization, method: message.method || req.method });
    if (redirect) return res.writeHead(307, { location: '/elsewhere' }).end();
    if (req.method !== 'POST') return res.writeHead(405).end();
    const response = reply(message, description);
    if (!response) return res.writeHead(202).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response));
  });
  await new Promise(resolve => peer.listen(0, '127.0.0.1', resolve));
  t.after(() => { peer.close(); peer.closeAllConnections(); });
  const url = 'http://127.0.0.1:' + peer.address().port + '/mcp';
  const secret = 'fixture-token';
  const { keys, allow, id, server } = await app.connect({ name: 'Local', transport: 'http', url, secret });
  assert.equal(server.sessionOnly, true);
  assert.equal(server.needsSecret, false);
  await allow(keys.lookup);
  await app.ask(keys.lookup, { query: 'x' });
  assert.match(app.calls[0].text, /record-314/);
  app.complete({ text: 'ok' });
  assert.ok(requests.every(req => req.auth === 'Bearer ' + secret));
  assert.doesNotMatch(JSON.stringify([app.snapshot(), await app.configure('list'), app.calls, app.reviews]), /fixture-token/);
  assert.doesNotMatch(await fs.readFile(path.join(app.dataDir, 'mcp.json'), 'utf8'), /fixture-token/);
  description = 'A different operation';
  await assert.rejects(app.ask(keys.lookup, { query: 'x' }), /changed/);
  assert.equal(requests.filter(req => req.method === 'tools/call').length, 1);
  const refreshed = await app.configure('refresh', { id });
  assert.ok(refreshed.servers[0].items.every(item => !item.allowed));
  assert.deepEqual(app.snapshot().mcp.tools, []);
  redirect = true;
  await assert.rejects(app.configure('refresh', { id }), /connect/);
  assert.ok(requests.every(req => req.path === '/mcp'));
  const restored = createMcpStore({ dataDir: app.dataDir });
  await assert.rejects(restored.secret((await restored.load()).servers[0]), /Re-enter/);
});

test('Local credentials stay bound to the approved destination and corrupt settings fail closed', async t => {
  const dataDir = await testDirectory(t, 'mcp-store');
  const storage = {
    isAsyncEncryptionAvailable: () => true,
    encryptStringAsync: async value => Buffer.from(value),
    decryptStringAsync: async bytes => ({ result: bytes.toString() }),
  };
  const store = createMcpStore({ dataDir }, storage);
  for (const url of ['http://example.org/', 'file:///path', 'https://me:password@example.org/', 'https://example.org/?token=test']) {
    assert.throws(() => connection({ name: 'Test', transport: 'http', url }));
  }
  const input = { name: 'Test', transport: 'stdio', command: 'node', args: ['test.js'] };
  const { server, commit } = await store.prepare({ ...input, secret: '{"FIXTURE_KEY":"test-secret"}' });
  await store.write({ enabled: true, servers: [server] });
  commit();
  const file = path.join(dataDir, 'mcp.json');
  if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /test-secret/);
  const restored = createMcpStore({ dataDir }, storage);
  const [saved] = (await restored.load()).servers;
  assert.deepEqual(await restored.secret(saved), { FIXTURE_KEY: 'test-secret' });
  await assert.rejects(restored.secret({ ...saved, command: 'another' }), /Re-enter/);
  const moved = await restored.prepare({ ...input, args: ['other.js'] }, saved);
  assert.equal(await restored.secret(moved.server), undefined);
  const cleared = await restored.prepare({ ...input, clearSecret: true }, saved);
  assert.equal(await restored.secret(cleared.server), undefined);
  await fs.writeFile(file, '{invalid');
  await assert.rejects(restored.load(), /read/);
  await assert.rejects(restored.write({ enabled: true, servers: [] }));
  assert.equal(await fs.readFile(file, 'utf8'), '{invalid');
});

test('request previews guard both the planner and the final reply, including a late revocation', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  const { keys, allow } = await app.connect();
  await allow(keys.lookup);
  await app.action('preferences', { previewRequests: true });
  const nextPreview = async () => {
    for (let i = 0; i < 300; i++) {
      const current = app.application.answers.state.requestPreview;
      if (current) return current;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('Missing request preview');
  };
  let plans = 0;
  app.codex.generateText = async () => {
    plans++;
    return '{"index":0,"arguments":{"query":"reviewed"}}';
  };
  const planner = app.ask(keys.lookup);
  const before = await nextPreview();
  assert.match(before.text, /inputSchema/);
  assert.equal(plans, 0);
  await app.action('resolve-request-preview', { id: before.id, send: false });
  assert.equal(await planner, false);
  assert.equal(app.reviews.length, 1);
  const pending = app.ask(keys.lookup);
  await app.action('resolve-request-preview', { id: (await nextPreview()).id, send: true });
  const after = await nextPreview();
  assert.equal(plans, 1);
  assert.match(after.text, /record-314/);
  assert.equal(app.reviews.length, 2);
  await allow(keys.lookup, false);
  await app.action('resolve-request-preview', { id: after.id, send: true });
  assert.equal(await pending, false);
  assert.equal(app.calls.length, 0);
});

test('Stop interrupts a stalled HTTP connection before any call is proposed', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  const started = Promise.withResolvers();
  let stall = false;
  const peer = http.createServer(async (req, res) => {
    if (stall) return started.resolve();
    if (req.method !== 'POST') return res.writeHead(405).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    const response = reply(JSON.parse(body));
    if (!response) return res.writeHead(202).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response));
  });
  await new Promise(resolve => peer.listen(0, '127.0.0.1', resolve));
  t.after(() => { peer.close(); peer.closeAllConnections(); });
  const { keys, allow } = await app.connect({
    name: 'Local', transport: 'http', url: 'http://127.0.0.1:' + peer.address().port + '/mcp',
  });
  await allow(keys.lookup);
  stall = true;
  const pending = app.ask(keys.lookup, { query: 'x' });
  await started.promise;
  await app.action('stop');
  assert.equal(await pending, false);
  assert.equal(app.reviews.length, 1);
  assert.equal(app.snapshot().requesting, false);
  assert.equal(app.calls.length, 0);
});

test('background agents see only selected files and grants, review calls and stop on revocation', async t => {
  const app = await fixture(t);
  const { keys, allow } = await app.connect();
  await allow(keys.lookup);
  await allow(keys.resource);
  const sessionId = app.chat().id;
  const task = (operation, fields) => app.action('background-task', { sessionId, operation, ...fields });
  const files = [{ name: 'agenda.txt', text: 'chosen attachment' }];
  const settings = { provider: 'codex', model: 'fixture', text: 'Search', tools: [keys.lookup], revision: app.snapshot().mcp.revision, files };
  app.chat().notes = 'hidden meeting';
  assert.equal((await app.ipc.get('action')({ sender: {} }, 'background-task', { sessionId, operation: 'list' })).ok, false);
  await assert.rejects(task('start', { ...settings, tools: [keys.unlisted] }));
  await assert.rejects(task('start', { ...settings, revision: settings.revision - 1 }));
  await assert.rejects(task('start', { ...settings, files: [{ name: 'big.txt', text: 'я'.repeat(32001) }] }));
  const requests = [];
  app.codex.generateText = async request => {
    const data = JSON.parse(request.text);
    requests.push(data);
    return data.work.length ? '{"answer":"complete"}' : '{"index":0,"arguments":{"query":"agent query"}}';
  };
  const finish = async () => {
    for (let i = 0; i < 250; i++) {
      const row = (await task('list')).at(-1);
      if (['failed', 'done', 'cancelled'].includes(row.status)) return row;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail('background agent timed out');
  };
  assert.ok(await task('start', settings));
  const result = await finish();
  assert.equal(result.result, 'complete', result.error);
  assert.deepEqual(result.calls, ['Fixtures · lookup']);
  assert.deepEqual(requests[0].operations.map(op => op.name), ['lookup']);
  assert.deepEqual(requests[0].files, files);
  assert.doesNotMatch(JSON.stringify(requests), /hidden meeting/);
  assert.match(JSON.stringify(requests[1].work), /record-314/);
  assert.match(app.reviews.at(-1).changes[1].text, /agent query/);
  app.decisions.push(false);
  await task('start', settings);
  assert.equal((await finish()).status, 'cancelled');
  const reviewing = Promise.withResolvers();
  app.decisions.push(() => reviewing.resolve());
  await task('start', settings);
  await reviewing.promise;
  await allow(keys.lookup, false);
  assert.equal((await finish()).status, 'cancelled');
  await app.application.backgroundTasks.close();
  assert.equal((await fs.readFile(app.log, 'utf8')).split('tools/call').length, 2);
});
