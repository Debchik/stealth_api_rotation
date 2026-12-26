// npm run locales:build && node_modules/.bin/electron tests/smoke/panel-views.cjs [--capture]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, nativeTheme } = require('electron');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-panel-views-'));
process.env.ARTEMIO_DATA_DIR = data;
app.setPath('userData', data);
app.dock?.hide();
process.argv.push('--ui-fixture');

async function smoke() {
  const fixture = require('../../src/main/application.cjs').createApplication();
  fixture.ipc.registerHandlers();
  fixture.providers.state.codex = new EventEmitter();
  fixture.providers.usePreviewConnection();
  fixture.sessions.newSession();
  const session = fixture.sessions.active();
  Object.assign(fixture.recording.state, {
    listening: true, sessionRunning: true, captureStartedAt: Date.now(),
    audio: Object.assign(new EventEmitter(), { pending: new Map() }),
  });
  const errors = [];
  async function load(name, size) {
    const win = fixture.windows.state[name === 'panel' ? 'win' : 'dashboard'] = new BrowserWindow({
      ...size, frame: false, show: false, transparent: true,
      webPreferences: { ...fixture.environment.webPreferences, backgroundThrottling: false },
    });
    const web = win.webContents;
    web.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
    const run = script => web.executeJavaScript(script);
    const wait = async condition => {
      for (let i = 0; i < 80; i++) {
        if (await run(condition)) return;
        await delay(30);
      }
      throw new Error(condition + ' timed out. ' + errors.join('\n'));
    };
    const capture = async id => {
      if (!process.argv.includes('--capture')) return;
      await delay(310);
      const image = await web.capturePage(undefined, { stayHidden: true });
      fs.writeFileSync(path.join(__dirname, '../../.build/views-' + id + '.png'), image.toPNG());
    };
    await win.loadFile(path.join(fixture.environment.rendererDir, name, 'index.html'));
    await wait('!!state');
    await run('document.fonts.ready.then(() => true)');
    // Let Chromium handle real Tab, button and modal defaults without bringing
    // the test window to the front or registering system shortcuts.
    web.debugger.attach();
    await web.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    web.on('before-input-event', name === 'panel' ? fixture.shortcuts.runPanelShortcut : fixture.shortcuts.handleShortcutRecording);
    async function key(keyCode, selector, modifiers = []) {
      web.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      if (keyCode === 'Return') web.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
      web.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      if (selector) await wait(`document.activeElement.matches(${JSON.stringify(selector)})`);
    }
    return { win, web, run, wait, capture, key };
  }
  const { win, web, run, wait, capture, key } = await load('panel', fixture.panelLayout.initialSize());
  const dashboard = await load('dashboard', { width: 760, height: 560 });
  console.log('GPU compositing', app.getGPUFeatureStatus().gpu_compositing);
  const choose = (target, query) => target(`(() => {
    const field = document.querySelector('#command-palette input');
    field.value = ${JSON.stringify(query)};
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  for (const [locale, theme, search, draft, lines, answer] of [
    ['ru', 'dark', 'чат расшиф', 'Кто проверит сборку?', [
      'Согласуем дату выпуска?', 'Да, осталась последняя проверка.',
      'Что будем тестировать?', 'Вход и восстановление пароля.',
      'Когда будем готовы к запуску?', 'В пятницу, после тестов.',
    ], '**В пятницу**, если проверка пройдёт успешно.\n\nДо выпуска нужно проверить два сценария.\n\n1. Вход в аккаунт.\n2. Восстановление пароля.'],
    ['en', 'light', 'chat transcript', 'Who will test the build?', [
      'Can we set a release date?', 'Yes, we have one last check.',
      'What will we test?', 'Sign-in and password resets.',
      'When will we be ready to launch?', 'On Friday, after testing.',
    ], '**Friday**, if the tests pass.\n\nTwo things to check before release.\n\n1. Sign in to an account.\n2. Reset a password.'],
  ]) {
    nativeTheme.themeSource = theme;
    Object.assign(fixture.settings.state.preferences, { uiLocale: locale, theme });
    session.messages = [{ role: 'user', text: lines.at(-2) }, { role: 'assistant', state: 'completed', text: answer }];
    session.transcript = lines.map((text, i) => ({
      id: String(i), text, source: i % 2 ? 'Me' : 'Computer', at: 100 + i * 10,
    }));
    const snapshot = fixture.presentation.snapshot();
    dashboard.web.send('state', snapshot);
    web.send('state', snapshot);
    await wait("locale === '" + locale + "' && $('transcript-lines').childElementCount === " + lines.length);
    await dashboard.wait("locale === '" + locale + "'");
    await dashboard.run("$('dashboard-commands').click()");
    await dashboard.wait("document.activeElement === document.querySelector('#command-palette input')");
    await dashboard.capture('dashboard-' + locale);
    await choose(dashboard.run, locale === 'ru' ? 'оформление' : 'appearance');
    await dashboard.wait(`page === 'settings' && !document.querySelector('[data-settings-page="appearance"]').hidden`);
    await dashboard.run("showPage('start')");
    await run(`$('question').value = ${JSON.stringify(draft)}; $('question').focus()`);
    await key('F6', '#show-chat');
    await key('Right', '#show-tracker');
    await wait("currentView === 'tracker'");
    await key('Right', '#show-split');
    await key('Return');
    await wait("currentView === 'split'");
    await key('F6', '#messages > article:last-child');
    await key('Up', '#messages > article:first-child');
    await key('F6', '#transcript-lines > article[tabindex="0"]');
    await key('End', '#transcript-lines > article:last-child');
    await key('Home', '#transcript-lines > article:first-child');
    await key('F1', '#keyboard-help .keyboard-list');
    await capture('keyboard-' + locale);
    await key('F6', '#keyboard-help .keyboard-list');
    await key('Escape', '#transcript-lines > article:first-child');
    await key('F6', '#messages > article:first-child', ['shift']);
    await key('Escape', '#question');
    await key('K', '#command-palette input', [process.platform === 'darwin' ? 'meta' : 'control']);
    await web.insertText('keyboard first');
    await key('Return', '#keyboard-help .keyboard-list');
    await key('Escape', '#question');
    await key('F6', '.commandbar button', ['shift']);
    await key('F6', '#question');
    await key('Tab', '#send, #live-toggle, #show-session');
    await key('Tab', '#question', ['shift']);
    await run("showView('chat')");
    web.send('command', 'command-palette');
    await wait("$('command-palette').open");
    await capture('palette-' + locale);
    await choose(run, search);
    await wait("currentView === 'split' && $('teleprompter').hidden");
    assert.equal(await run("$('question').value"), draft);
    assert.equal(await run("$('transcript').scrollHeight > $('transcript').clientHeight"), true);
    assert.equal(await run("$('transcript').getBoundingClientRect().right <= $('content').getBoundingClientRect().left"), true);
    await capture('split-' + locale);
    await run("$('zen-toggle').click()");
    await wait("!document.querySelector('footer').offsetHeight && $('listen').offsetHeight > 0 && $('privacy-toggle').offsetHeight > 0");
    await capture('focus-' + locale);
    assert.equal(await run("$('hide-windows').getBoundingClientRect().right <= document.querySelector('.toolbar').getBoundingClientRect().left"), true);
    await run("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}))");
    await wait("!document.body.classList.contains('zen')");
    web.send('navigate', 'chat');
    await delay(30);
    assert.equal(await run('currentView'), 'split');
    web.send('command', 'find-chat');
    await wait("!$('chat-search').hidden");
    assert.equal(await run('currentView'), 'split');
    await run("$('chat-search-close').click(); $('show-session').click()");
    await wait("!$('transcript').hidden && $('content').hidden && $('notes').offsetHeight > 0 && $('transcript').scrollTop === 0");
    await capture('session-' + locale);
    await run("$('show-chat').click()");
    await capture('chat-' + locale);
    win.setSize(930, 540);
    await wait('innerWidth === 930');
    await run("$('show-split').click()");
    await capture('wide-' + locale);
    await run("$('compact-toggle').click()");
    await wait("document.body.classList.contains('compact') && innerHeight === 180");
    assert.equal(win.getBounds().width, 930);
    await run("$('compact-toggle').click()");
    await wait("!document.body.classList.contains('compact')");
    await run("$('show-chat').click()");
    win.setSize(690, 500);
    await wait('innerWidth === 690');
    console.log(locale, 'palette, split, focus, session, resize and compact passed');
  }
  await dashboard.run("$('dashboard-commands').focus()");
  await dashboard.key('F6', '[data-page="start"]');
  await dashboard.key('Up', '[data-page="settings"]');
  await dashboard.key('Return', '[data-settings="general"]');
  await dashboard.key('End', '[data-settings="guide"]');
  await dashboard.key('Left', '[data-settings="shortcuts"]');
  await dashboard.key('Return');
  await dashboard.key('F6', '[data-keyboard-help]');
  await dashboard.key('Return', '#keyboard-help .keyboard-list');
  await dashboard.key('Escape', '[data-keyboard-help]');
  console.log('Keyboard navigation passed in panel and Dashboard');
  assert.deepEqual(errors, []);
}

app.whenReady().then(smoke).then(() => finish(0), error => {
  console.error(error);
  finish(1);
});

function finish(code) {
  fs.rmSync(data, { recursive: true, force: true });
  app.exit(code);
}
