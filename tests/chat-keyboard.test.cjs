const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const panelDOM = require('./helpers/panel-dom.cjs');
const scenario = require('./helpers/app-scenario.cjs');

function openPanel(t) {
  const { window, document } = panelDOM();
  const state = scenario().snapshot();
  Object.assign(state, { compact: false, connected: true });
  const commands = [];
  let receive, active, command, scroll;
  window.artemio = {
    snapshot: async () => ({}), onLevel() {}, onState: fn => { receive = fn; },
    onCommand(fn) { command = fn; }, onScroll(fn) { scroll = fn; },
    async action(name, value) { commands.push([name, value]); return { ok: true }; },
  };
  // LinkeDOM doesn't track focus or emit focusin on focus().
  Object.defineProperty(document, 'activeElement', { get: () => active?.isConnected ? active : document.body });
  t.mock.method(window.HTMLElement.prototype, 'focus', function () {
    if (this.disabled) return;
    active = this;
    this.dispatchEvent(new window.Event('focusin', { bubbles: true }));
  });
  const context = vm.createContext({
    window, document, console, setTimeout, clearTimeout,
    marked: { parse: value => value }, DOMPurify: { sanitize: value => value },
    ArtemioI18n: require('../src/shared/i18n.js'),
    ArtemioThemes: require('../src/shared/themes.js'),
    ArtemioAnswerVoice: require('../src/shared/answer-voice.js'),
  });
  for (const script of document.querySelectorAll('script[src]')) {
    const file = script.getAttribute('src');
    if (file.startsWith('../../') || /^(diagram|code-highlight|chat-math)/.test(file)) continue;
    const filename = require.resolve('../src/renderer/panel/' + file);
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  }
  function key(key, flags) {
    const event = Object.assign(new window.Event('keydown', { bubbles: true, cancelable: true }), { key, ...flags });
    document.activeElement.dispatchEvent(event);
    return event.defaultPrevented;
  }
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.showModal = () => { dialog.open = true; dialog.setAttribute('open', ''); };
    dialog.close = () => { dialog.open = false; dialog.removeAttribute('open'); };
  }
  return {
    state, command, scroll, key, commands, get: id => document.getElementById(id),
    render: () => receive(state), active: () => document.activeElement,
    run: source => vm.runInContext(source, context),
  };
}

test('the palette and help own the keyboard and block background actions until dismissed', t => {
  const { get, key, command, scroll, render, state, active, commands } = openPanel(t);
  state.preferences.shortcuts.listen = 'Control+Alt+9';
  render();
  get('question').focus();
  assert.equal(key('F1', { isComposing: true }), false);
  const help = get('keyboard-help');
  const palette = get('command-palette');
  command('command-palette');
  const input = palette.querySelector('input');
  assert.ok(active() === input);
  assert.equal(key('F1'), false);
  assert.ok(!help.open);
  input.value = 'chat';
  input.oninput();
  assert.equal(palette.querySelector('[aria-selected=true] span').textContent, 'Chat');
  key('PageDown');
  assert.equal(input.getAttribute('aria-activedescendant'), 'palette-option-1');
  key('PageUp');
  assert.equal(input.getAttribute('aria-activedescendant'), 'palette-option-0');
  input.value = 'keyboard first';
  input.oninput();
  for (const flags of [{ isComposing: true }, { repeat: true }, { metaKey: true }]) key('Enter', flags);
  assert.ok(palette.open);
  const blocked = () => {
    command('assist');
    command('screen');
    command({ quickReply: 0 });
    command('focus-question');
    scroll(200);
    assert.deepEqual(commands, []);
    assert.equal(key('F6'), false);
  };
  blocked();
  assert.ok(active() === input);
  key('Enter');
  assert.ok(!palette.open && help.open);
  assert.ok(active() === help.querySelector('.keyboard-list'));
  const chord = require('../src/shared/i18n.js').formatShortcut('Control+Alt+9', state);
  assert.ok(help.textContent.includes(chord));
  blocked();
  command('command-palette');
  assert.ok(!palette.open);
  key('F1');
  assert.ok(!help.open);
  command({ quickReply: 0 });
  assert.deepEqual(commands, [['quick-reply', 0]]);
});

