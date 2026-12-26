const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Marked } = require('marked');
const scenario = require('./helpers/app-scenario.cjs');
const createPanelDOM = require('./helpers/panel-dom.cjs');

function openPanel() {
  const { window, document } = createPanelDOM();
  const commands = [];
  let receive, delta, command;
  window.artemio = {
    snapshot: async () => ({}),
    onState(fn) { receive = fn; },
    onCommand(fn) { command = fn; },
    onAnswerDelta(fn) { delta = fn; },
    onLevel() {},
    async action(name, payload) {
      commands.push(structuredClone([name, payload]));
      return { ok: true };
    },
  };
  const ctx = vm.createContext({
    window, document, console, setTimeout, clearTimeout, marked: new Marked(),
    DOMPurify: { sanitize: value => value }, ArtemioI18n: require('../src/shared/i18n.js'),
    ArtemioThemes: require('../src/shared/themes.js'),
    ArtemioAnswerVoice: require('../src/shared/answer-voice.js'),
  });
  const dir = path.join(__dirname, '../src/renderer/panel');
  for (const script of document.querySelectorAll('script[src]')) {
    const file = script.getAttribute('src');
    if (file.startsWith('../../') || /^(diagram|code-highlight|chat-math)/.test(file)) continue;
    const filename = path.resolve(dir, file);
    vm.runInContext(fs.readFileSync(filename, 'utf8'), ctx, { filename });
  }
  const state = scenario().snapshot();
  return { window, document, commands, state, receive, delta, command };
}

function openStream() {
  const panel = openPanel();
  const { state, receive } = panel;
  state.busy = true;
  state.session.messages = [
    { role: 'assistant', text: 'Previous', state: 'completed' },
    { role: 'assistant', text: 'A', state: 'working', streamId: 7 },
  ];
  // Values crossing contextBridge are read-only.
  const snapshot = structuredClone(state);
  Object.freeze(snapshot.session.messages[1]);
  Object.freeze(snapshot.session.messages);
  Object.freeze(snapshot.session);
  receive(Object.freeze(snapshot));
  const packet = { sessionId: state.session.id, streamId: 7, list: 'messages', index: 1, offset: 1, chunk: 'BC' };
  const message = () => panel.document.querySelector('#messages .assistant:last-child .markdown').textContent.trim();
  return { ...panel, packet, message };
}

test('delta rendering handles frozen snapshots, stale events, replay and overlapping batches', () => {
  const { document, delta, receive, packet, message, state } = openStream();
  const previous = document.querySelector('#messages .assistant:first-child .markdown');
  for (const changed of [{ sessionId: 'stale' }, { streamId: 8 }, { index: 0 }, { list: 'transcriptReplies' }]) {
    delta({ ...packet, ...changed });
    assert.equal(message(), 'A');
  }
  delta(packet);
  delta(packet);
  assert.equal(message(), 'ABC');
  delta({ ...packet, offset: 2, chunk: 'C **ok**' });
  assert.equal(message(), 'ABC ok');
  assert.equal(document.querySelector('#messages strong').textContent, 'ok');
  assert.equal(document.querySelector('#messages .assistant:first-child .markdown'), previous);

  state.session.messages[1] = { role: 'assistant', state: 'completed', text: 'Final' };
  state.busy = false;
  receive(state);
  delta({ ...packet, offset: 5, chunk: ' late' });
  assert.equal(message(), 'Final');
  assert.ok(document.querySelector('#messages .assistant:last-child [data-copy]'));
});

