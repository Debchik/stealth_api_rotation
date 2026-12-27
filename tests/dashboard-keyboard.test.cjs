const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const scenario = require('./helpers/app-scenario.cjs');

function dashboard(t) {
  const index = require.resolve('../src/renderer/dashboard/index.html');
  const { window, document } = parseHTML(fs.readFileSync(index, 'utf8'));
  const state = scenario().snapshot();
  let active, render, navigate;
  const actions = [];
  window.artemio = {
    snapshot: async () => ({}), onShortcutModifiers() {},
    onState(fn) { render = fn; }, onNavigate(fn) { navigate = fn; },
    async action(name, payload) {
      actions.push([name, payload]);
      return { ok: true, value: name === 'sources' ? { microphones: [] } : [] };
    },
  };
  // LinkeDOM doesn't track focus or implement text selection.
  Object.defineProperty(document, 'activeElement', { get: () => active?.isConnected ? active : document.body });
  t.mock.method(window.HTMLElement.prototype, 'focus', function () {
    if (!this.disabled && !this.closest('[hidden]')) active = this;
  });
  for (const search of document.querySelectorAll('input[type=search]')) search.select = () => {};
  for (const form of document.querySelectorAll('form')) {
    form.requestSubmit = () => form.onsubmit({ preventDefault() {} });
  }
  const context = vm.createContext({
    window, document, console, setTimeout, clearTimeout,
    ArtemioI18n: require('../src/shared/i18n.js'), ArtemioThemes: require('../src/shared/themes.js'),
    ArtemioAnswerVoice: require('../src/shared/answer-voice.js'),
  });
  for (const script of document.querySelectorAll('script[src]')) {
    const file = script.getAttribute('src');
    if (file.startsWith('../../')) continue;
    const filename = require.resolve('../src/renderer/dashboard/' + file);
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  }
  function key(key, flags) {
    const event = Object.assign(new window.Event('keydown', { bubbles: true, cancelable: true }), { key, ...flags });
    document.activeElement.dispatchEvent(event);
    return event.defaultPrevented;
  }
  render(state);
  return { window, document, key, state, actions, navigate, render: () => render(state),
    get: id => document.getElementById(id), active: () => document.activeElement };
}

test('F6 and arrow keys reach Dashboard pages, settings and shortcut rows without activating them', t => {
  const { window, key, active, get, render, state } = dashboard(t);
  get('dashboard-commands').focus();
  key('F6');
  assert.equal(active().dataset.page, 'start');
  key('ArrowUp');
  assert.equal(active().dataset.page, 'settings');
  assert.equal(get('page-settings').hidden, true);
  active().dispatchEvent(Object.assign(new window.Event('click', { bubbles: true }), { detail: 0 }));
  assert.equal(active().dataset.settings, 'general');
  key('End');
  key('ArrowLeft');
  assert.equal(active().dataset.settings, 'shortcuts');
  active().click();
  key('F6');
  assert.ok(active().hasAttribute('data-keyboard-help'));
  key('F6', { shiftKey: true });
  assert.equal(active().dataset.settings, 'shortcuts');
  const fields = get('shortcut-fields').querySelectorAll('button');
  fields[0].focus();
  key('End');
  assert.ok(active() === fields.at(-1));
  const shortcut = active().dataset.shortcut;
  state.preferences.shortcuts[shortcut] = 'Control+Alt+9';
  render();
  assert.equal(active().dataset.shortcut, shortcut);
  assert.equal(active().dataset.accelerator, 'Control+Alt+9');
  window.artemio.recordShortcut = () => new Promise(() => {});
  active().click();
  for (const name of ['ArrowUp', 'Home', 'F6', 'F1']) assert.equal(key(name), false);
  assert.equal(active().dataset.shortcut, shortcut);
});

test('History search, rows and selection checkboxes keep keyboard focus through updates', t => {
  const { state, navigate, key, get, active, render } = dashboard(t);
  state.sessions = ['one', 'two', 'three'].map(id => ({ id, title: id, createdAt: 1 }));
  navigate('history');
  assert.equal(active().id, 'history-search');
  for (const flag of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'isComposing']) {
    assert.equal(key('ArrowDown', { [flag]: true }), false);
  }
  key('ArrowDown');
  key('ArrowDown');
  assert.equal(active().dataset.session, 'two');
  state.sessions.reverse();
  state.sessions[1].title = 'Changed';
  render();
  assert.equal(active().dataset.session, 'two');
  key('Home');
  assert.equal(active().dataset.session, 'three');
  key('Escape');
  assert.equal(active().id, 'history-search');
  get('history-edit').click();
  key('ArrowUp');
  assert.equal(active().dataset.historySelect, 'one');
  key('Home');
  assert.equal(active().dataset.historySelect, 'three');
  assert.equal(get('history-delete').disabled, true);
  assert.ok(key('а', { code: 'KeyF', ctrlKey: true }));
  assert.equal(active().id, 'history-search');
});

