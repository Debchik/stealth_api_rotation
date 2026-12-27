// npm run locales:build && node_modules/.bin/electron tests/smoke/detached-tabs.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow } = require('electron');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-tabs-'));
app.setPath('userData', data);
process.env.ARTEMIO_DATA_DIR = data;
process.argv.push('--ui-fixture');
app.dock?.hide();
const errors = [];
app.on('browser-window-created', (_, window) => {
  // Exercise real Chromium renderers and native IPC without stealing focus.
  let visible = false;
  window.isVisible = () => visible;
  window.show = window.showInactive = () => { visible = true; };
  window.hide = () => { visible = false; };
  window.focus = () => {};
  window.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
});

async function wait(window, condition) {
  for (let i = 0; i < 100; i++) {
    if (await window.webContents.executeJavaScript(condition)) return;
    await delay(30);
  }
  throw new Error(condition + ' timed out. ' + errors.join('\n'));
}

async function smoke() {
  const fixture = require('../../src/main/application.cjs').createApplication();
  fixture.ipc.registerHandlers();
  fixture.providers.state.codex = new EventEmitter();
  fixture.providers.usePreviewConnection();
  fixture.sessions.newSession();
  const session = fixture.sessions.active();
  Object.assign(session, {
    draft: 'unchanged',
    messages: [{ role: 'user', text: 'Question' }, { role: 'assistant', state: 'working', text: '**Friday**' }],
    transcript: [{ id: 'one', at: 100, source: 'Computer', text: '<img src=x> Speech' }],
  });
  const answer = session.messages[1];
  fixture.recording.state.audio = Object.assign(new EventEmitter(), { pending: new Map() });
  fixture.recording.state.listening = true;
  fixture.settings.state.preferences.uiLocale = 'ru';
  const win = fixture.windows.state.win = new BrowserWindow({
    ...fixture.panelLayout.initialSize(), frame: false, show: false, transparent: true,
    webPreferences: { ...fixture.environment.webPreferences, backgroundThrottling: false },
  });
  win.show();
  const run = script => win.webContents.executeJavaScript(script);
  const tabs = fixture.windows.state.detachedTabs;
  const complete = fixture.presentation.startStream(answer, 1, 'messages');
  await win.loadFile(path.join(fixture.environment.rendererDir, 'panel/index.html'));
  await wait(win, "!!state && $('question').value === 'unchanged'");
  assert.equal(await run("$('detach-view').title"), 'Открыть чат в отдельном окне');
  await run("$('detach-view').click()");
  await wait(win, "currentView === 'transcript' && state.detachedViews.includes('chat')");
  const chat = tabs.get('chat').window;
  await wait(chat, "document.querySelector('.assistant div strong')?.textContent === 'Friday'");
  assert.equal(await chat.webContents.executeJavaScript('typeof window.artemio'), 'undefined');
  assert.equal(await chat.webContents.executeJavaScript("document.body.innerText.includes('Speech')"), false);
  await run("$('detach-view').click()");
  await wait(win, "currentView === 'tracker' && state.detachedViews.length === 2");
  const transcript = tabs.get('transcript').window;
  await wait(transcript, "rows.textContent.includes('<img src=x> Speech') && !rows.querySelector('img')");
  assert.equal(await transcript.webContents.executeJavaScript('listen.textContent'), 'Пауза');
  if (process.argv.includes('--capture')) {
    for (const [view, { window }] of tabs) {
      const image = await window.webContents.capturePage(undefined, { stayHidden: true });
      fs.writeFileSync(path.join(__dirname, '../../.build/detached-' + view + '.png'), image.toPNG());
    }
  }
  const update = text => {
    const offset = answer.text.length;
    answer.text += text;
    fixture.presentation.streamText(answer, 1, 'messages', offset);
  };
  update(' afternoon');
  await wait(chat, "rows.textContent.includes('afternoon')");
  update(' at 3');
  await wait(chat, "rows.textContent.includes('at 3')");
  complete('completed');
  answer.state = 'completed';
  session.transcript.push({ id: 'two', at: 105, source: 'Me', text: 'confirmed' });
  fixture.settings.state.preferences.uiLocale = 'en';
  fixture.presentation.update();
  await wait(transcript, "rows.textContent.includes('confirmed') && document.documentElement.lang === 'en'");
  assert.equal(await transcript.webContents.executeJavaScript('listen.textContent'), 'Pause');
  const commands = [];
  const original = fixture.actions.action;
  fixture.actions.action = async (name, payload) => { commands.push([name, payload]); return true; };
  await chat.webContents.executeJavaScript("input.value = 'New question'; input.oninput(); send.click()");
  await wait(chat, "!pending && !input.value");
  await transcript.webContents.executeJavaScript('listen.click()');
  await wait(transcript, "!pending");
  assert.deepEqual(commands, [['ask', { kind: 'assist', detached: true, text: 'New question', sessionId: session.id }], ['listen', undefined]]);
  assert.equal(session.draft, 'unchanged');
  fixture.actions.action = original;
  const restore = fixture.windows.detached.hideForCapture();
  assert.equal(await chat.webContents.executeJavaScript("window.tab.command('listen')"), false);
  assert.ok(!chat.isVisible() && !transcript.isVisible());
  restore();
  assert.ok(chat.isVisible() && transcript.isVisible());
  fixture.windows.toggleAllWindows();
  assert.ok(!win.isVisible() && !chat.isVisible() && !transcript.isVisible());
  fixture.windows.toggleAllWindows();
  assert.ok(win.isVisible() && chat.isVisible() && transcript.isVisible());
  const cancelled = fixture.windows.detached.hideForCapture();
  fixture.windows.toggleAllWindows();
  cancelled();
  assert.ok(!win.isVisible() && !chat.isVisible() && !transcript.isVisible());
  fixture.windows.toggleAllWindows();
  assert.ok(win.isVisible() && chat.isVisible() && transcript.isVisible());
  if (process.platform !== 'linux') {
    fixture.settings.state.preferences.contentProtection = true;
    fixture.windows.applyPrivacy();
    assert.ok(chat.isContentProtected() && transcript.isContentProtected());
    fixture.settings.state.preferences.contentProtection = false;
    fixture.windows.applyPrivacy();
    assert.ok(!chat.isContentProtected() && !transcript.isContentProtected());
  }
  await transcript.webContents.executeJavaScript("document.getElementById('dock').click()");
  await wait(win, "currentView === 'transcript' && state.detachedViews.length === 1");
  assert.ok(transcript.isDestroyed());
  assert.equal(await run("$('question').value"), 'unchanged');
  assert.equal(fixture.recording.state.listening, true);
  const dashboard = fixture.windows.state.dashboard = new BrowserWindow({
    width: 920, height: 670, show: false, webPreferences: fixture.environment.webPreferences,
  });
  await dashboard.loadFile(path.join(fixture.environment.rendererDir, 'dashboard/index.html'));
  await wait(dashboard, '!!state');
  await run("render({...state, windows: true, snapLayouts: true})");
  assert.equal(await run("getComputedStyle(document.body).paddingTop"), '32px');
  await run("render({...state, windows: true, snapLayouts: false})");
  assert.equal(await run("getComputedStyle(document.body).paddingTop"), '0px');
  assert.equal(await run("getComputedStyle($('ask-form')).borderRadius"), '4px');
  await dashboard.webContents.executeJavaScript('render({...state, windows: true})');
  assert.equal(await dashboard.webContents.executeJavaScript("getComputedStyle($('start')).borderRadius"), '4px');
  await run("act('detach-view', 'toolbar')");
  await wait(win, "state.detachedViews.includes('toolbar')");
  const toolbar = tabs.get('toolbar').window;
  await wait(toolbar, "document.getElementById('listen').title === 'Pause'");
  assert.equal(await toolbar.webContents.executeJavaScript('typeof window.artemio'), 'undefined');
  await toolbar.webContents.executeJavaScript("document.getElementById('show').click()");
  await delay(50);
  assert.ok(!win.isVisible() && toolbar.isVisible() && fixture.recording.state.listening);
  await toolbar.webContents.executeJavaScript("document.getElementById('show').click()");
  await delay(50);
  assert.ok(win.isVisible() && toolbar.isVisible());
  await toolbar.webContents.executeJavaScript("document.getElementById('toggle-privacy').click()");
  await wait(win, 'state.preferences.contentProtection');
  const before = toolbar.getBounds();
  const unhide = fixture.windows.detached.hideForCapture();
  assert.ok(!toolbar.isVisible());
  unhide();
  assert.ok(toolbar.isVisible());
  const enter = (kind, selector, text) => run(`(() => {
    desktopTools.open('${kind}');
    const field = document.querySelector('#desktop-tools ${selector}');
    field.value = ${JSON.stringify(text)};
    field.dispatchEvent(new Event('input'));
    document.querySelector('#desktop-tools [type="submit"]').click();
  })()`);
  const capture = async (window, name) => {
    if (!process.argv.includes('--capture')) return;
    await delay(250);
    const image = await window.webContents.capturePage(undefined, { stayHidden: true });
    fs.writeFileSync(path.join(__dirname, '../../.build/desktop-' + name + '.png'), image.toPNG());
  };
  await capture(toolbar, 'toolbar');
  await enter('workspaces', 'input', 'Research');
  await wait(win, "document.querySelector('#desktop-tools .entries strong')?.textContent === 'Research'");
  await capture(win, 'workspaces');
  await run("$('desktop-tools').close(); showView('split')");
  await wait(win, "state.detachedViews.length === 1 && state.detachedViews[0] === 'toolbar'");
  await toolbar.webContents.executeJavaScript("document.getElementById('dock').click()");
  await wait(win, 'state.detachedViews.length === 0');
  await run("desktopTools.open('workspaces'); document.querySelector('#desktop-tools .entries button').click()");
  await wait(win, "currentView === 'transcript' && state.detachedViews.length === 2 && !$('desktop-tools').open");
  assert.deepEqual(tabs.get('toolbar').window.getBounds(), before);
  assert.ok(tabs.has('chat') && chat.isDestroyed());
  let step = 0;
  fixture.providers.state.codex.generateText = async () => ++step === 1 ? 'NEXT: Verify\nDraft' : '<img src=x> Final';
  await enter('tasks', 'textarea', 'Prepare a checklist');
  await wait(win, "document.querySelector('#desktop-tools details div')?.textContent === '<img src=x> Final'");
  assert.equal(await run("document.querySelectorAll('#desktop-tools img').length"), 0);
  assert.equal(await run("$('question').value"), 'unchanged');
  await capture(win, 'tasks');
  await run("$('desktop-tools').close()");
  fixture.sessions.newSession();
  fixture.presentation.update();
  await wait(win, 'state.detachedViews.length === 0');
  assert.ok(chat.isDestroyed());
  assert.deepEqual(errors, []);
  console.log('PASS: isolated tabs, toolbar, workspaces, task results, Fluent controls, drafts and session boundaries');
}

app.whenReady().then(smoke).then(() => finish(0), error => {
  console.error(error, errors);
  finish(1);
});

function finish(code) {
  fs.rmSync(data, { recursive: true, force: true });
  app.exit(code);
}