test('missing chunks resync from the main process without overwriting a newer turn', async () => {
  const { window, state, receive, delta, message, packet } = openStream();
  const restored = structuredClone(state);
  restored.session.messages[1].text = 'ABCD';
  window.artemio.snapshot = async () => restored;
  delta({ ...packet, offset: 3, chunk: 'D' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(message(), 'ABCD');

  const pending = Promise.withResolvers();
  window.artemio.snapshot = () => pending.promise;
  delta({ ...packet, offset: 5, chunk: 'F' });
  state.session.messages[1] = { role: 'assistant', state: 'working', streamId: 8, text: 'Next' };
  receive(state);
  pending.resolve(restored);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(message(), 'Next');
});

test('quick action buttons follow the active chat, configured shortcuts and current connection', async () => {
  const { document, state, receive, commands } = openPanel();
  const bar = document.getElementById('quick-actions');
  receive(state);
  assert.equal(bar.hidden, true);
  state.sessionRunning = true;
  state.preferences.quickReplies[2] = 'Explain <this>';
  state.quickReplyAttachments[2] = [{ name: 'notes.txt' }];
  state.preferences.shortcuts.quickReply3 = 'Control+Alt+J';
  state.preferences.shortcuts.quickReply4 = '';
  receive(state);
  assert.equal(bar.hidden, false);
  assert.equal(bar.querySelectorAll('button[data-quick-reply]').length, 9);
  const third = bar.querySelector('[data-quick-reply="2"]');
  assert.match(third.textContent, /Explain <this> \+1/);
  assert.equal(third.querySelector('this'), null);
  assert.match(third.title, /notes\.txt/);
  assert.match(third.querySelector('kbd').textContent, /J$/);
  assert.equal(bar.querySelector('[data-quick-reply="3"] kbd').hidden, true);
  await third.onclick();
  assert.deepEqual(commands, [['quick-reply', 2]]);

  state.busy = true;
  receive(state);
  assert.equal(third.disabled, true);
  await third.onclick();
  state.busy = false;
  state.connected = false;
  receive(state);
  assert.equal(third.disabled, true);
  await third.onclick();
  assert.equal(commands.length, 1);

  state.connected = true;
  state.sessionRunning = false;
  state.session.messages = [{ role: 'assistant', state: 'completed', text: 'Ready' }];
  receive(state);
  assert.equal(bar.hidden, false);
  assert.equal(third.disabled, false);
  document.getElementById('show-session').onclick();
  assert.equal(bar.hidden, true);
  document.getElementById('show-chat').onclick();
  assert.equal(bar.hidden, false);
  state.compact = true;
  receive(state);
  assert.equal(bar.hidden, true);
});

test('switching panel views resumes reading positions within a session only', () => {
  const { window, document, state, receive } = openPanel();
  const $ = id => document.getElementById(id);
  receive(state);
  const content = $('content');
  content.scrollTop = 137;
  const event = new window.Event('keydown', { bubbles: true, cancelable: true });
  $('show-chat').dispatchEvent(Object.assign(event, { key: 'ArrowRight' }));
  assert.equal($('tracker').hidden, false);
  assert.equal(content.scrollTop, 0);
  content.scrollTop = 95;
  $('show-session').click();
  $('transcript').scrollTop = 34;
  $('show-chat').click();
  assert.equal(content.scrollTop, 137);
  $('show-tracker').click();
  assert.equal(content.scrollTop, 95);
  $('show-session').click();
  assert.equal($('transcript').scrollTop, 34);
  receive({ ...state, session: { ...state.session, id: 'second' } });
  $('show-tracker').click();
  assert.equal(content.scrollTop, 0);
});

test('answer navigation follows manual scrolling, including the question above a reply', () => {
  const { window, document, state, receive } = openPanel();
  const $ = id => document.getElementById(id);
  state.session.messages = [1, 2, 3].flatMap(i => [
    { role:'user', text:'Question ' + i }, { role:'assistant', state:'completed', text:'Answer ' + i },
  ]);
  const content = $('content');
  content.clientHeight = 300;
  content.getBoundingClientRect = () => ({ top: 100 });
  receive(state);
  Array.from($('messages').children).forEach((node, i) => {
    node.getBoundingClientRect = () => ({ top: 100 + 150 * i - content.scrollTop });
  });
  for (const [position, number] of [[325, 2], [0, 1], [600, 3]]) {
    content.scrollTop = position;
    content.dispatchEvent(new window.Event('scrollend'));
    assert.equal($('answer-count').textContent, number + ' / 3');
    assert.equal($('previous-answer').disabled, number === 1);
    assert.equal($('next-answer').disabled, number === 3);
  }
});

test('clearing an existing plan requires confirmation and leaves the draft editable on cancel', async () => {
  const { window, document, state, commands, receive } = openPanel();
  const $ = id => document.getElementById(id);
  receive(state);
  assert.equal($('tracker-save').disabled, true);
  state.session.agenda = [{ stage: 'Scope', text: 'Budget', done: true }];
  receive(state);
  $('tracker-edit').click();
  $('tracker-plan').value = ' ';
  $('tracker-plan').oninput();
  assert.equal($('tracker-save').disabled, false);
  assert.equal($('tracker-save').textContent, 'Clear plan');
  window.confirm = () => false;
  await $('tracker-save').onclick();
  assert.equal(commands.length, 0);
  $('tracker-cancel').click();
  $('tracker-edit').click();
  assert.equal($('tracker-plan').value, '# Scope\nBudget');
  assert.equal($('tracker-save').textContent, 'Save plan');
});

test('arrow keys, Home and End focus quick replies without submitting them or stealing shortcuts', () => {
  const { document, state, receive, commands } = openPanel();
  state.sessionRunning = true;
  receive(state);
  const bar = document.getElementById('quick-actions');
  let focused = 0;
  const key = (key, modifiers) => bar.onkeydown({ key, target: bar.children[focused], preventDefault() {}, ...modifiers });
  Array.from(bar.children).forEach((button, index) => { button.focus = () => { focused = index; }; });
  key('ArrowRight');
  assert.equal(focused, 1);
  key('End');
  assert.equal(focused, 8);
  key('ArrowLeft');
  assert.equal(focused, 7);
  key('ArrowRight', { metaKey: true });
  assert.equal(focused, 7);
  key('Home');
  assert.equal(focused, 0);
  assert.deepEqual(commands, []);
});

test('the numbered shortcut and displayed quick action send the same customized prompt exactly once', async () => {
  const { state, receive, document, commands, command } = openPanel();
  const app = scenario();
  app.run("preferences.quickReplies[2]='Explain the sequence.'");
  Object.assign(state, app.snapshot(), { sessionRunning: true });
  receive(state);
  const button = document.querySelector('#quick-actions [data-quick-reply="2"]');
  assert.match(button.querySelector('kbd').textContent, /3$/);
  await button.onclick();
  await app.action(...commands[0]);
  assert.match(app.calls[0].text, /Explain the sequence\./);
  app.complete();
  const shortcut = isAutoRepeat => app.run(
    "runPanelShortcut({preventDefault(){}},{type:'keyDown',code:'Digit3',meta:true,isAutoRepeat:" + isAutoRepeat + "})"
  );
  shortcut(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.calls.length, 1);
  shortcut(false);
  const forwarded = app.events.filter(([channel, payload]) => channel === 'command' && payload?.quickReply === 2);
  assert.equal(forwarded.length, 1);
  await command(forwarded[0][1]);
  assert.deepEqual(commands, [['quick-reply', 2], ['quick-reply', 2]]);
  await app.action(...commands[1]);
  assert.equal(app.calls.length, 2);
  assert.match(app.calls[1].text, /Explain the sequence\./);
  app.complete();
});

test('only the built-in follow-up asks for structured choices, leaving custom quick prompts verbatim', async () => {
  const app = scenario();
  await app.action('quick-reply', 4);
  assert.match(app.calls[0].text, /<choices>.*<choice>/);
  app.complete();
  const quickReplies = ['', '', '', '', 'Give me a single example.'];
  await app.action('preferences', { quickReplies });
  await app.action('quick-reply', 4);
  assert.equal(app.calls[1].text, quickReplies[4]);
  app.complete();
});

const choicesBlock = '<choices>\n<choice>First?</choice>\n<choice>Second?</choice>\n</choices>';

test('choices appear only after completion, with plain text and no automatic submission', async () => {
  const { state, document, receive, commands } = openPanel();
  const message = { role: 'assistant', state: 'working', text: 'Start.\n' + choicesBlock };
  state.session.messages = [message];
  receive(state);
  assert.equal(document.querySelector('.response-choice'), null);
  assert.doesNotMatch(document.getElementById('messages').textContent, /First|Second/);
  message.state = 'completed';
  receive(state);
  const buttons = document.querySelectorAll('.response-choice');
  assert.equal(buttons.length, 2);
  assert.match(buttons[1].textContent, /Second\?/);
  assert.equal(commands.length, 0);
  assert.equal(require('../src/shared/answer-voice.js').answerSpeechText(message), 'Start.');
  await buttons[1].onclick();
  assert.deepEqual(commands, [['ask', { kind: 'assist', fromAnswer: true, text: 'Second?' }]]);
  state.busy = true;
  receive(state);
  assert.equal(buttons[1].disabled, true);
  await buttons[1].onclick();
  assert.equal(commands.length, 1);
});

test('returning to chat updates suggestion availability after a background state change', () => {
  const { state, document, receive } = openPanel();
  state.session.messages = [{ role: 'assistant', state: 'completed', text: 'Start.\n' + choicesBlock }];
  receive(state);
  const button = document.querySelector('.response-choice');
  for (const busy of [true, false]) {
    document.getElementById('show-session').click();
    state.busy = busy;
    receive(state);
    assert.equal(button.disabled, !busy);
    document.getElementById('show-chat').click();
    assert.equal(button.disabled, busy);
  }
});

test('literal examples, invalid controls and overly large suggestions never create buttons', () => {
  const { state, document, receive } = openPanel();
  const sample = '~~~xml\n' + choicesBlock + '\n~~~';
  const singleLine = choicesBlock.replaceAll('\n', '');
  for (const text of [
    sample, '`' + singleLine + '`', '<choices><choice> </choice></choices>',
    '<choices><choice><a>not text</a></choice></choices>',
    '<choices><choice>Missing closing tag</choice>',
    '<choices>' + '<choice>Over limit</choice>'.repeat(10) + '</choices>',
    '<choices><choice>' + 'a'.repeat(501) + '</choice></choices>',
  ]) {
    state.session.messages = [{ role: 'assistant', state: 'completed', text }];
    receive(state);
    assert.equal(document.querySelector('.response-choice'), null);
    if (text === sample) assert.equal(document.querySelector('#messages pre code').textContent.trim(), choicesBlock);
  }
});

test('choice shortcuts are scoped to the latest chat response, outside editable controls and dialogs', () => {
  const { window, document, state, receive, commands } = openPanel();
  state.session.messages = [{ role: 'assistant', state: 'completed', text: choicesBlock }];
  receive(state);
  const key = (flags, target = document.body) => {
    const event = new window.Event('keydown', { bubbles: true, cancelable: true });
    Object.assign(event, { key: '2', code: 'Digit2' }, flags);
    target.dispatchEvent(event);
  };
  key({});
  key({ ctrlKey: true }, document.getElementById('question'));
  const dialog = document.getElementById('audio-check-dialog');
  dialog.setAttribute('open', '');
  key({ ctrlKey: true });
  dialog.removeAttribute('open');
  key({ ctrlKey: true, repeat: true });
  key({ ctrlKey: true, isComposing: true });
  key({ ctrlKey: true, shiftKey: true });
  key({ altKey: true });
  key({ ctrlKey: true, code: 'Digit9' });
  assert.equal(commands.length, 0);
  key({ ctrlKey: true });
  assert.deepEqual(commands, [['ask', { kind: 'assist', fromAnswer: true, text: 'Second?' }]]);
  document.getElementById('show-session').onclick();
  key({ ctrlKey: true });
  assert.equal(commands.length, 1);
  document.getElementById('show-chat').onclick();
  state.windows = true;
  receive(state);
  key({ ctrlKey: true });
  assert.equal(commands.length, 1);
  key({ altKey: true, code: 'Numpad1', key: '1' });
  assert.deepEqual(commands.at(-1), ['ask', { kind: 'assist', fromAnswer: true, text: 'First?' }]);
  state.session.messages.push({ role: 'assistant', state: 'completed', text: 'Other reply' });
  receive(state);
  key({ altKey: true });
  assert.equal(commands.length, 2);
});

test('click-through targets only response text and restores controls, drag and mouse leave', async () => {
  const { window, document, state, receive, commands } = openPanel();
  state.session.messages = [
    { role: 'user', text: 'Question' },
    { role: 'assistant', state: 'completed', text: '**Answer** [Link](https://example.test)\n\n```js\n42\n```' },
  ];
  receive(state);
  const move = (selector, buttons = 0) => {
    const target = document.querySelector(selector);
    assert.ok(target, selector);
    document.elementFromPoint = () => target;
    window.dispatchEvent(Object.assign(new window.Event('mousemove'), { buttons }));
  };
  const answer = '#messages .assistant strong';
  move(answer);
  assert.equal(commands.length, 0);
  const toggle = document.getElementById('quick-click-through');
  toggle.checked = true;
  await toggle.onchange();
  assert.deepEqual(commands.shift(), ['toggle-click-through', true]);
  state.clickThrough = true;
  receive(state);
  for (const selector of ['#messages a', '#messages pre code', '#messages .user', '#question']) {
    move(answer);
    move(answer);
    move(selector);
    assert.deepEqual(commands.splice(0), [['pointer-region', true], ['pointer-region', false]]);
  }
  move(answer);
  move(answer, 1);
  move(answer);
  document.dispatchEvent(new window.Event('mouseleave'));
  move(answer);
  state.clickThrough = false;
  receive(state);
  assert.deepEqual(commands, Array(3).fill([['pointer-region', true], ['pointer-region', false]]).flat());
});

test('only panel IPC controls click-through, with forwarding and immediate recovery on compact or toggle', async () => {
  const app = scenario();
  const calls = [];
  app.run('fakeWin').setIgnoreMouseEvents = (...args) => calls.push(structuredClone(args));
  const invoke = app.ipc.get('action');
  const panel = { sender: app.run('fakeWin.webContents') };
  const dashboard = { sender: app.run('(dashboard = {...fakeWin, webContents: {send() {}}}).webContents') };
  const send = async (name, value) => {
    const result = await invoke(panel, name, value);
    assert.ok(result.ok, result.error);
    return result.value;
  };
  const point = value => send('pointer-region', value);
  assert.equal((await invoke(dashboard, 'toggle-click-through', true)).ok, false);
  await point(true);
  assert.equal(app.snapshot().clickThrough, false);
  assert.equal(await send('toggle-click-through', true), true);
  assert.equal((await invoke(dashboard, 'pointer-region', true)).ok, false);
  await point('yes');
  assert.equal(calls.length, 0);
  await point(true);
  await point(true);
  const forward = [true, { forward: true }];
  assert.deepEqual(calls, [forward]);
  await send('compact', true);
  await point(true);
  assert.deepEqual(calls, [forward, [false]]);
  await send('compact', false);
  await point(true);
  const shortcut = isAutoRepeat => app.run(
    "runPanelShortcut({preventDefault(){}},{type:'keyDown',code:'KeyT',meta:true,shift:true,isAutoRepeat:" + isAutoRepeat + "})"
  );
  shortcut(true);
  assert.equal(app.snapshot().clickThrough, true);
  shortcut(false);
  assert.equal(app.snapshot().clickThrough, false);
  assert.deepEqual(calls, [forward, [false], forward, [false]]);
});

test('Linux tracks the pointer inside the panel and recovers when the cursor leaves', async () => {
  const app = scenario({ platform: 'linux' });
  const calls = [];
  app.run('fakeWin').setIgnoreMouseEvents = (...args) => calls.push(args);
  app.run('fakeWin').getContentBounds = () => ({ x: 10, y: 30, width: 400, height: 500 });
  let x = 20;
  app.electron.screen.getCursorScreenPoint = () => ({ x, y: 90 });
  assert.equal(await app.action('toggle-click-through', true), true);
  await app.action('pointer-region', true);
  await new Promise(resolve => setTimeout(resolve, 10));
  x = -100;
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(calls, [[true], [false]]);
  assert.ok(app.events.some(([name, data]) => name === 'command' && String(data.pointerAt) === '10,60'));
  assert.ok(app.events.some(([name, data]) => name === 'command' && data.pointerAt === null));
  assert.ok(app.snapshot().preferences.shortcuts.clickThrough);
});

test('locking needs a registered global recovery and survives pointer changes until restored', async () => {
  const app = scenario();
  const calls = [];
  const win = app.run('fakeWin');
  for (const key of ['setIgnoreMouseEvents', 'setFocusable', 'setAlwaysOnTop']) win[key] = value => calls.push([key, value]);
  assert.equal(await app.action('lock-interaction'), false);
  await app.register();
  await app.action('widget-preferences', { alwaysOnTop: false, interactiveButtons: false });
  assert.equal(app.snapshot().preferences.interactiveButtons, false);
  await app.action('toggle-click-through', true);
  assert.equal(await app.action('lock-interaction'), true);
  await app.action('pointer-region', false);
  assert.equal(app.snapshot().interactionLocked, true);
  win.isFocused = () => false;
  app.shortcuts.get(app.snapshot().preferences.shortcuts.restoreInteraction)();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.snapshot().interactionLocked, false);
  assert.equal(app.snapshot().clickThrough, false);
  assert.deepEqual(calls, [['setAlwaysOnTop', false], ['setFocusable', false], ['setIgnoreMouseEvents', true],
    ['setFocusable', true], ['setIgnoreMouseEvents', false]]);
});

test('follow-up actions keep pending files in the composer and never take an automatic screenshot', async () => {
  const app = scenario();
  app.run('preferences.screenUse = true');
  const ask = () => app.action('ask', { kind: 'assist', fromAnswer: true, text: 'Explain the output.' });
  await ask();
  assert.equal(app.captures(), 0);
  app.complete();
  const file = { id: 'later', kind: 'document', text: 'Unsubmitted context', name: 'draft.txt' };
  app.chat().attachments = [file];
  await ask();
  assert.doesNotMatch(app.calls[1].text, /Unsubmitted context/);
  app.complete();
  assert.equal(app.chat().attachments[0].id, file.id);
});

test('incremental markdown preserves stable nodes, keeps blank lines inside fences, reconciles final formatting', () => {
  const { document, delta, receive, state, packet } = openStream();
  let text = 'A';
  function append(chunk) { delta({ ...packet, offset: text.length, chunk }); text += chunk; }
  append(' **word**\n\nB');
  const first = document.querySelector('#messages .assistant:last-child strong');
  assert.equal(first.textContent, 'word');
  append('\n\n```js\nconst x = 1;\n\n');
  append('console.log(x);\n```\n\n');
  append('**Last**');
  assert.equal(document.querySelector('#messages .assistant:last-child strong'), first);
  const code = document.querySelector('.assistant:last-child code');
  assert.match(code.textContent, /const x = 1;\n\nconsole/);
  state.session.messages[1] = { role: 'assistant', state: 'completed', text };
  receive(state);
  assert.equal(document.querySelectorAll('.assistant:last-child code').length, 1);
  assert.equal(document.querySelectorAll('.assistant:last-child strong').length, 2);
});

test('ordinary replies request contextual suggestions in the same turn and only send confirmed choices', async () => {
  const app = scenario();
  const request = await app.send({ kind: 'assist', text: 'What is Kafka?' });
  assert.match(request.instructions, /"suggestions"/);
  assert.doesNotMatch(request.text, /"suggestions"/);
  app.complete({ text: 'A distributed log.\n<followups>{"suggestions":["What is a partition?","How is order preserved?"]}</followups>' });
  assert.equal(app.calls.length, 1);
  const state = app.snapshot();
  assert.equal(state.session.messages.at(-1).text, 'A distributed log.');
  const { commands, document, receive } = openPanel();
  receive(state);
  const buttons = document.querySelectorAll('.response-choice');
  assert.equal(buttons.length, 3);
  assert.equal(commands.length, 0);
  await buttons[0].onclick();
  assert.equal(commands[0][1].text, 'What is a partition?');
});

test('a chat starting with arithmetic shows and sends follow-ups in the interface language', async () => {
  const app = scenario();
  await app.action('ui-locale', 'ru');
  const request = await app.send({ text: '2+2' });
  app.complete({ text: '4' });
  const { document, receive, commands } = openPanel();
  receive(app.snapshot());
  const buttons = document.querySelectorAll('.response-choice');
  assert.equal(buttons.length, 3);
  assert.ok([...buttons].every(button => /[а-яё]/iu.test(button.textContent)));
  assert.match(request.instructions, /follow-up[^\n]*Russian/);
  assert.equal(request.text, '2+2');
  assert.equal(app.calls.length, 1);
  await buttons[0].onclick();
  assert.equal(commands[0][1].text, 'Можете привести конкретный пример?');
});

test('numeric opening suggestions follow every interface locale without changing the saved answer', async () => {
  const app = scenario();
  await app.action('ui-locale', 'fr');
  await app.send({ text: '2+2' });
  app.complete({ text: '4' });
  const saved = app.chat().messages.at(-1);
  assert.equal(saved.suggestions[0], 'Pouvez-vous donner un exemple concret ?');
  for (const [locale, start] of [
    ['de', 'Können Sie'], ['es', '¿Puedes'], ['it', 'Puoi'], ['pt', 'Pode'],
    ['en', 'Can you'], ['ru', 'Можете'], ['fr', 'Pouvez-vous'],
  ]) {
    await app.action('ui-locale', locale);
    const { suggestions } = app.snapshot().session.messages.at(-1);
    assert.equal(suggestions.length, 3);
    assert.ok(suggestions[0].startsWith(start), locale);
  }
  assert.equal(saved.suggestions[0], 'Pouvez-vous donner un exemple concret ?');
});

test('neutral turns follow the latest conversation language before the interface language', async () => {
  for (const [locale, question, pattern] of [
    ['ru', 'What is two plus two?', /[a-z]/i],
    ['en', 'Сколько будет два плюс два?', /[а-яё]/iu],
  ]) {
    const app = scenario();
    await app.action('ui-locale', locale);
    for (const text of [question, '3+3', '👍']) {
      await app.send({ text });
      app.complete({ text: text === question ? '4' : '6' });
      assert.ok(app.chat().messages.at(-1).suggestions.every(value => pattern.test(value)));
    }
  }
});

test('unrelated footer language cannot establish the language of a numeric chat', async () => {
  const app = scenario();
  await app.action('ui-locale', 'ru');
  await app.send({ text: '2+2' });
  const raw = '4\n<followups>{"suggestions":["Why?","Как проверить?","What else?"]}</followups>';
  app.complete({ text: raw });
  const answer = app.chat().messages.at(-1);
  assert.equal(answer.rawText, raw);
  assert.equal(answer.text, '4');
  assert.equal(answer.suggestions[0], 'Как проверить?');
  assert.equal(answer.suggestions.length, 3);
  assert.ok(answer.suggestions.every(value => /[а-яё]/iu.test(value)));
  await app.action('ui-locale', 'en');
  await app.send({ text: '2+3' });
  app.complete({ text: '5' });
  assert.ok(app.chat().messages.at(-1).suggestions.every(value => /[a-z]/i.test(value)));
});

test('switching the interface updates saved neutral suggestions without rewriting history or later English turns', async () => {
  const app = scenario();
  await app.action('ui-locale', 'en');
  await app.send({ text: '2+2' });
  app.complete({ text: '4' });
  await app.send({ text: 'Can you explain?' });
  app.complete({ text: 'Two pairs make four.' });
  await app.send({ text: '3+3' });
  app.complete({ text: '6' });
  const saved = app.snapshot().session.messages;
  assert.ok(saved[1].suggestions.every(value => /[a-z]/i.test(value)));
  await app.action('ui-locale', 'ru');
  const { document, receive } = openPanel();
  const snapshot = app.snapshot();
  receive(snapshot);
  const first = document.querySelector('.response-choice');
  assert.equal(first.textContent, '1. Можете привести конкретный пример?');
  assert.deepEqual(snapshot.session.messages[3].suggestions, saved[3].suggestions);
  assert.deepEqual(snapshot.session.messages[5].suggestions, saved[5].suggestions);
  assert.deepEqual(Array.from(app.chat().messages[1].suggestions), saved[1].suggestions);
});

test('math notation, links, code and generated speaker labels are not conversation language', async () => {
  const app = scenario();
  await app.action('ui-locale', 'ru');
  app.speak('2 + 2?');
  await app.send({ text: '' });
  app.complete({ text: '\\(\\boxed{4}\\)' });
  await app.send({ text: 'https://example.com' });
  app.complete({ text: '\x604\x60' });
  for (const index of [1, 3]) {
    assert.ok(app.chat().messages[index].suggestions.every(value => /[а-яё]/iu.test(value)));
  }
});

test('the selected answer version supplies the language when the next turn has no words', async () => {
  const app = scenario();
  await app.action('ui-locale', 'en');
  await app.send({ text: '2+2' });
  app.complete({ text: 'Четыре.' });
  await app.action('retry', { sessionId: app.chat().id, messageIndex: 1 });
  app.complete({ text: 'Four.' });
  await app.action('select-answer-version', { sessionId: app.chat().id, messageIndex: 1, step: -1 });
  await app.send({ text: '3+3' });
  app.complete({ text: '6' });
  assert.ok(app.chat().messages.at(-1).suggestions.every(value => /[а-яё]/iu.test(value)));
});

test('JSON suggestions are validated and fenced examples remain code', () => {
  const { answerParts } = require('../src/shared/answer-voice.js');
  const valid = '{"suggestions":[" One? ","Two?"]}';
  assert.deepEqual(answerParts(valid), { text: valid, choices: [] });
  const result = '{"answer":"A","suggestions":["B?"]}';
  assert.deepEqual(answerParts(result), { text: result, choices: [] });
  for (const value of ['~~~json\n' + valid + '\n~~~', 'prefix ' + valid, '{"suggestions":[""]}', '{"suggestions":[123]}',
    '{"suggestions":["<script>"]}', JSON.stringify({ suggestions: Array(10).fill('What?') })]) {
    assert.deepEqual(answerParts(value), { text: value, choices: [] });
  }
});

test('aborted regenerations restore the original Markdown even when the previous version is unchanged', () => {
  const { state, document, receive } = openPanel();
  const completed = { role: 'assistant', state: 'completed', text: '```js\nconsole.log(42)\n```' };
  const working = { role: 'assistant', state: 'working', streamId: 19, text: 'starting…' };
  for (const message of [completed, working, completed]) {
    state.session.messages = [message];
    receive(state);
  }
  assert.equal(document.querySelector('#messages code').textContent.trim(), 'console.log(42)');
  assert.equal(document.querySelector('#messages .stream-tail'), null);
});

test('native Wayland keeps stationary click-through until a real change or global recovery', async () => {
  const app = scenario({ platform: 'linux', env: { WAYLAND_DISPLAY: 'test' } });
  const calls = [];
  app.run('fakeWin').setIgnoreMouseEvents = value => calls.push(value);
  await app.register();
  await app.action('toggle-click-through', true);
  await app.action('pointer-region', true);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(calls, [true]);
  assert.equal(app.snapshot().nativeWayland, true);
  await app.action('pointer-region', false);
  assert.deepEqual(calls, [true, false]);
  assert.equal(await app.action('lock-interaction'), true);
  await app.action('pointer-region', false);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(calls, [true, false, true]);
  app.shortcuts.get(app.snapshot().preferences.shortcuts.restoreInteraction)();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [true, false, true, false]);
});

