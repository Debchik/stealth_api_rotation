// npm run locales:build && node_modules/.bin/electron tests/smoke/notepad.cjs [--capture]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, dialog, nativeTheme } = require('electron');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-notepad-'));
const data = path.join(root, 'profile');
fs.mkdirSync(data);
app.setPath('userData', data);
process.env.ARTEMIO_DATA_DIR = data;
process.argv.push('--ui-fixture');
app.dock?.hide();
const errors = [];
app.on('browser-window-created', (_, window) => {
  let visible = false;
  window.isVisible = () => visible;
  window.show = window.showInactive = () => { visible = true; };
  window.hide = () => { visible = false; };
  window.focus = () => {};
  window.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
});

async function wait(condition, message, timeout = 3600) {
  for (let i = 0; i < timeout; i += 30) {
    if (await condition()) return;
    await delay(30);
  }
  throw new Error(message + ' timed out. ' + errors.join('\n'));
}

async function capture(window, name) {
  if (!process.argv.includes('--capture')) return;
  await delay(300);
  const image = await window.webContents.capturePage(undefined, { stayHidden: true });
  fs.writeFileSync(path.join(__dirname, '../../.build/notepad-' + name + '.png'), image.toPNG());
}

async function smoke() {
  const fixture = require('../../src/main/application.cjs').createApplication();
  fixture.ipc.registerHandlers();
  fixture.providers.state.codex = new EventEmitter();
  fixture.providers.usePreviewConnection();
  fixture.sessions.newSession();
  const session = fixture.sessions.active();
  Object.assign(session, { draft: 'My question', notes: 'Generated notes' });
  const preferences = fixture.settings.state.preferences;
  Object.assign(preferences, { uiLocale: 'ru', theme: 'dark', contentProtection: true, noFocusWhenPrivate: true });
  nativeTheme.themeSource = 'dark';
  Object.assign(fixture.recording.state, {
    listening: true, sessionRunning: true,
    audio: Object.assign(new EventEmitter(), { pending: new Map(), async stop() {} }),
  });
  const webPreferences = { ...fixture.environment.webPreferences, backgroundThrottling: false };
  const win = fixture.windows.state.win = new BrowserWindow({
    ...fixture.panelLayout.initialSize(), frame: false, show: false, transparent: true, webPreferences,
  });
  win.show();
  const panel = script => win.webContents.executeJavaScript(script);
  const notesWindow = () => fixture.windows.state.detachedTabs.get('notepad')?.window;
  const editor = script => notesWindow().webContents.executeJavaScript(script);
  const escape = () => {
    const web = notesWindow().webContents;
    web.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    web.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  };
  await win.loadFile(path.join(fixture.environment.rendererDir, 'panel/index.html'));
  await wait(() => panel("!!state && $('question').value === 'My question'"), 'panel');
  const toggle = fixture.windows.detached.toggleNotepad;
  const visible = () => fixture.presentation.snapshot().detachedViews.includes('notepad');
  assert.ok(await panel("$('open-notepad').title.endsWith('–M')"));
  win.hide();
  fixture.attachments.state.capturing = true;
  assert.equal(await toggle(), false);
  assert.equal(notesWindow(), undefined);
  fixture.attachments.state.capturing = false;
  const opening = toggle();
  await toggle();
  await opening;
  assert.ok(!notesWindow().isVisible() && !visible());
  await toggle();
  assert.ok(notesWindow().isVisible());
  assert.ok(visible());
  assert.ok(!win.isVisible());
  await toggle();
  win.show();
  await panel("$('open-notepad').click()");
  await wait(() => notesWindow()?.isVisible(), 'notepad');
  await wait(() => editor("!!document.querySelector('textarea')"), 'textarea');
  const first = notesWindow();
  assert.ok(first.isFocusable());
  if (process.platform !== 'linux') assert.ok(first.isContentProtected());
  assert.equal(await editor("typeof window.artemio"), 'undefined');
  assert.equal(session.noteFiles, undefined);
  const write = (target, text, event = 'input') => editor(`(() => {
    const field = ${target};
    field.value = ${JSON.stringify(text)};
    field.dispatchEvent(new Event('${event}'));
  })()`);
  const markdown = '## Решения\n\n- [ ] Сверить сроки\n- [x] Согласовать макет\n';
  const plain = 'Спросить про бюджет <b>текст</b>';
  await write("$('name')", 'Вопросы');
  await write("active.editor", plain);
  await editor("$('new').click()");
  await write("$('name')", 'План');
  await write("$('format')", 'md', 'change');
  await write('active.editor', markdown);
  await wait(() => editor("$('status').textContent === 'Сохранено'"), 'autosave');
  assert.deepEqual(session.noteFiles, [
    { name: 'Вопросы', format: 'txt', text: plain }, { name: 'План', format: 'md', text: markdown },
  ]);
  assert.equal(session.notes, 'Generated notes');
  await capture(first, 'ru');
  await editor("active.editor.setSelectionRange(3, 10); $('name').focus()");
  escape();
  await wait(() => !first.isVisible(), 'Escape in title');
  assert.ok(!first.isVisible() && !visible());
  assert.ok(fixture.recording.state.listening);
  const restoreHidden = fixture.windows.detached.hideForCapture();
  restoreHidden();
  assert.ok(!first.isVisible());
  await toggle();
  await wait(() => editor("document.activeElement === active.editor"), 'resume typing');
  assert.equal(notesWindow(), first);
  assert.deepEqual(await editor("[active.name, active.editor.selectionStart, active.editor.selectionEnd]"), ['План', 3, 10]);
  await editor("$('preview-toggle').click()");
  assert.equal(await editor("document.querySelector('#preview h2').textContent"), 'Решения');
  await editor("$('preview-toggle').click(); active.editor.setSelectionRange(3,10); document.querySelector('[data-style=bold]').click()");
  assert.ok(await editor("active.text.startsWith('## **Решения**')"));
  await editor("$('undo').click()");
  assert.equal(await editor('active.text'), markdown);
  await capture(win, 'panel');
  for (const locale of ['ru', 'en', 'fr', 'es', 'pt', 'it', 'de']) {
    await panel(`render({ ...state, preferences: { ...state.preferences, uiLocale: '${locale}' } })`);
    assert.ok(await panel("$('view-nav').scrollWidth <= $('view-nav').clientWidth"), locale);
  }
  await panel("showView('split'); $('open-notepad').click()");
  assert.equal(notesWindow(), first);
  assert.equal(await panel("$('question').value"), 'My question');
  assert.ok(fixture.recording.state.listening);
  await editor("tabs.firstElementChild.click(); active.editor.setSelectionRange(3, 5)");
  session.transcript.push({ id: 'one', at: 100, source: 'Computer', text: 'new speech' });
  Object.assign(preferences, { uiLocale: 'en', theme: 'light', contentProtection: false });
  fixture.windows.applyTheme();
  fixture.windows.applyPrivacy();
  fixture.presentation.update();
  await wait(() => editor("document.documentElement.lang === 'en'"), 'language change');
  if (process.platform !== 'linux') assert.ok(first.isContentProtected());
  assert.equal(await editor("active.editor.selectionStart"), 3);
  assert.equal(await editor("active.editor.value"), plain);
  await capture(first, 'en');
  const restore = fixture.windows.detached.hideForCapture();
  assert.ok(!first.isVisible());
  restore();
  assert.ok(first.isVisible());
  const exportFile = async (name, text) => {
    const target = path.join(root, name);
    dialog.showSaveDialog = async (owner, options) => {
      assert.equal(owner, notesWindow());
      assert.equal(options.defaultPath, name);
      return { filePath: target };
    };
    await editor("$('export').click()");
    await wait(() => fs.existsSync(target), 'export ' + name);
    assert.equal(fs.readFileSync(target, 'utf8'), text);
  };
  await exportFile('Вопросы.txt', plain);
  assert.equal(session.noteIndex, 0);
  first.close();
  await wait(() => !notesWindow(), 'close');
  const dashboard = fixture.windows.state.dashboard = new BrowserWindow({ width: 920, height: 670, show: false, webPreferences });
  const history = script => dashboard.webContents.executeJavaScript(script);
  await dashboard.loadFile(path.join(fixture.environment.rendererDir, 'dashboard/index.html'));
  dashboard.show();
  await wait(() => history('!!state'), 'dashboard');
  await history("showPage('history'); $('history-search').value = 'сверить'; $('history-search').oninput()");
  await wait(() => history("!!document.querySelector('[data-history-notes]')"), 'history');
  await capture(dashboard, 'history');
  await history("document.querySelector('[data-history-notes]').click()");
  await wait(() => notesWindow()?.isVisible(), 'history reopen');
  await wait(() => editor('active?.format === "md"'), 'search result');
  assert.equal(await editor('active.editor.value'), markdown);
  await exportFile('План.md', markdown);
  await editor("$('delete').click()");
  escape();
  await wait(() => editor("!confirmDelete.open"), 'Escape cancels delete');
  assert.ok(notesWindow().isVisible());
  assert.equal(session.noteFiles.length, 2);
  await editor("$('delete').click(); $('remove').click()");
  await wait(() => session.noteFiles.length === 1, 'delete');
  assert.equal(await editor('active.editor.value'), plain);
  const second = notesWindow();
  second.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'N', modifiers: [process.platform === 'darwin' ? 'meta' : 'control'] });
  await wait(() => session.noteFiles.length === 2, 'new note shortcut');
  assert.equal(await editor("document.activeElement === active.editor"), true);
  const body = 'План встречи\n\nУточнить сроки\nОбсудить сроки\nОтправить макет';
  await write("$('name')", 'Встреча');
  await write('active.editor', body);
  await editor("active.editor.setSelectionRange(0,12); document.querySelector('[data-style=bold]').click()");
  assert.equal(await editor('active.format'), 'rtf');
  assert.equal(await editor("active.rich.root.querySelector('strong')?.textContent"), 'План встречи');
  // Exercise the real clipboard handler without writing to the system clipboard.
  const copied = await editor(`(() => {
    const rich = active.rich;
    const original = rich.getSemanticHTML;
    const data = new DataTransfer();
    try {
      rich.getSemanticHTML = () => '<strong data-private="discard">План встречи</strong><aside></aside>';
      rich.setSelection(0, 12);
      rich.root.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, cancelable: true }));
      return [data.getData('text/plain'), data.getData('text/html')];
    } finally { rich.getSemanticHTML = original; }
  })()`);
  assert.deepEqual(copied, ['План встречи', '<strong>План встречи</strong>']);
  await write("$('size')", '20pt', 'change');
  await write("$('font')", 'Georgia', 'change');
  await editor("$('color').click(); $('palette').children[6].click()");
  await editor("active.rich.setSelection(14,active.text.length-14); document.querySelector('[data-style=unchecked]').click()");
  await editor("active.rich.setSelection(active.text.length,0)");
  await wait(() => editor("statusKey === 'Saved'"), 'styled text saved');
  assert.equal(session.noteFiles[1].text, body);
  const heading = { start: 0, end: 12, size: '20pt', font: 'Georgia', color: '#3379df', bold: true };
  assert.deepEqual(session.noteFiles[1].styles[0], heading);
  assert.equal(await editor("active.rich.root.querySelectorAll('li[data-list=unchecked]').length"), 3);
  const toggleTask = () => editor("active.rich.root.querySelector('li .ql-ui').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))");
  await toggleTask();
  await wait(() => session.noteFiles[1].styles.some(style => style.list === 'checked'), 'check task');
  preferences.uiLocale = 'ru';
  fixture.presentation.update();
  await wait(() => editor("document.documentElement.lang === 'ru' && statusKey === 'Saved'"), 'translated editor');
  await capture(second, 'rich');
  await toggleTask();
  await wait(() => !session.noteFiles[1].styles.some(style => style.list === 'checked'), 'uncheck task');
  await editor("search.open(true)");
  await write("$('query')", 'сроки');
  await write("$('replacement')", 'дату');
  assert.equal(await editor("$('matches').textContent"), '1 / 2');
  await editor("$('next').click()");
  assert.equal(await editor('active.rich.getSelection().index'), body.indexOf('сроки'));
  await editor("$('next').click()");
  assert.equal(await editor('active.rich.getSelection().index'), body.lastIndexOf('сроки'));
  await editor("$('previous').click()");
  assert.equal(await editor('active.rich.getSelection().index'), body.indexOf('сроки'));
  await editor("$('replace-all').click()");
  assert.equal(await editor('active.text'), body.replaceAll('сроки', 'дату'));
  await editor("$('undo').click(); search.close()");
  assert.equal(await editor('active.text'), body);
  assert.deepEqual(await editor('active.styles[0]'), heading);
  await write("$('format')", 'txt', 'change');
  assert.ok(await editor("confirmDelete.open && active.format === 'rtf'"));
  await editor("$('cancel').click()");
  const rtf = path.join(root, 'Встреча.rtf');
  dialog.showSaveDialog = async (owner, options) => {
    assert.equal(options.defaultPath, 'Встреча.rtf');
    return { filePath: rtf };
  };
  await editor("$('export').click()");
  await wait(() => fs.existsSync(rtf), 'RTF export');
  assert.ok(fs.readFileSync(rtf, 'ascii').startsWith('{\\rtf1'));
  if (process.platform === 'darwin') {
    const text = execFileSync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', rtf], { encoding: 'utf8' });
    assert.ok(text.includes('☐\tОбсудить сроки'), text);
    await editor(`openFiles([new File([${JSON.stringify(fs.readFileSync(rtf, 'ascii'))}], 'Reopened.rtf')])`);
    assert.equal(await editor('active.name'), 'Reopened');
    assert.deepEqual(await editor('active.styles[0]'), heading);
    assert.equal(await editor('active.text'), body);
    assert.equal(await editor("active.rich.root.querySelectorAll('li[data-list=unchecked]').length"), 3);
  }
  await editor("openFiles([new File(['one ONE'], 'Imported.txt')])");
  await editor("search.open(true)");
  await write("$('query')", 'one');
  await write("$('replacement')", '$1');
  await editor("$('replace-all').click()");
  assert.equal(await editor("active.text"), '$1 $1');
  await editor("search.close(); $('duplicate').click()");
  assert.equal(await editor("active.text"), '$1 $1');
  await write('active.editor', 'line\n'.repeat(160));
  await editor("active.editor.setSelectionRange(300,300); active.editor.scrollTop = 1290");
  await toggle();
  await toggle();
  await wait(() => editor("document.activeElement === active.editor && active.editor.scrollTop === 1290"), 'restore scroll');
  await editor("document.execCommand('insertText', false, 'Here')");
  assert.equal(await editor('active.text.indexOf("Here")'), 300);
  await write("$('format')", 'md', 'change');
  await editor("active.editor.scrollTop = 1180; $('preview-toggle').click()");
  await toggle();
  await toggle();
  await wait(() => editor("document.activeElement === active.editor && $('preview').hidden"), 'resume from Markdown preview');
  assert.deepEqual(await editor('[active.editor.selectionStart, active.editor.scrollTop]'), [304, 1180]);
  await write("$('format')", 'txt', 'change');
  await editor("$('new').click(); active.editor.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ctrlKey: true, code: 'KeyB' }))");
  assert.equal(await editor("active.format"), 'rtf');
  await editor("document.execCommand('insertText', false, 'Итог')");
  await wait(() => editor("active.text === 'Итог'"), 'typing after applying bold');
  assert.deepEqual(await editor("active.styles[0]"), { start: 0, end: 4, bold: true });
  await editor("$('align').click(); document.querySelector('[data-align=center]').click()");
  assert.equal(await editor("active.styles.at(-1)?.align"), 'center');
  await editor("active.rich.setSelection(2, 0); $('name').focus()");
  escape();
  await wait(() => !second.isVisible(), 'hide rich document');
  await toggle();
  await wait(() => editor("active.rich.hasFocus() && active.rich.getSelection().index === 2"), 'rich caret');
  await editor("document.execCommand('insertText', false, 'X')");
  await wait(() => editor("active.text === 'ИтXог'"), 'resume rich text in place');
  await editor("document.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, altKey: true, code: 'KeyF' }))");
  assert.ok(await editor("!$('search').hidden && !$('replace-row').hidden && document.activeElement === $('query')"));
  await editor("search.close()");
  await editor("tabs.children[1].click()");
  second.close();
  await wait(() => !notesWindow(), 'close rich document');
  await panel("$('open-notepad').click()");
  await wait(() => notesWindow()?.isVisible(), 'reopen rich document');
  await wait(() => editor("active?.rich?.root.querySelector('strong')?.textContent === 'План встречи'"), 'formatting restored');
  assert.deepEqual(await editor('active.styles[0]'), heading);
  const last = notesWindow();
  last.setSize(320, 320);
  await wait(() => editor("innerWidth === 320"), 'narrow layout');
  await editor("search.open(true)");
  await capture(last, 'small');
  assert.ok(await editor("document.body.scrollWidth <= innerWidth && document.querySelector('main').clientHeight >= 55"));
  escape();
  await wait(() => editor("$('search').hidden"), 'close search first');
  assert.ok(last.isVisible());
  await editor("$('more').click()");
  await capture(last, 'actions');
  assert.equal(await editor("$('wrap').getBoundingClientRect().height"), 0);
  assert.ok(await editor("$('actions').matches(':popover-open') && $('actions').getBoundingClientRect().right <= innerWidth"));
  escape();
  await wait(() => editor("!$('actions').matches(':popover-open')"), 'dismiss the menu first');
  assert.ok(last.isVisible());
  await editor("$('more').click(); $('focus').click()");
  assert.equal(await editor("$('tools').getBoundingClientRect().height"), 0);
  escape();
  await wait(() => !last.isVisible(), 'hide in focus mode');
  assert.ok(!last.isVisible());
  fixture.sessions.newSession();
  fixture.presentation.update();
  await wait(() => last.isDestroyed(), 'chat change');
  assert.equal(fixture.sessions.active().noteFiles, undefined);
  await require('./note-canvas.cjs')({ fixture, editor, toggle, write, wait, notesWindow, capture, root, escape });
  assert.ok(await fixture.persistence.flush());
  await fixture.persistence.closeHistory();
  assert.deepEqual(errors, []);
  console.log('PASS: personal notes, recording, capture, history, file export and chat boundaries');
}

app.whenReady().then(smoke).then(() => finish(0), error => {
  console.error(error, errors);
  finish(1);
});

function finish(code) {
  fs.rmSync(root, { recursive: true, force: true });
  app.exit(code);
}