test('Find uses the current page and leaves dialogs, custom palette keys and onboarding alone', t => {
  const { state, navigate, key, get, active, render } = dashboard(t);
  state.connected = true;
  state.connecting = false;
  render();
  const find = () => key('f', { metaKey: true });
  assert.ok(find());
  assert.ok(get('provider-chats').open);
  assert.equal(active().id, 'provider-chat-search');
  navigate('appearance');
  assert.ok(find());
  assert.equal(active().id, 'theme-search');
  key('ArrowDown');
  assert.equal(active().type, 'radio');
  key('Escape');
  assert.equal(active().id, 'theme-search');
  navigate('general');
  assert.ok(find());
  assert.equal(active().id, 'settings-search');
  assert.equal(get('settings-popover').hidden, false);
  key('Escape');
  assert.equal(get('settings-popover').hidden, true);
  navigate('history');
  get('transfer-dialog').setAttribute('open', '');
  assert.equal(find(), false);
  get('transfer-dialog').removeAttribute('open');
  state.preferences.shortcuts.commandPalette = 'CommandOrControl+F';
  assert.equal(find(), false);
  state.preferences.shortcuts.commandPalette = '';
  state.permissionsOnboarding = true;
  render();
  assert.equal(find(), false);
  assert.equal(active().id, 'permissions-title');
});

test('the localized command palette opens a materials editor and Escape restores its launcher', async t => {
  const { get, state, render, active, key } = dashboard(t);
  state.preferences.uiLocale = 'ru';
  render();
  const palette = get('command-palette');
  palette.showModal = () => { palette.open = true; };
  palette.close = () => { palette.open = false; };
  get('dashboard-commands').click();
  const input = palette.querySelector('input');
  input.value = 'вставить текст';
  input.oninput();
  key('Enter');
  assert.equal(active().id, 'text-name');
  assert.equal(key('Escape', { isComposing: true }), false);
  key('Escape');
  await new Promise(setImmediate);
  assert.ok(get('text-editor').hidden);
  assert.equal(active().id, 'add-text');
});

test('Escape flushes material edits, keeps invalid drafts and returns to the original button', async t => {
  const { get, window, navigate, state, active, key } = dashboard(t);
  navigate('materials');
  window.artemio.action = async (name, payload) => {
    assert.equal(name, 'save-material-profile');
    state.materialProfiles.push({ id: 'course', name: payload.name });
    return { ok: true, value: { ...state, createdMaterialProfileId: 'course' } };
  };
  get('new-material-profile').click();
  assert.equal(active().id, 'material-profile-name');
  active().value = 'Course';
  active().oninput();
  key('Escape');
  await new Promise(setImmediate);
  assert.ok(get('material-profile-editor').hidden);
  assert.equal(active().id, 'new-material-profile');
  get('rename-material-profile').click();
  key('Escape');
  assert.equal(active().id, 'rename-material-profile');

  get('add-memory').click();
  get('profile-memory-name').value = 'A title without content';
  get('profile-memory-name').oninput();
  key('Escape');
  await new Promise(setImmediate);
  assert.equal(get('profile-memory-editor').hidden, false);
  assert.equal(get('profile-memory-discard').hidden, false);
  assert.equal(get('profile-memory-name').value, 'A title without content');
  get('profile-memory-discard').click();
  assert.equal(active().id, 'add-memory');
});

test('theme import arrows skip existing themes and stay inside the dialog', t => {
  const { get, key, active } = dashboard(t);
  get('theme-transfer').setAttribute('open', '');
  const options = get('theme-transfer-options');
  options.innerHTML = '<input type="checkbox"><input type="checkbox" disabled><input type="checkbox">';
  const [first, , last] = options.children;
  first.focus();
  assert.ok(key('ArrowDown'));
  assert.ok(active() === last);
  assert.equal(key('F6'), false);
  assert.equal(key('F1'), false);
  assert.ok(active() === last);
  key('Home');
  assert.ok(active() === first);
});