test('long open paragraphs and code fences keep markdown throughout streaming', () => {
  const { document, delta, packet } = openStream();
  let offset = 1;
  for (const chunk of [' **Title** ', 'sample '.repeat(400), ' *tail*', '\n\n```js\n' + 'fn();\n'.repeat(500)]) {
    delta({ ...packet, offset, chunk });
    offset += chunk.length;
    assert.equal(document.querySelector('#messages .assistant:last-child strong')?.textContent, 'Title');
  }
  assert.equal(document.querySelector('#messages .assistant:last-child em')?.textContent, 'tail');
  assert.match(document.querySelector('#messages .assistant:last-child code')?.textContent, /fn\(\);/);
});

test('JSON is user content in plain and assisted replies, even with quoted UI fields', async () => {
  for (const mode of ['plain', 'interview']) {
    const app = scenario();
    await app.action('mode', mode);
    const raw = '{\n  "answer":"42",\n  "suggestions":["More?"]\n}';
    await app.send({ text: 'Return this JSON verbatim.' });
    app.complete({ text: raw });
    const answer = app.chat().messages.at(-1);
    assert.equal(answer.text, raw);
    assert.equal(answer.suggestions, undefined);
    const { document, receive } = openPanel();
    receive(app.snapshot());
    assert.match(document.querySelector('.assistant .markdown').textContent, /"suggestions"/);
    assert.equal(document.querySelectorAll('.response-choice').length, 0);
  }
});

