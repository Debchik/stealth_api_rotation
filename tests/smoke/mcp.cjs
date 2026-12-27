// npm run locales:build && MCP_NODE="$(command -v node)" node_modules/.bin/electron tests/smoke/mcp.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, dialog } = require('electron');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-mcp-'));
app.setPath('userData', data);
process.env.ARTEMIO_DATA_DIR = data;
process.argv.push('--ui-fixture');
app.dock?.hide();
const errors = [];
const reviews = [];
app.on('browser-window-created', (_, window) => {
  let visible = false;
  window.isVisible = () => visible;
  window.show = window.showInactive = () => { visible = true; };
  window.hide = () => { visible = false; };
  window.focus = () => {};
  window.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  window.webContents.ipc.once('review-ready', () => reviews.push(window));
});

async function wait(condition) {
  for (let i = 0; i < 180; i++) {
    if (await condition()) return;
    await delay(50);
  }
  throw new Error(condition.toString() + ' timed out. ' + errors.join('\n'));
}

async function capture(window, name) {
  if (!process.argv.includes('--capture')) return;
  await delay(150);
  const image = await window.webContents.capturePage(undefined, { stayHidden: true });
  fs.writeFileSync(path.join(__dirname, '../../.build/mcp-' + name + '.png'), image.toPNG());
}

