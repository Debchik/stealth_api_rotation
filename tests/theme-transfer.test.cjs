const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const scenario = require('./helpers/app-scenario.cjs');
const testDirectory = require('./helpers/test-directory.cjs');

const dusk = { name: 'Сумерки', base: 'dracula', bg: '#101425', panel: '#151935', ink: '#f0f3ff', accent: '#cdaaff' };
const dawn = { name: 'Рассвет', base: 'light', bg: '#fffefa', panel: '#f0eef2', ink: '#161820', accent: '#583081' };
const pack = (...themes) => ({ format: 'artemio-themes', version: 1, themes });
const invalid = /Invalid Artёmio theme file/;

async function setup(t, files = {}) {
  const root = await testDirectory(t, 'themes');
  const dataDir = path.join(root, 'profile');
  await fs.mkdir(dataDir);
  const file = path.join(root, 'themes.json');
  const app = scenario({ dataDir, fileSystem: { ...fs, ...files } });
  const { dialog } = app.electron;
  dialog.showSaveDialog = async () => ({ filePath: file });
  dialog.showOpenDialog = async () => ({ filePaths: [file] });
  const write = data => fs.writeFile(file, JSON.stringify(data));
  const preview = () => app.action('preview-theme-import');
  const apply = ({ token, themes }, ids = themes.map(item => item.id)) => app.action('import-themes', { token, ids });
  return { app, dialog, dataDir, file, write, preview, apply };
}

test('standalone JSON exports only selected palettes, with no profile data or local IDs', async t => {
  const { app, dialog, file, preview } = await setup(t);
  const id = (await app.action('save-custom-theme', dusk)).preferences.theme;
  const secondId = (await app.action('save-custom-theme', dawn)).preferences.theme;
  app.run("preferences.apiKey = 'private'; preferences.customThemes[0].path = 'private'");
  const save = ids => app.action('export-themes', { ids });
  for (const ids of [[], [id, id], [id, 'custom-missing'], ['dracula']]) await assert.rejects(save(ids), invalid);
  let options;
  dialog.showSaveDialog = async (_, args) => { options = args; return { filePath: file }; };
  assert.equal(await save([id]), true);
  assert.equal(options.defaultPath, 'artemio-Сумерки.json');
  assert.equal(options.filters[0].extensions.join(), 'json');
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), pack(dusk));
  const { themes } = await preview();
  assert.equal(themes[0].existing, true);
  assert.notEqual(themes[0].id, id);
  assert.equal(await save([id, secondId]), true);
  assert.equal(options.defaultPath, 'artemio-themes.json');
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), pack(dusk, dawn));
});

test('preview, subset import and repeat import preserve local work and the active appearance', async t => {
  const { app, file, write, preview, apply } = await setup(t);
  const local = { ...dusk, accent: '#facade' };
  const id = (await app.action('save-custom-theme', local)).preferences.theme;
  await app.action('accent-color', 'system');
  await write(pack(dusk, dawn));
  const first = await preview();
  assert.equal(first.themes[0].targetName, dusk.name + ' (2)');
  assert.equal(first.themes[1].targetName, undefined);
  assert.equal(app.snapshot().preferences.customThemes.length, 1);
  assert.match(first.themes[0].id, /^custom-[a-f0-9-]{36}$/);
  first.themes[0].name = 'Modified preview';
  await fs.rm(file);
  const result = await apply(first, [first.themes[0].id]);
  assert.equal(result.added, 1);
  assert.equal(result.skipped, 0);
  const { preferences } = result.snapshot;
  assert.equal(preferences.theme, id);
  assert.equal(preferences.accentColor, 'system');
  assert.equal(preferences.customThemes.length, 2);
  assert.notEqual(preferences.customThemes[1].id, first.themes[0].id);
  assert.equal(preferences.customThemes[1].name, dusk.name + ' (2)');
  await assert.rejects(apply(first), /Choose the JSON file again/);
  await write(pack(dusk, dawn));
  const second = await preview();
  assert.equal(second.themes[0].existing, true);
  assert.equal(second.themes[0].targetName, dusk.name + ' (2)');
  assert.equal(second.themes[1].existing, undefined);
  const mixed = await apply(second);
  assert.equal(mixed.added, 1);
  assert.equal(mixed.skipped, 1);
  const final = await apply(await preview());
  assert.equal(final.added, 0);
  assert.equal(final.skipped, 2);
  const stored = await app.historyStore.load({});
  assert.equal(stored.preferences.theme, id);
  assert.equal(stored.preferences.accentColor, 'system');
  assert.deepEqual(stored.preferences.customThemes, app.snapshot().preferences.customThemes);
});