test('missing or malformed footers recover locally only in opted-in conversation turns', async () => {
  const app = scenario();
  for (const footer of ['', '\n<followups>{suggestions: [\'Почему?\', \'Почему?\', \'<b>\',]}</followups>',
    '\n<followups>{"suggestions":["Почему?",]}</followups>']) {
    await app.send({ text: 'Что такое Kafka?' });
    const raw = 'Kafka хранит события.' + footer;
    app.complete({ text: raw });
    const message = app.chat().messages.at(-1);
    assert.equal(message.text, 'Kafka хранит события.');
    assert.equal(new Set(message.suggestions).size, 3);
    if (footer) {
      assert.equal(message.rawText, raw);
      assert.equal(message.suggestions[0], 'Почему?');
    }
    assert.ok(message.suggestions.every(s => !s.includes('<')));
  }
  await app.action('widget-preferences', { autoSuggestions: false });
  const request = await app.send({ text: 'Explain Kafka' });
  assert.doesNotMatch(request.instructions, /<followups>/);
  app.complete({ text: 'A log.' });
  assert.equal(app.chat().messages.at(-1).suggestions, undefined);
  assert.equal(app.calls.length, 4);
});

test('evaluation results support cancellation and render sandbox output as text', async () => {
  const { state, document, commands, receive } = openPanel();
  const result = { status: 'running', action: 'tests' };
  state.session.messages = [{ role: 'assistant', state: 'completed', text: 'Code', codeEvaluation: result }];
  receive(state);
  await document.querySelector('.code-evaluation button').onclick();
  assert.equal(commands.at(-1)[0], 'cancel-run-code');
  Object.assign(result, { status: 'success', before: 31, after: 12, stdout: '<b>42</b>' });
  receive(state);
  const section = document.querySelector('.code-evaluation');
  assert.match(section.textContent, /31 → 12/);
  assert.equal(section.querySelector('pre').textContent, '<b>42</b>');
  assert.equal(section.querySelector('b'), null);
});

