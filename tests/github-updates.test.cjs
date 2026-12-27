const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { compileFunction } = require('node:vm');
const { configureRelease } = require('../scripts/release.cjs');
const { createGitHubFeed, readReleases, releasesURL } = require('../src/main/github-updates.cjs');
const { APP_NAME } = require('../src/shared/branding.cjs');
const { prepareMacUpdate } = require('../src/main/mac-update.cjs');

const digest = 'sha256:' + createHash('sha256').update('data').digest('hex');
const asset = name => ({ name, state: 'uploaded', digest, size: 4, browser_download_url: 'https://untrusted.example' });
const release = (tag, fields) => ({
  tag_name: tag, published_at: '2026-12-17T09:56:06Z', draft: false, prerelease: false,
  body: 'Изменения', assets: [], ...fields,
});

async function temporary(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'artemio-github-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("version history only shows the manually filled What's new section at the top of the draft", async () => {
  const template = await fs.readFile(require.resolve('../docs/release-notes.md'), 'utf8');
  assert.match(template, /^<!-- artemio:changes -->\s*### What's new\s*<!-- \/artemio:changes -->/);
  assert.equal(template.split('{{changelog}}').length, 2);
  const draft = template.replace('{{changelog}}', "## What's Changed\n* Automated entry\n\n**Full Changelog**: ...");
  const notes = body => readReleases([release('v0.2.0', { body })], 'mac', 'arm64', '0.1.0').history[0].notes;
  assert.equal(notes(draft), '');
  const filled = draft.replace('<!-- /artemio:changes -->', '- Поиск по чатам\n- Экспорт заметок\n<!-- /artemio:changes -->');
  assert.equal(notes(filled), '• Поиск по чатам\n• Экспорт заметок');
});

test('published stable tags are ordered numerically and each change list excludes the release template', () => {
  const body = "<!-- artemio:changes -->\n## What's Changed\n* Поддержка **новой** модели in https://github.com/avslyv/artemio/pull/42\n\n**Full Changelog**: ...\n<!-- /artemio:changes -->";
  const list = [
    release('0.1.9'), release('v0.1.10'), release('v0.2.0', { body }),
    release('v9.0.0', { draft: true }), release('v8.0.0', { prerelease: true }),
    release('v7.0.0', { published_at: null }), release('v6.0.0-rc.1'), release('v5.0.01'), release('v0.2.0'),
  ];
  const { history, version } = readReleases(list, 'mac', 'arm64', '0.1.0');
  assert.equal(version, '0.2.0');
  assert.deepEqual(history.map(entry => entry.version), ['0.2.0', '0.1.10', '0.1.9']);
  assert.equal(history[0].notes, '• Поддержка новой модели (#42)');
  assert.equal(history[1].notes, 'Изменения');
  assert.deepEqual(readReleases(list, 'deb', 'x64', '0.2.0'), { history });
  assert.deepEqual(readReleases(list, 'mac', 'arm64', '1.0.0'), { history });
  assert.deepEqual(readReleases([], 'mac', 'arm64'), { history: [] });
});

test('standard builds pin the right GitHub asset for each OS, architecture and package type', async t => {
  const dir = await temporary(t);
  const old = process.env.ARTEMIO_UPDATE_URL;
  delete process.env.ARTEMIO_UPDATE_URL;
  t.after(() => { if (old !== undefined) process.env.ARTEMIO_UPDATE_URL = old; });
  const targets = [
    ['darwin', 'arm64', 'mac', 'artemio-0.1.1-darwin-arm64.zip'],
    ['win32', 'x64', 'setup', 'artemio-0.1.1-windows-x64-setup.exe'],
    ['win32', 'x64', 'zip', 'artemio-0.1.1-windows-x64.zip'],
    ['win32', 'arm64', 'zip', 'artemio-0.1.1-windows-arm64.zip'],
    ['linux', 'x64', 'deb', 'artemio_0.1.1_amd64.deb'],
    ['linux', 'arm64', 'deb', 'artemio_0.1.1_arm64.deb'],
    ['linux', 'x64', 'tar', 'artemio-0.1.1-linux-x64.tar.gz'],
    ['linux', 'arm64', 'tar', 'artemio-0.1.1-linux-arm64.tar.gz'],
  ];
  const assets = targets.map(([, , , name]) => asset(name));
  for (const [platform, arch, kind, file] of targets) {
    assert.equal(configureRelease(dir, platform, arch, kind), undefined);
    const config = JSON.parse(await fs.readFile(join(dir, 'updates.json')));
    assert.deepEqual(config, { provider: 'github', channel: [platform, arch, kind].join('-'), kind });
    assert.equal(readReleases([release('v0.1.1', { assets })], kind, arch, '0.1.0').artifact.file, file);
  }
  for (const invalid of [{ digest: null }, { state: 'new' }, { size: 0 }, { name: '../update.zip' }]) {
    const latest = release('v0.1.1', { assets: [{ ...assets[0], ...invalid }] });
    const result = readReleases([latest], 'mac', 'arm64', '0.1.0');
    assert.equal(result.version, '0.1.1');
    assert.equal(result.artifact, undefined);
  }
});