test('importing just a conflicting theme keeps the name shown in a multi-theme preview', async t => {
  const { app, write, preview, apply } = await setup(t);
  await app.action('save-custom-theme', { ...dusk, accent: '#facade' });
  await write(pack(dusk, { ...dawn, name: dusk.name + ' (2)' }));
  const first = await preview();
  assert.equal(first.themes[0].targetName, dusk.name + ' (3)');
  const result = await apply(first, [first.themes[0].id]);
  assert.equal(result.snapshot.preferences.customThemes[1].name, first.themes[0].targetName);
  const second = await preview();
  assert.equal(second.themes[0].existing, true);
  assert.equal((await apply(second, [second.themes[0].id])).added, 0);
});

test('malformed, oversized or mixed theme packs cannot partially import or expose arbitrary data', async t => {
  const { app, file, dataDir, write, preview, apply } = await setup(t);
  await write(pack(dusk));
  const before = await preview();
  for (const data of [
    null, {}, pack(), { ...pack(dusk), version: 2 }, { ...pack(dusk), format: 'artemio' },
    { ...pack(dusk), settings: { theme: 'dark' } }, pack(dusk, { ...dawn, id: 'custom-owned' }),
    pack(dusk, { ...dawn, base: 'custom-any' }), pack(dusk, { ...dawn, accent: 'red' }),
    pack({ ...dusk, name: 'Dracula' }), pack(dusk, { ...dawn, name: dusk.name.toUpperCase() }),
  ]) {
    await write(data);
    await assert.rejects(preview(), invalid);
  }
  await assert.rejects(apply(before), /Choose the JSON file again/);
  await fs.writeFile(file, '{');
  await assert.rejects(preview(), invalid);
  await fs.truncate(file, 1024 * 1024 + 1);
  await assert.rejects(preview(), /too large/);
  await fs.rm(file);
  await assert.rejects(preview(), /Could not open the theme file/);
  assert.deepEqual(app.snapshot().preferences.customThemes, []);
  assert.deepEqual(await fs.readdir(dataDir), []);
});

test('selection must match the latest preview, and cancel invalidates it', async t => {
  const { app, dialog, write, preview, apply } = await setup(t);
  await write(pack(dusk, dawn));
  const first = await preview();
  const second = await preview();
  await assert.rejects(apply(first), /Choose the JSON file again/);
  const id = second.themes[0].id;
  for (const ids of [[], [id, id], [id, 'custom-missing'], [first.themes[0].id]]) {
    await assert.rejects(apply(second, ids), invalid);
  }
  await app.action('cancel-theme-import', second.token);
  await assert.rejects(apply(second), /Choose the JSON file again/);
  dialog.showOpenDialog = async () => ({ canceled: true });
  assert.equal(await preview(), null);
  const saved = (await app.action('save-custom-theme', dusk)).preferences.theme;
  dialog.showSaveDialog = async () => ({ canceled: true });
  assert.equal(await app.action('export-themes', { ids: [saved] }), false);
});

test('failed or read-only persistence leaves the theme library intact and allows retry', async t => {
  const { app, write, preview, apply } = await setup(t);
  await write(pack(dusk));
  const result = await preview();
  app.application.persistence.state.readOnly = true;
  await assert.rejects(apply(result), /Could not save themes/);
  app.application.persistence.state.readOnly = false;
  const original = app.application.persistence.flush;
  app.application.persistence.flush = async () => false;
  await assert.rejects(apply(result), /Could not save themes/);
  assert.deepEqual(app.snapshot().preferences.customThemes, []);
  app.application.persistence.flush = original;
  assert.equal((await apply(result)).added, 1);
});

test('export protects the data folder and leaves no partial file after an error', async t => {
  const { app, dialog, file, dataDir } = await setup(t, { rename: async () => { throw new Error('disk full'); } });
  const id = (await app.action('save-custom-theme', dusk)).preferences.theme;
  const save = () => app.action('export-themes', { ids: [id] });
  await fs.writeFile(file, 'original');
  await assert.rejects(save(), /Could not save themes/);
  assert.equal(await fs.readFile(file, 'utf8'), 'original');
  assert.deepEqual((await fs.readdir(path.dirname(file))).sort(), ['profile', 'themes.json']);
  dialog.showSaveDialog = async () => ({ filePath: path.join(dataDir, 'history.json') });
  await assert.rejects(save(), /outside the Artёmio data folder/);
});

test('only the dashboard can initiate theme file operations and transfers do not overlap', async t => {
  const { app, dialog, preview } = await setup(t);
  const ipc = app.ipc.get('action');
  const sender = app.run('fakeWin.webContents');
  for (const action of ['preview-theme-import', 'export-themes', 'import-themes', 'cancel-theme-import']) {
    assert.equal((await ipc({ sender }, action)).ok, false);
  }
  const wait = Promise.withResolvers();
  dialog.showOpenDialog = () => wait.promise;
  const dashboard = app.run('dashboard = {webContents: {}, isVisible: () => false, isDestroyed: () => false}; dashboard.webContents');
  const pending = ipc({ sender: dashboard }, 'preview-theme-import');
  await assert.rejects(preview(), /already in progress/);
  await assert.rejects(app.action('preview-import', 'profile'), /already in progress/);
  wait.resolve({ canceled: true });
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(result.value, null);
});
