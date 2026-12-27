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
    async function pressDropdown(selector) {
      const target = `document.querySelector(${JSON.stringify(selector)})`;
      const size = () => run(`(() => {
        const element = ${target};
        for (const animation of element.getAnimations()) animation.finish();
        const { width, height } = element.getBoundingClientRect();
        return [width, height];
      })()`);
      await run(`${target}.focus()`);
      const before = await size();
      web.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
      await wait(`${target}.matches(':active')`);
      assert.deepEqual(await size(), before, selector + ' resized on press');
      web.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
    }
    return { win, web, run, wait, capture, key, pressDropdown };
  }
  const { win, web, run, wait, capture, key, pressDropdown } = await load('panel', fixture.panelLayout.initialSize());
  const nativeTools = path.join(__dirname, '../../.build/ArtemioWindowFocus.node');
  const nativeResize = process.platform === 'darwin' && fs.existsSync(nativeTools);
  if (nativeResize) {
    const { bindPanelResize } = require('../../src/main/windows/panel-layout.cjs');
    bindPanelResize(win, require(nativeTools).setPanelFooter, () => true);
  }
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
    await dashboard.pressDropdown('#dashboard-commands');
    await dashboard.wait("document.activeElement === document.querySelector('#command-palette input')");
    await dashboard.capture('dashboard-' + locale);
    await choose(dashboard.run, locale === 'ru' ? 'оформление' : 'appearance');
    await dashboard.wait(`page === 'settings' && !document.querySelector('[data-settings-page="appearance"]').hidden`);
    const onAccent = await dashboard.run("getComputedStyle(document.querySelector('button.primary')).color");
    if (!nativeTheme.inForcedColorsMode) {
      const marks = await dashboard.run(`[
        getComputedStyle(document.querySelector('.theme-choice input:checked'), '::after').backgroundColor,
        getComputedStyle(document.querySelector('input[type=checkbox]:not([role=switch]):checked'), '::before').backgroundColor,
        getComputedStyle(document.querySelector('input[role=switch]:checked'), '::after').backgroundColor,
      ]`);
      assert.deepEqual(marks, [onAccent, onAccent, onAccent]);
      await pressDropdown('#quick-toggle');
      await wait("!$('quick-settings').hidden && $('quick-on-top').checked");
      assert.ok(await run(`(() => {
        const menu = $('quick-settings');
        const animations = menu.getAnimations();
        for (const animation of animations) animation.currentTime = 0;
        const start = menu.getBoundingClientRect();
        for (const animation of animations) animation.finish();
        const end = menu.getBoundingClientRect();
        return start.width === end.width && start.height === end.height;
      })()`), 'Quick settings resized while opening');
      await pressDropdown('#context-displays > summary');
      await wait("$('context-displays').open");
      await run("$('context-displays').open = false");
      assert.equal(await run("getComputedStyle($('quick-on-top'), '::after').backgroundColor"), onAccent);
      await run("$('quick-close').click()");
    }
    await dashboard.run("showPage('history')");
    if (locale === 'ru') {
      await dashboard.wait("$('usage-data').textContent !== t('Loading')");
      await dashboard.run("$('usage-summary').textContent = 'За 30 дней · ≈1 234 567 890 123 токена · ≈12 345 678,9012 $'");
    }
    const usageHeading = () => dashboard.run(`(() => {
      const card = $('history-usage');
      const summary = card.querySelector('summary');
      const outer = card.getBoundingClientRect();
      const inner = summary.getBoundingClientRect();
      return [inner.left - outer.left, inner.top - outer.top, outer.right - inner.right, inner.height];
    })()`);
    const closed = await usageHeading();
    assert.ok(closed.slice(0, 3).every(gap => gap >= 0), 'Usage heading extends outside its card');
    await dashboard.pressDropdown('#history-usage > summary');
    await dashboard.wait("$('history-usage').open");
    assert.deepEqual(await usageHeading(), closed);
    await dashboard.run("$('history-usage').open = false; showPage('start')");
    await dashboard.run("document.querySelector('.sidebar button.selected').focus()");
    dashboard.web.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
    await dashboard.wait("document.activeElement.matches('.sidebar button.selected:active')");
    assert.equal(await dashboard.run("getComputedStyle(document.activeElement.querySelector('span')).color"), onAccent);
    assert.equal(await dashboard.run("getComputedStyle(document.activeElement.querySelector('path')).stroke"), onAccent);
    dashboard.web.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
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
    if (locale === 'ru') {
      await run(`
        window.maskState = { waylandMask: true, clickThrough: true, preferences: { interactiveButtons: true } };
        window.measureMask = window.createPanelMask(() => window.maskState, rects => { window.maskResult = rects; });
        window.measureMask();
      `);
      await wait("window.maskResult?.length > 0");
      assert.ok(await run("window.maskResult.every(([x,y,w,h]) => x >= 0 && y >= 0 && w > 0 && h > 0 && x+w <= innerWidth && y+h <= innerHeight)"));
      await run("window.maskState.requestPreview = true; window.measureMask()");
      await wait("!window.maskResult.length");
      await run("window.maskState = undefined");
    }
    win.setSize(930, 540);
    await wait('innerWidth === 930');
    const panel = win.getBounds();
    const bottomControls = () => run(`['more-toggle', 'model-toggle', 'privacy-toggle', 'connection-button'].map(id => {
      const { top, bottom } = $(id).getBoundingClientRect();
      return [id, innerHeight - top, innerHeight - bottom];
    })`);
    const offsets = await bottomControls();
    const pinned = "document.body.classList.contains('pinned-footer')";
    if (nativeResize) {
      win.emit('will-resize', { preventDefault() {} }, { ...panel, height: 539 });
      await wait(pinned);
    }
    for (const height of [360, 359, 310, 540]) {
      win.setBounds({ ...panel, y: panel.y + panel.height - height, height });
      await wait('innerHeight === ' + height);
      assert.deepEqual(await bottomControls(), offsets, 'dragging the top edge to height ' + height);
    }
    if (nativeResize) {
      win.emit('resized');
      await wait('!' + pinned);
      assert.equal(await run("getComputedStyle(document.querySelector('.toolbar')).opacity"), '1');
    }
    await run("$('show-split').click()");
    await capture('wide-' + locale);
    await run("$('compact-toggle').click()");
    await wait("document.body.classList.contains('compact') && innerHeight === 180");
    assert.equal(win.getBounds().width, 930);
    assert.deepEqual(await bottomControls(), offsets);
    await run("$('compact-toggle').click()");
    await wait("!document.body.classList.contains('compact')");
    await run("$('show-chat').click()");
    for (const width of [360, 480, 600]) {
      win.setSize(width, 540);
      await wait('innerWidth === ' + width);
      await run("$('show-split').click()");
      await wait("currentView === 'split'");
      const bounds = await run(`['transcript','content','session-toggle','hide-windows','more-toggle','privacy-toggle'].map(id => {
        const { x, y, right, bottom } = $(id).getBoundingClientRect();
        return { id, x, y, right, bottom };
      })`);
      assert.ok(bounds.every(rect => rect.x >= 0 && rect.right <= width && rect.bottom <= 540), JSON.stringify(bounds));
      assert.ok(width < 590 ? bounds[0].bottom <= bounds[1].y : bounds[0].right <= bounds[1].x);
      assert.ok(await run("!document.querySelector('.quick-strip').offsetHeight || $('content').getBoundingClientRect().bottom <= document.querySelector('.quick-strip').getBoundingClientRect().top"));
      await capture('narrow-' + width + '-' + locale);
      await run("$('show-chat').click()");
    }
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

  await dashboard.run("showPage('appearance'); $('palette-christmas').click()");
  await wait("document.documentElement.dataset.palette === 'christmas'");
  if (!nativeTheme.inForcedColorsMode) {
    const motion = value => web.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value }],
    });
    const duration = () => run("parseFloat(getComputedStyle(document.querySelector('.christmas-lights i')).animationDuration)");
    await motion('no-preference');
    await run("$('question').blur()");
    const idle = await duration();
    assert.ok(await run(`[...document.querySelectorAll('.christmas-lights i')].some(lamp =>
      lamp.offsetWidth && getComputedStyle(lamp).pointerEvents === 'none' &&
      getComputedStyle(lamp).animationDelay !== getComputedStyle(document.querySelector('.christmas-lights i')).animationDelay)`));
    await run("$('question').focus()");
    assert.ok(await duration() < idle);
    await motion('reduce');
    assert.equal(await duration(), 0);
    assert.equal(await run("getComputedStyle(document.querySelector('.snowfall'), '::before').animationName"), 'none');
  }
  await dashboard.run("$('palette-dark').click()");
  await wait("!document.documentElement.dataset.palette");
  assert.ok(await run("[...document.querySelectorAll('.snowfall, .christmas-lights')].every(el => !el.offsetWidth)"));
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