test('GitHub polling reuses ETags, enforces GitHub redirects and checks downloaded bytes', async t => {
  const directory = await temporary(t);
  const name = 'artemio-99.0.0-darwin-arm64.zip';
  let location = 'https://untrusted.example/package', bytes = 'fake';
  const feed = createGitHubFeed('mac', 'arm64', (url, options) => {
    if (String(url).startsWith('https://api.github.com/repos/avslyv/artemio/releases?')) {
      assert.equal(options.redirect, 'error');
      if (options.headers['If-None-Match'] === '"stable"') return new Response(null, { status: 304 });
      return Response.json([release('v99.0.0', { assets: [asset(name)] })], { headers: { etag: '"stable"' } });
    }
    if (url === releasesURL + '/download/v99.0.0/' + name) {
      assert.equal(options.redirect, 'manual');
      return Response.redirect(location);
    }
    assert.equal(String(url), 'https://release-assets.githubusercontent.com/package');
    assert.equal(options.redirect, 'error');
    return new Response(bytes);
  });
  const first = await feed.check();
  assert.equal(await feed.check(), first);
  const download = () => feed.download(first.artifact, directory);
  await assert.rejects(download(), /redirect/);
  location = 'https://release-assets.githubusercontent.com/package';
  await assert.rejects(download(), /Damaged/);
  assert.deepEqual(await fs.readdir(directory), []);
  bytes = 'data';
  const { file } = await download();
  assert.equal(await fs.readFile(file, 'utf8'), bytes);
});

async function createUpdater(t, { auto, platform = 'win32', kind = 'setup', request }) {
  const resourcesPath = await temporary(t);
  const arch = platform === 'darwin' ? 'arm64' : 'x64';
  const file = require.resolve('../src/main/updates.cjs');
  const req = createRequire(file);
  const events = [];
  const parts = {
    settings: { state: { preferences: { autoUpdates: auto } } }, presentation: { update() {} },
    answers: { state: {} }, lifecycle: {
      state: {},
      async requestQuit({ update }) {
        events.push('quit');
        await update.install(true);
        return true;
      },
    }, live: { liveStatus: () => false }, attachments: { state: {} },
    recording: { state: {}, pendingAudio: () => false },
    persistence: { flush: async () => { events.push('save'); return true; } },
  };
  const load = name => {
    if (name === './mac-update.cjs') return { prepareMacUpdate: async () => ({
      replace: async () => events.push('replace'), cleanup: async () => events.push('cleanup'),
    }) };
    if (name === './github-updates.cjs') return { createGitHubFeed: (format, arch) => createGitHubFeed(format, arch, request) };
    if (name === 'node:child_process') return { spawn(file, flags) {
      events.push(flags);
      const child = new (require('node:events').EventEmitter)();
      child.unref = () => {};
      queueMicrotask(() => child.emit('spawn'));
      return child;
    } };
    return req(name);
  };
  await fs.writeFile(join(resourcesPath, 'updates.json'), JSON.stringify({ provider: 'github', channel: [platform, arch, kind].join('-'), kind }));
  const module = { exports: {} };
  compileFunction(await fs.readFile(file, 'utf8'), ['require', 'module', 'process'])(
    load, module, { platform, arch, resourcesPath });
  const updater = module.exports.createUpdates({ dataDir: resourcesPath }, parts, {
    app: { isPackaged: true, quit: () => events.push('quit'), relaunch: () => events.push('relaunch') },
  });
  t.after(updater.stop);
  updater.start();
  return { updater, parts, events };
}