test('accent editing leaves composition alone and keeps focus after undoing an edit', t => {
  const { get, navigate, key, active } = dashboard(t);
  navigate('appearance');
  const hex = get('accent-hex');
  const saved = hex.value;
  hex.focus();
  hex.value = '#ABC';
  assert.equal(key('Enter', { isComposing: true }), false);
  assert.ok(key('Enter'));
  assert.equal(hex.getAttribute('aria-invalid'), 'true');
  assert.ok(active() === hex);
  assert.equal(key('Escape', { isComposing: true }), false);
  assert.equal(hex.value, '#ABC');
  assert.ok(key('Escape'));
  assert.equal(hex.value, saved);
  assert.equal(hex.hasAttribute('aria-invalid'), false);
  assert.ok(active() === hex);
});

test('only a successful region pick prompts for a name, using the new crop before the next snapshot', async t => {
  const { window, document, get, navigate, active, state } = dashboard(t);
  const size = { width: 1440, height: 900 };
  const crop = { kind: 'region', displayId: '1', size, rotation: 0, rect: { x: 9, y: 7, width: 200, height: 100 } };
  state.displays = [{ id: '1', index: 1, size, rotation: 0 }];
  state.preferences.uiLocale = 'ru';
  navigate('general');
  const select = get('screenshot-source');
  Object.defineProperty(select, 'value', { value: '', writable: true });
  const dialog = document.createElement('dialog');
  dialog.showModal = () => {
    dialog.open = true;
    const input = dialog.querySelector('input');
    input.select = () => input.focus();
  };
  dialog.close = () => dialog.onclose();
  const create = document.createElement.bind(document);
  t.mock.method(document, 'createElement', name => name === 'dialog' ? dialog : create(name));
  const replies = [{ ok: true }, { ok: false, error: 'Unavailable' }, { ok: true, value: crop }];
  const actions = [];
  for (const reply of replies) {
    window.artemio.action = async (name, payload) => {
      actions.push([name, { ...payload }]);
      return name === 'select-capture-target' ? reply : { ok: true, value: true };
    };
    assert.equal(get('region-name'), null);
    select.value = 'region';
    await select.onchange();
  }
  assert.equal(get('region-description').textContent, 'Область экрана · 200 × 100');
  assert.equal(active().value, 'Область экрана 1');
  active().value = 'Задача';
  await dialog.querySelector('form').onsubmit({ preventDefault() {} });
  assert.deepEqual(actions.at(-1), ['saved-region', {
    operation: 'save', source: crop, scope: 'screenshot', name: 'Задача',
  }]);
  assert.equal(get('region-name'), null);
});

test('capture window navigation follows the grid and refresh respects focus changes during loading', async t => {
  const { window, document, get, navigate, key, active, state } = dashboard(t);
  state.preferences.screenshotTarget = { kind: 'window', id: 'B' };
  navigate('general');
  const dialog = document.createElement('dialog');
  dialog.showModal = () => { dialog.open = true; dialog.setAttribute('open', ''); };
  const create = document.createElement.bind(document);
  t.mock.method(document, 'createElement', name => name === 'dialog' ? dialog : create(name));
  const select = get('screenshot-source');
  Object.defineProperty(select, 'value', { value: 'window', writable: true });
  let response = { ok: true, value: Array.from('ABCDEFG', id => ({ id, name: id })) };
  const actions = [];
  window.artemio.action = async name => { actions.push(name); return response; };
  await select.onchange();
  const [refresh, cancel] = dialog.querySelectorAll('button');
  assert.equal(active().title, 'B');
  const cards = dialog.querySelectorAll('.window-list button');
  let columns = 3;
  cards.forEach((card, index) => {
    Object.defineProperty(card, 'offsetTop', { get: () => Math.floor(index / columns) * 100 });
  });
  assert.equal(key('ArrowDown', { isComposing: true }), false);
  assert.equal(key('ArrowLeft', { altKey: true }), false);
  assert.ok(key('ArrowDown'));
  assert.equal(active().title, 'E');
  key('ArrowRight');
  assert.equal(active().title, 'F');
  columns = 2;
  key('ArrowUp');
  assert.equal(active().title, 'D');
  key('ArrowLeft');
  assert.equal(active().title, 'C');
  key('End');
  assert.equal(active().title, 'G');
  key('Home');
  assert.equal(active().title, 'A');
  assert.deepEqual(actions, ['capture-windows']);

  response = { ok: true, value: [{ id: 'X', name: 'Other' }] };
  await refresh.onclick();
  assert.equal(active().title, 'Other');
  const loading = refresh.onclick();
  cancel.focus();
  await loading;
  assert.ok(active() === cancel);
  for (const result of [{ ok: false, error: 'Unavailable' }, { ok: true, value: [] }]) {
    response = result;
    refresh.focus();
    await refresh.onclick();
    assert.ok(active() === refresh && !refresh.disabled);
  }
});