test('Wayland uses XWayland cursor tracking when a display is available and retains the capture portal', async () => {
  const app = scenario({ platform: 'linux', env: { WAYLAND_DISPLAY: 'test', DISPLAY: ':1' } });
  assert.equal(app.snapshot().nativeWayland, false);
  assert.equal(app.snapshot().wayland, true);
  const win = app.run('fakeWin');
  const calls = [];
  win.setIgnoreMouseEvents = value => calls.push(value);
  win.getContentBounds = () => ({ x: 0, y: 0, width: 10000, height: 10000 });
  await app.action('toggle-click-through', true);
  await app.action('pointer-region', true);
  await new Promise(resolve => setTimeout(resolve, 10));
  await app.action('pointer-region', false);
  assert.deepEqual(calls, [true, false]);
});

test('valid footers following Markdown links or code are separated without loss', async () => {
  const app = scenario();
  const footer = '\n<followups>{"suggestions":["One?","Two?","Three?"]}</followups>';
  for (const body of ['[Redis](https://redis.io) is fast.', '```js\nlog()\n```\n\nDetails.']) {
    await app.send({ text: 'Tell me more' });
    app.complete({ text: body + footer });
    const answer = app.chat().messages.at(-1);
    assert.equal(answer.text, body);
    assert.equal(answer.rawText, body + footer);
    assert.deepEqual(Array.from(answer.suggestions), ['One?', 'Two?', 'Three?']);
  }
});