test('an automatic offer downloads only on acceptance and defers the installer if recording starts', async t => {
  const calls = [];
  const request = url => {
    calls.push(url);
    if (calls.length === 1) return Response.json([release('v99.0.0', { assets: [asset('artemio-99.0.0-windows-x64-setup.exe')] })]);
    parts.recording.state.sessionRunning = true;
    return new Response('data');
  };
  const { updater, parts, events } = await createUpdater(t, { auto: true, request });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updater.state.phase, 'available');
  assert.equal(updater.state.next, '99.0.0');
  updater.onFocus();
  const install = updater.actions['install-update'];
  await install('98.0.0');
  assert.equal(calls.length, 1);
  await install('99.0.0');
  assert.equal(updater.state.phase, 'ready');
  assert.equal(updater.state.progress, 100);
  await install('99.0.0');
  assert.deepEqual(events, []);
  parts.recording.state.sessionRunning = false;
  assert.equal(updater.onExit(), undefined);
  await install('99.0.0');
  assert.deepEqual(events, ['save', 'quit', ['/S', '/ARTEMIOUPDATE']]);
  assert.equal(calls.length, 2);
});

for (const [platform, kind, suffix] of [['darwin', 'mac', 'darwin-arm64.zip'], ['win32', 'setup', 'windows-x64-setup.exe']]) {
  test(platform + ' cancellation leaves no pending installation and allows retry without downloading again', async t => {
    let calls = 0;
    const request = () => ++calls === 1
      ? Response.json([release('v99.0.0', { assets: [asset('artemio-99.0.0-' + suffix)] })])
      : new Response('data');
    const { updater, parts, events } = await createUpdater(t, { auto: false, platform, kind, request });
    await updater.actions['check-updates']();
    parts.lifecycle.requestQuit = async () => false;
    await updater.actions['install-update']();
    assert.equal(updater.state.phase, 'ready');
    assert.equal(updater.onExit(), undefined);
    assert.deepEqual(events.splice(0), kind === 'mac' ? ['save', 'cleanup'] : ['save']);

    let finish;
    parts.lifecycle.requestQuit = async ({ update }) => { finish = update.install; return true; };
    await updater.actions['install-update']();
    assert.equal(calls, 2);
    assert.deepEqual(events.splice(0), ['save']);
    await finish(true);
    assert.deepEqual(events, kind === 'mac' ? ['replace', 'relaunch', 'cleanup'] : [['/S', '/ARTEMIOUPDATE']]);
  });
}

test('opt-out preserves manual checks, including recovery from a network failure and a missing asset', async t => {
  let checks = 0;
  const { updater } = await createUpdater(t, { auto: false, request: () => {
    if (!checks++) throw new Error('offline');
    return Response.json([release('v99.0.0')]);
  } });
  updater.onFocus();
  assert.equal(checks, 0);
  await updater.actions['check-updates']();
  assert.equal(updater.state.phase, 'error');
  await updater.actions['check-updates']();
  assert.equal(updater.state.phase, 'manual');
  assert.equal(updater.state.next, '99.0.0');
  await updater.actions['install-update']();
  assert.equal(checks, 2);
});

test('Mac staging checks the package version and both signatures and rolls back a failed swap', async t => {
  const dir = await temporary(t);
  const target = join(dir, APP_NAME + '.app');
  const resources = join(target, 'Contents', 'Resources');
  await fs.mkdir(resources, { recursive: true });
  let incoming;
  let checks = 0;
  const run = async (cmd, args) => {
    if (cmd.endsWith('/ditto')) {
      incoming = join(args.at(-1), APP_NAME + '.app');
      await fs.mkdir(incoming);
    } else if (cmd.endsWith('/plutil')) return { stdout: '1.0.0' };
    else if (args.includes('-d')) {
      const cert = args.at(-1) === incoming ? 'b' : 'a';
      return { stdout: 'designated => identifier "local.artemio" and certificate leaf = H"' + cert.repeat(40) + '"' };
    } else {
      assert.equal(cmd, '/usr/bin/codesign');
      assert.ok(args.includes('--verify') && args.includes('--strict'));
      checks++;
    }
  };
  const prepare = version => prepareMacUpdate({ file: 'app.zip', version }, resources, run);
  await assert.rejects(prepare('1.0.1'), /version/);
  const stage = await prepare('1.0.0');
  assert.equal(checks, 4);
  assert.equal(stage.changedCertificate, true);
  await fs.rmdir(incoming);
  await assert.rejects(stage.replace(), /ENOENT/);
  await stage.cleanup();
  await fs.access(resources);
  assert.equal((await fs.readdir(dir)).length, 1);
});