async function smoke() {
  const fixture = require('../../src/main/application.cjs').createApplication();
  fixture.ipc.registerHandlers();
  const calls = [];
  fixture.providers.state.codex = Object.assign(new EventEmitter(), {
    contextBudget: () => ({}), ask: async request => { calls.push(request); },
  });
  fixture.providers.usePreviewConnection();
  fixture.sessions.newSession();
  fixture.recording.state.audio = Object.assign(new EventEmitter(), { pending: new Map() });
  fixture.settings.state.preferences.uiLocale = 'ru';
  await fixture.mcp.load();
  await fixture.webhooks.load();
  const webPreferences = { ...fixture.environment.webPreferences, backgroundThrottling: false };
  const panel = fixture.windows.state.win = new BrowserWindow({
    ...fixture.panelLayout.initialSize(), frame: false, show: false, transparent: true, webPreferences,
  });
  const dashboard = fixture.windows.state.dashboard = new BrowserWindow({
    width: 900, height: 720, frame: false, show: false, webPreferences,
  });
  const run = script => panel.webContents.executeJavaScript(script);
  const settings = script => dashboard.webContents.executeJavaScript(script);
  panel.show();
  dashboard.show();
  await panel.loadFile(path.join(fixture.environment.rendererDir, 'panel/index.html'));
  await dashboard.loadFile(path.join(fixture.environment.rendererDir, 'dashboard/index.html'));
  await wait(() => run("!!state && $('mcp-open').hidden"));
  await wait(() => settings('!!state'));
  await settings("showPage('general'); $('sync-setup').click(); $('sync-generate').click()");
  await wait(() => settings("$('sync-key').value.length === 43 && $('sync-generate').disabled"));
  await settings("$('sync-settings').scrollIntoView({block:'center'})");
  await capture(dashboard, 'sync');
  await settings("showPage('history')");
  assert.ok(await settings("$('sync-form').hidden && !$('sync-key').value && !$('sync-generate').disabled"));
  fixture.sessions.active().transcript.push({ id: 'hit', text: 'возврат средств на карту', source: 'Computer', at: 1 });
  fixture.materials.state.semanticIndex = {
    async embed(texts, query) {
      const values = new Float32Array(texts.length * 384);
      texts.forEach((value, i) => { values[384 * i] = Number(query || value.includes('возврат')); });
      return values;
    },
  };
  await fixture.persistence.flush();
  await fixture.sessions.historyMeaning.start();
  fixture.presentation.update();
  await wait(() => settings("!!document.querySelector('#history-list [data-session]')"));
  await settings("$('history-search').value = 'refund'; $('history-search').oninput()");
  await wait(() => settings("$('history-meaning-status').hidden && $('history-list').textContent.includes('возврат средств')"));
  await capture(dashboard, 'history');
  await settings("$('history-reset').click()");
  fixture.materials.state.semanticIndex = undefined;
  await settings("showPage('mcp')");
  await wait(() => settings("!$('mcp-enable').disabled && !$('mcp-enable').checked && !$('mcp-settings').hidden"));
  await wait(() => settings("!$('webhook-form').inert"));
  assert.equal(await settings("$('webhook-templates').children.length"), 20);
  assert.deepEqual(await settings("Array.from($('webhook-target').options, o => o.value)"),
    ['notes-google-docs', 'notes-notion', 'notes-confluence', 'notes-google-drive']);
  await settings("$('mcp-enable').click()");
  await wait(() => settings("!$('mcp-add').disabled"));
  await settings("$('mcp-n8n').click()");
  assert.equal(await settings("$('mcp-name').value"), 'n8n');
  assert.equal(await settings("$('mcp-transport').value"), 'http');
  assert.equal(await settings("$('mcp-n8n-help').hidden"), false);
  await settings("$('mcp-cancel').click()");
  const exportsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-workflows-'));
  const showSaveDialog = dialog.showSaveDialog;
  try {
    dialog.showSaveDialog = async (_, options) => ({ filePath: path.join(exportsDir, options.defaultPath) });
    await settings("document.querySelector('#webhook-templates button[aria-label*=Jira]').click()");
    await wait(() => settings("$('webhook-target').value === 'tasks-jira'"));
    assert.equal(await settings("$('webhook-event').value"), 'action_items.created');
    assert.deepEqual(await settings("Array.from($('webhook-target').options, o => o.value)"),
      ['tasks-github', 'tasks-jira', 'tasks-linear', 'tasks-trello', 'tasks-asana', 'tasks-clickup', 'tasks-todoist']);
    await settings("$('webhook-form').scrollIntoView()");
    await capture(dashboard, 'jira-ru');
    await settings("document.querySelector('#webhook-templates button[aria-label*=Calendar]').click()");
    await wait(() => settings("$('mcp-name').value === 'n8n · Google Calendar' && !$('mcp-form').hidden"));
    assert.equal(await settings("$('webhook-target').value"), 'tasks-jira');
    assert.deepEqual(fs.readdirSync(exportsDir).sort(), ['artemio-meeting-google-calendar.json', 'artemio-tasks-jira.json']);
    await settings("$('mcp-cancel').click()");
    for (const [service, file, event] of [
      ['Trello', 'tasks-trello', 'action_items.created'],
      ['Asana', 'tasks-asana', 'action_items.created'],
      ['ClickUp', 'tasks-clickup', 'action_items.created'],
      ['Teams', 'summary-teams', 'summary.created'],
      ['Outlook', 'answer-outlook', 'answer.shared'],
      ['Gmail', 'answer-gmail', 'answer.shared'],
      ['Drive', 'notes-google-drive', 'notes.created'],
      ['Discord', 'summary-discord', 'summary.created'],
      ['Todoist', 'tasks-todoist', 'action_items.created'],
      ['Airtable', 'summary-airtable', 'summary.created'],
    ]) {
      await settings(`document.querySelector('#webhook-templates button[aria-label*=${service}]').click()`);
      await wait(() => settings(`$('webhook-target').value === '${file}'`));
      assert.equal(await settings("$('webhook-event').value"), event);
      assert.ok(await settings("!$('webhook-target-row').hidden && !$('webhook-url').value"));
      assert.ok(fs.existsSync(path.join(exportsDir, 'artemio-' + file + '.json')));
    }
  } finally {
    dialog.showSaveDialog = showSaveDialog;
    fs.rmSync(exportsDir, { recursive: true, force: true });
  }
  await settings(`
    $('mcp-add').click();
    $('mcp-name').value = 'Fixture';
    $('mcp-transport').value = 'stdio';
    $('mcp-transport').dispatchEvent(new Event('change'));
    $('mcp-command').value = ${JSON.stringify(process.env.MCP_NODE || 'node')};
    $('mcp-args').value = ${JSON.stringify(require.resolve('../fixtures/mcp-server.cjs'))};
    $('mcp-form').requestSubmit();
  `);
  await wait(() => reviews.length === 1);
  assert.match(await reviews[0].webContents.executeJavaScript('document.body.innerText'), /mcp-server.cjs/);
  await reviews[0].webContents.executeJavaScript("document.getElementById('apply').click()");
  await wait(() => settings("document.querySelectorAll('#mcp-servers [data-key]').length === 4 || !!$('mcp-status').classList.contains('failed')"));
  assert.equal(await settings("$('mcp-status').textContent"), '');
  await settings("document.querySelector('#mcp-servers [data-key]').click()");
  await wait(() => run("state.mcp.tools.length === 1 && !$('mcp-open').hidden"));
  await capture(dashboard, 'settings');
  dashboard.hide();
  await run("$('mcp-open').click()");
  await wait(() => run("$('mcp-dialog').open"));
  await run(`
    $('mcp-question').value = 'Найди запись';
    $('mcp-tool').selectedIndex = 1;
    $('mcp-tool').dispatchEvent(new Event('change'));
    $('mcp-input').value = '{"query":"test"}';
  `);
  await wait(() => run("$('mcp-schema').textContent.includes('query')"));
  await capture(panel, 'composer');
  await run("$('mcp-form').requestSubmit()");
  await wait(() => reviews.length === 2);
  assert.match(await reviews[1].webContents.executeJavaScript('document.body.innerText'), /lookup[\s\S]*query[\s\S]*test/);
  await capture(reviews[1], 'review');
  await reviews[1].webContents.executeJavaScript("document.getElementById('apply').click()");
  await wait(() => calls.length === 1);
  assert.match(calls[0].text, /record-314/);
  dashboard.show();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const data = [];
    for await (const chunk of req) data.push(chunk);
    requests.push(JSON.parse(Buffer.concat(data)));
    res.writeHead(204).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await settings(`
      $('webhook-event').value = 'answer.shared';
      $('webhook-event').dispatchEvent(new Event('change'));
      $('webhook-url').value = 'http://127.0.0.1:${server.address().port}/webhook/fixture';
      $('webhook-form').requestSubmit();
    `);
    await wait(() => settings("!$('webhook-form').inert && !$('webhook-test').disabled"));
    await settings("$('webhook-form').scrollIntoView()");
    await capture(dashboard, 'webhooks-ru');
    await settings("$('webhook-test').click()");
    await wait(() => reviews.length === 3);
    await wait(() => reviews[2].webContents.executeJavaScript("document.body.innerText.includes('answer.shared')"));
    await capture(reviews[2], 'webhook-review');
    await reviews[2].webContents.executeJavaScript("document.getElementById('apply').click()");
    await wait(() => requests.length === 1);
    assert.equal(requests[0].test, true);
    assert.equal(requests[0].event, 'answer.shared');
    await wait(() => settings("!$('webhook-form').inert"));
    await settings(`
      $('webhook-event').value = 'action_items.created';
      $('webhook-event').dispatchEvent(new Event('change'));
      $('webhook-target').value = 'tasks-jira';
      $('webhook-target').dispatchEvent(new Event('change'));
      $('webhook-url').value = 'http://127.0.0.1:${server.address().port}/webhook/jira';
      $('webhook-form').requestSubmit();
    `);
    await wait(() => settings("!$('webhook-form').inert && !$('webhook-test').disabled"));
    await settings("$('webhook-target').value = 'tasks-linear'; $('webhook-target').dispatchEvent(new Event('change'))");
    assert.ok(await settings("!$('webhook-url').value && $('webhook-test').disabled"));
    await settings("$('webhook-target').value = 'tasks-jira'; $('webhook-target').dispatchEvent(new Event('change'))");
    fixture.settings.state.preferences.uiLocale = 'en';
    fixture.presentation.update();
    await wait(() => settings("document.documentElement.lang === 'en'"));
    assert.ok(await settings("$('webhook-templates').textContent.includes('Tasks extracted → Linear')"));
    assert.ok(await settings("$('webhook-target').value === 'tasks-jira' && $('webhook-url').value.endsWith('/webhook/jira')"));
    await settings("$('webhook-templates').scrollIntoView({block:'end'})");
    await capture(dashboard, 'webhooks-en');
  } finally { server.close(); }
  const agentInputs = [];
  fixture.providers.state.codex.generateText = async request => {
    const data = JSON.parse(request.text);
    agentInputs.push(data);
    return data.work.length ? '{"answer":"finished"}' : '{"index":0,"arguments":{"query":"agent"}}';
  };
  await settings(`
    desktopTools.open('tasks');
    const task = $('desktop-tools');
    task.querySelector('textarea').value = 'Check the file using lookup';
    task.querySelector('textarea').dispatchEvent(new Event('input'));
    task.querySelector('.task-tools input').click();
    const transfer = new DataTransfer();
    transfer.items.add(new File(['sample task file'], 'notes.txt'));
    const file = task.querySelector('input[type=file]');
    file.files = transfer.files;
    file.dispatchEvent(new Event('change'));
  `);
  await wait(() => settings("document.querySelector('#desktop-tools .filenames').textContent.includes('notes.txt')"));
  await capture(dashboard, 'agent');
  await settings("document.querySelector('#desktop-tools form').requestSubmit()");
  await wait(() => reviews.length === 4);
  assert.match(await reviews[3].webContents.executeJavaScript('document.body.innerText'), /lookup[\s\S]*agent/);
  await reviews[3].webContents.executeJavaScript("document.getElementById('apply').click()");
  await wait(() => settings("document.querySelector('#desktop-tools details div')?.textContent === 'finished'"));
  assert.equal(agentInputs[0].files[0].text, 'sample task file');
  assert.match(JSON.stringify(agentInputs[1].work), /record-314/);
  assert.ok(await settings("!document.querySelector('#desktop-tools .task-tools input:checked') && !$('desktop-tools').querySelector('.filenames').textContent"));
  await fixture.backgroundTasks.close();
  assert.deepEqual(errors, []);
  console.log('PASS: sync setup, MCP settings, isolated approvals, stdio, chat, agent with a file and n8n test delivery');
}

app.whenReady().then(smoke).then(() => finish(0), error => {
  console.error(error, errors);
  finish(1);
});

function finish(code) {
  fs.rmSync(data, { recursive: true, force: true });
  app.exit(code);
}