test('native Wayland changing the recovery shortcut restores interaction before unregistering', async () => {
  const app = scenario({ platform: 'linux', env: { WAYLAND_DISPLAY: 'test' } });
  const calls = [];
  app.run('fakeWin').setIgnoreMouseEvents = value => calls.push(value);
  await app.register();
  await app.action('toggle-click-through', true);
  await app.action('pointer-region', true);
  await app.action('preferences', { shortcuts: { ...app.snapshot().preferences.shortcuts, restoreInteraction: '' } });
  assert.equal(app.snapshot().canUnlock, false);
  assert.equal(app.snapshot().clickThrough, false);
  assert.deepEqual(calls, [true, false]);
  assert.equal(await app.action('toggle-click-through', true), false);
});

test('streamed nested fences and lists preserve the same structure as final Markdown', () => {
  for (const body of [
    '- ~~~js\n  const a=1;\n\n  ' + 'x();'.repeat(540) + '\n  ~~~\n\nRegular text',
    '1. **Start**\n\n   **continue** ' + 'long '.repeat(510) + '\n2. next',
  ]) {
    const { document, delta, receive, state, packet } = openStream();
    const text = 'A\n\n' + body;
    for (let offset = 1; offset < text.length; offset += 53) {
      delta({ ...packet, offset, chunk: text.slice(offset, offset + 53) });
    }
    const structure = () => Array.from(document.querySelectorAll('.assistant:last-child li, .assistant:last-child code'),
      node => [node.nodeName, node.textContent.trim()]);
    const streaming = structure();
    state.session.messages[1] = { role: 'assistant', state: 'completed', text };
    receive(state);
    assert.deepEqual(streaming, structure());
    assert.ok(streaming.length >= 2);
  }
});