test('file suggestions let Tab reach the folder picker and Escape return to the draft', t => {
  const { get, key, render, active, run, commands } = openPanel(t);
  render();
  const question = get('question');
  question.value = '@source';
  question.focus();
  run("fileMention = { visible: true, query: 'source', nearby: [], elsewhere: [] }; renderFileMentions()");
  assert.equal(key('Tab', { isComposing: true }), false);
  assert.ok(key('Tab'));
  assert.ok(active() === get('file-mention-folder'));
  assert.ok(key('Tab', { shiftKey: true }));
  assert.ok(active() === question && !get('file-mentions').hidden);
  key('Tab');
  key('Escape');
  assert.ok(active() === question && get('file-mentions').hidden);
  assert.equal(question.value, '@source');
  assert.equal(key('Tab'), false);
  assert.deepEqual(commands, []);
});

test('message navigation reaches actions and keeps the selected answer in view through new turns', t => {
  const { key, get, render, state, active } = openPanel(t);
  state.session.messages = [
    { role: 'user', text: 'Question' },
    { role: 'assistant', text: 'Reply', state: 'completed' },
    { role: 'user', text: 'Follow up' },
    { role: 'assistant', text: 'Second reply', state: 'completed' },
  ];
  render();
  const list = get('messages');
  const [first, answer, third, last] = list.children;
  assert.ok(list.querySelector('article[tabindex="0"]') === last);
  last.focus();
  assert.ok(key('ArrowUp'));
  assert.ok(active() === third);
  key('Home');
  assert.ok(active() === first);
  key('ArrowDown');
  assert.ok(active() === answer);
  assert.equal(get('answer-count').textContent, '1 / 2');
  key('Enter');
  const copy = answer.querySelector('[data-copy]');
  assert.ok(active() === copy);
  assert.equal(key('Enter'), false);
  state.session.messages[1].text += '!';
  state.session.messages.push({ role: 'assistant', text: 'Update', state: 'working' });
  render();
  assert.ok(active() !== copy);
  assert.ok(active() === answer.querySelector('[data-copy]'));
  assert.equal(get('answer-count').textContent, '1 / 3');
  key('Escape');
  assert.ok(active() === answer);
  key('End');
  assert.ok(active() === list.lastElementChild);
  assert.equal(list.querySelectorAll('article[tabindex="0"]').length, 1);
});

test('row keys leave composition, selections, links and nested widgets alone', t => {
  const { key, get, render, state, active } = openPanel(t);
  state.session.messages = [{ role: 'user', text: 'A' }, { role: 'assistant', text: 'B', state: 'completed' }];
  render();
  const row = get('messages').lastElementChild;
  row.focus();
  for (const flag of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'isComposing']) {
    assert.equal(key('ArrowUp', { [flag]: true }), false);
  }
  row.querySelector('.markdown').innerHTML = '<a href="#">Link</a><div class="diagram"><button>Fit</button></div><input>';
  for (const target of row.querySelectorAll('.markdown a, .markdown input, .diagram button')) {
    target.focus();
    assert.equal(key('Home'), false);
    assert.equal(key('ArrowUp'), false);
    assert.ok(active() === target);
  }
});

test('live transcript regrouping retains the same utterance and action', t => {
  const { key, get, render, state, active } = openPanel(t);
  const line = id => ({ source: 'Computer', at: 1, text: id, keys: [id] });
  state.session.transcriptGroups = [line('A'), line('B')];
  render();
  get('show-session').click();
  const lines = get('transcript-lines');
  lines.lastElementChild.focus();
  key('Home');
  key('Enter');
  assert.ok(active() === lines.querySelector('[data-transcript-explain]'));
  state.session.transcriptGroups = [line('Earlier'), line('A'), line('B')];
  render();
  assert.ok(active() === lines.children[1].querySelector('[data-transcript-explain]'));
  key('ArrowDown');
  assert.ok(active() === lines.lastElementChild);
  get('question').focus();
  state.session.transcriptGroups = [line('A')];
  render();
  assert.ok(active() === get('question'));
});

test('attachment navigation and deletion retain a usable focus target', t => {
  const { key, get, render, state, active, commands } = openPanel(t);
  state.attachments = ['a', 'b', 'c'].map(id => ({ id, name: id + '.png', preview: 'data:image/png;base64,AA==' }));
  render();
  const attachments = get('attachment');
  attachments.querySelector('[data-preview-attachment]').focus();
  key('ArrowRight');
  assert.equal(active().dataset.previewAttachment, '1');
  key('Delete', { repeat: true });
  assert.equal(commands.length, 0);
  key('Delete');
  assert.deepEqual(commands, [['remove-image', 'b']]);
  state.attachments.splice(1, 1);
  render();
  assert.equal(active().dataset.previewAttachment, '1');
  assert.equal(active().title, 'c.png');
  key('ArrowLeft');
  assert.equal(active().title, 'a.png');
  state.attachments = [];
  render();
  assert.ok(active() === get('question'));
});
