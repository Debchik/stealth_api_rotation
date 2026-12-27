const { parseHTML } = require('linkedom');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const harness = require('./helpers/workflow-harness.cjs');
const { fileIconTheme } = require('../scripts/generate-file-icons.cjs');

test('the offline file icon catalog matches the installed theme and has all its SVGs', () => {
  const source = fs.readFileSync(require.resolve('../src/renderer/shared/file-icon-theme.js'), 'utf8');
  assert.equal(source, fileIconTheme(), 'Run node scripts/generate-file-icons.cjs after changing the icon theme');
  const window = {};
  vm.runInNewContext(source, { window });
  const folder = path.dirname(require.resolve('material-icon-theme/icons/file.svg'));
  for (const [icon, , , light] of window.ArtemioFileIconTheme) {
    assert.ok(fs.existsSync(path.join(folder, icon + '.svg')), icon);
    if (light) assert.ok(fs.existsSync(path.join(folder, light + '.svg')), light);
  }
});

function openView(name, respond = () => ({ ok: true }), IntersectionObserver) {
  const folder = path.resolve(__dirname, '../src/renderer', name);
  const { window, document } = parseHTML(fs.readFileSync(path.join(folder, 'index.html'), 'utf8'));
  const commands = [], drafts = [];
  let receive, meter, delta;
  const snapshot = JSON.parse(harness().run('JSON.stringify(snapshot())'));
  window.artemio = {
    snapshot: async () => ({}),
    onShortcutModifiers() {},
    onState: fn => { receive = fn; },
    onAnswerDelta: fn => { delta = fn; },
    onLevel: fn => { meter = fn; },
    saveDraft: text => drafts.push(text),
    async action(command, payload) {
      commands.push(JSON.parse(JSON.stringify([command, payload])));
      return respond(command, payload);
    },
  };
  const ctx = vm.createContext({
    window, document, console, setTimeout, clearTimeout, IntersectionObserver, marked: { parse: value => value },
    DOMPurify: { sanitize: value => value }, ArtemioI18n: require('../src/shared/i18n.js'),
    ArtemioThemes: require('../src/shared/themes.js'),
    ArtemioAnswerVoice: require('../src/shared/answer-voice.js'),
  });
  // Resolve the scripts in document order, with the same shared modules as the app.
  for (const script of document.querySelectorAll('script[src]')) {
    const file = script.getAttribute('src');
    if (file.startsWith('../../') || /^(diagram|code-highlight|chat-math)/.test(file)) continue;
    const filename = path.resolve(folder, file);
    vm.runInContext(fs.readFileSync(filename, 'utf8'), ctx, { filename });
  }
  receive(snapshot);
  return { window, document, commands, drafts, snapshot, receive, meter, delta, get: id => document.getElementById(id) };
}

test('Star on GitHub links to the repository in About and on both steps of first-time setup', () => {
  const { document, get, snapshot, receive } = openView('dashboard');
  const about = parseHTML(fs.readFileSync(require.resolve('../src/renderer/about/index.html'), 'utf8')).document;
  const star = document.querySelector('a.github-star');
  const aboutStar = about.querySelector('main a.github-star');
  assert.equal(star.hidden, true);
  receive({ ...snapshot, permissionsOnboarding: true });
  for (const link of [star, aboutStar]) {
    assert.ok(!link.closest('[hidden]'));
    assert.equal(link.textContent.trim(), 'Star on GitHub');
    assert.equal(link.href, 'https://github.com/avslyv/artemio');
  }
  get('permissions-next').click();
  receive({ ...snapshot, permissionsOnboarding: true, preferences: { ...snapshot.preferences, uiLocale: 'ru' } });
  require('../src/shared/i18n.js').localizeDocument(about, 'ru');
  assert.ok(!star.closest('[hidden]'));
  assert.equal(star.textContent.trim(), 'Поставить звезду на GitHub');
  assert.equal(aboutStar.textContent.trim(), star.textContent.trim());
  receive(snapshot);
  assert.equal(star.hidden, true);
});

test('Home opens incognito separately from a regular meeting, and History hides TXT export', async () => {
  const { get, snapshot, receive, commands } = openView('dashboard');
  snapshot.preferences.uiLocale = 'ru';
  receive(snapshot);
  const button = get('start-incognito');
  assert.equal(button.getAttribute('aria-label'), 'Новый чат инкогнито');
  await button.onclick();
  assert.deepEqual(commands.at(-1), ['start', { incognito: true }]);
  snapshot.session = { ...snapshot.session, id: 'temporary', incognito: true };
  receive(snapshot);
  assert.equal(button.hidden, true);
  assert.equal(get('start-incognito-info').hidden, false);
  assert.equal(get('start').querySelector('span').textContent, 'Продолжить чат инкогнито');
  assert.equal(get('close-chat').hidden, false);
  assert.equal(get('export').hidden, true);
  await get('close-chat').onclick();
  assert.deepEqual(commands.at(-1), ['close-chat', 'temporary']);
});

test('the incognito panel marks private drafts, hides persistent actions and resets on leaving', () => {
  const { get, window, snapshot, receive, drafts } = openView('panel');
  const session = { ...snapshot.session, id: 'temporary', incognito: true, messages: [] };
  receive({ ...snapshot, session });
  assert.equal(get('incognito-badge').hidden, false);
  assert.equal(get('incognito-info').hidden, false);
  get('question').value = 'private text';
  get('question').dispatchEvent(new window.Event('input'));
  assert.deepEqual({ ...drafts.at(-1) }, { sessionId: session.id, text: 'private text' });
  session.messages.push({ role: 'user', text: 'private question' }, { role: 'assistant', state: 'completed', text: 'private reply' });
  receive({ ...snapshot, session });
  assert.equal(get('messages').querySelector('[data-branch], [data-remember]'), null);
  assert.match(get('messages').textContent, /private reply/);
  receive(snapshot);
  assert.equal(get('incognito-badge').hidden, true);
  assert.equal(get('incognito-info').hidden, true);
  assert.equal(get('question').value, '');
  assert.equal(get('messages').textContent, '');
});

// LinkeDOM doesn't implement the Popover API.
function toggleConnection({ window, get }, newState) {
  const popup = get('connection-info');
  popup.dispatchEvent(Object.assign(new window.Event('beforetoggle'), { newState }));
  popup.hidePopover = () => toggleConnection({ window, get }, 'closed');
}

for (const page of ['dashboard', 'panel']) {
  test(`${page} hides Artёmio from the header and shows the configured shortcut`, async () => {
    const { get, snapshot, receive, commands } = openView(page);
    snapshot.preferences.uiLocale = 'ru';
    receive(snapshot);
    const button = get('hide-windows');
    assert.ok(button.closest('header'));
    assert.equal(button.getAttribute('aria-label'), 'Скрыть Artёmio');
    assert.equal(button.title, 'Скрыть Artёmio · Cmd+Shift+H');
    await button.onclick();
    assert.deepEqual(commands.at(-1), ['hide-windows', null]);

    snapshot.preferences.uiLocale = 'en';
    snapshot.preferences.shortcuts.hideWindows = 'Control+Alt+J';
    receive(snapshot);
    assert.equal(button.title, 'Hide Artёmio · Ctrl+Option+J');
    snapshot.preferences.shortcuts.hideWindows = '';
    receive(snapshot);
    assert.equal(button.title, 'Hide Artёmio');
  });

  test(`${page} opens account details on demand, updates the locale and navigates to connection settings`, async () => {
    const app = openView(page, command => command === 'usage-limits' ? { ok: true, value: [
      { minutes: 300, usedPercent: 18, resetsAt: Date.parse('2026-12-20T13:00:00Z') },
      { minutes: 10080, usedPercent: 100, name: '<model>' },
    ] } : { ok: true });
    const { get, document, snapshot, receive, commands } = app;
    snapshot.preferences.uiLocale = 'ru';
    Object.assign(snapshot, {
      status: 'Codex подключён', account: { type: 'chatgpt', email: 'alex@example.org', planType: 'plus' },
      connectedCodexProfile: '/work', codexProfileChoice: '',
      codexProfiles: [{ home: '/work', name: 'Work <profile>', available: true }],
    });
    receive(snapshot);
    const button = get('connection-button');
    assert.equal(button.localName, 'button');
    assert.equal(button.getAttribute('popovertarget'), 'connection-info');
    assert.equal(get('connection-info').getAttribute('popover'), 'auto');
    assert.equal(get('connection').textContent, snapshot.status);
    assert.equal(commands.length, 0);
    toggleConnection(app, 'open');
    await new Promise(setImmediate);
    const info = get('connection-info');
    assert.match(info.textContent, /alex@example.org/);
    assert.match(info.textContent, /plus/);
    assert.match(info.textContent, /Work <profile>/);
    assert.equal(info.querySelector('profile, model'), null);
    assert.match(info.textContent, /5 часов/);
    assert.match(info.textContent, /Осталось 82\s%/);
    assert.match(info.textContent, /Сброс 20 дек/);
    assert.deepEqual(Array.from(info.querySelectorAll('progress'), p => p.getAttribute('value')), ['82', '0']);
    snapshot.preferences.uiLocale = 'en';
    receive(snapshot);
    assert.match(info.textContent, /7 days/);
    assert.match(info.textContent, /82% left/);
    assert.equal(commands.filter(([name]) => name === 'usage-limits').length, 1);
    await get('connection-settings').onclick();
    if (page === 'panel') assert.deepEqual(commands.at(-1), ['open-dashboard', 'account']);
    else {
      assert.equal(get('page-settings').hidden, false);
      assert.equal(document.querySelector('[data-settings-page="account"]').hidden, false);
    }
  });
}

test('late usage replies cannot overwrite a new account or a disconnected state', async () => {
  const pending = Promise.withResolvers();
  const app = openView('panel', () => pending.promise);
  const { get, receive, snapshot, commands } = app;
  snapshot.preferences.uiLocale = 'en';
  snapshot.account = { type: 'chatgpt', email: 'old@example.org' };
  receive(snapshot);
  toggleConnection(app, 'open');
  assert.match(get('connection-limits').textContent, /Loading limits/);
  Object.assign(snapshot, {
    selectedProvider: 'antigravity', account: undefined, connectionAuth: 'google',
    connectedAntigravityProfile: '/default', defaultAntigravityHome: '/default',
    antigravityProfiles: [{ home: '/default', name: 'Main', available: true }],
  });
  receive(snapshot);
  pending.resolve({ ok: true, value: [{ minutes: 300, usedPercent: 50 }] });
  await new Promise(setImmediate);
  assert.doesNotMatch(get('connection-info').textContent, /old@example.org|50%/);
  assert.match(get('connection-info').textContent, /Google account/);
  assert.match(get('connection-info').textContent, /Default profile/);
  assert.equal(get('connection-limits').textContent, 'No limit data available.');
  receive({ ...snapshot, connected: false });
  assert.match(get('connection-info').textContent, /Antigravity disconnected/);
  assert.equal(get('connection-limits').hidden, true);
  assert.equal(commands.length, 1);
});

test('provider buttons show each answer’s display time separately from the time Artёmio received it', async () => {
  const { get, document, snapshot, receive, commands } = openView('panel');
  snapshot.preferences.uiLocale = 'ru';
  snapshot.session.messages = [
    { role: 'assistant', state: 'completed', provider: 'codex', model: 'gpt-5.4', text: 'Answer',
      responseTiming: { firstMs: 2380, totalMs: 3670, speechFirstMs: 3880, speechTotalMs: 5170,
        firstPaintMs: 2404, fullPaintMs: 3687, reviewMs: 5000 } },
    { role: 'assistant', state: 'completed', provider: 'claude', model: 'test <model>', text: 'Reply',
      responseTiming: { firstMs: 180, totalMs: 520, firstPaintMs: 230, fullPaintMs: 579 } },
    { role: 'assistant', state: 'completed', provider: 'codex', text: 'Old reply' },
  ];
  receive(snapshot);
  const buttons = document.querySelectorAll('button.response-provider');
  assert.deepEqual(Array.from(buttons, button => button.textContent.trim()), ['Codex', 'Claude Code']);
  assert.doesNotMatch(get('messages').textContent, /на экране|3,904/);
  const popup = button => get(button.getAttribute('popovertarget'));
  const speech = popup(buttons[0]);
  assert.equal(speech.getAttribute('popover'), 'auto');
  await get('messages').onclick({ target: buttons[0].querySelector('svg') });
  assert.match(speech.textContent, /с конца последней реплики/);
  assert.deepEqual(Array.from(speech.querySelectorAll('dt, dd'), node => node.textContent),
    ['Первые слова на экране', '3,904 с', 'Весь ответ на экране', '5,187 с']);
  assert.match(speech.textContent, /ещё через 1,283 с/);
  assert.match(speech.textContent, /подтверждения \(5 с\) не учитывается/);
  assert.deepEqual(Array.from(speech.querySelectorAll('details td'), node => node.textContent),
    ['3,88 с', '5,17 с', '2,38 с', '3,67 с']);
  const manual = popup(buttons[1]);
  assert.equal(manual.textContent, '');
  await get('messages').onclick({ target: buttons[1] });
  assert.match(manual.textContent, /с момента отправки запроса/);
  assert.match(manual.textContent, /test <model>/);
  assert.equal(manual.querySelector('model'), null);
  assert.deepEqual(Array.from(manual.querySelectorAll('dd'), node => node.textContent), ['0,23 с', '0,579 с']);
  assert.equal(commands.length, 0);
});

test('only recorded display milestones appear in the timing popover', async () => {
  const { get, document, snapshot, receive } = openView('panel');
  const responseTiming = { totalMs: 520 };
  snapshot.preferences.uiLocale = 'en';
  snapshot.session.messages = [{ role: 'assistant', state: 'completed', text: 'Reply', provider: 'openai', responseTiming }];
  const open = async () => {
    receive(snapshot);
    await get('messages').onclick({ target: document.querySelector('button.response-provider') });
    return document.querySelector('.response-timing');
  };
  const received = await open();
  assert.match(received.textContent, /Display time was not recorded/);
  assert.equal(received.querySelector('dl, details'), null);
  assert.equal(received.querySelector('td:last-child').textContent, '0.52 s');
  responseTiming.firstPaintMs = 221;
  const partial = await open();
  assert.match(partial.textContent, /First words on screen/);
  assert.doesNotMatch(partial.textContent, /Full answer on screen|NaN|another/);
  responseTiming.fullPaintMs = 221;
  const whole = await open();
  assert.equal(whole.querySelectorAll('dd').length, 2);
  assert.doesNotMatch(whole.textContent, /another/);
});

test('expanded notes resolve valid markers after a late transcript insertion and ignore invalid numbers', () => {
  const { get, snapshot, receive } = openView('panel');
  snapshot.session.notes = '<p>Release Friday [[T1]] [[T189]]</p><p>Another meeting</p>';
  snapshot.session.notesTranscriptKeys = ['original'];
  snapshot.session.transcriptGroups = [
    {keys:['late'],source:'Me',text:'Another meeting',at:10},
    {keys:['original'],source:'Computer',text:'Ship on Friday',at:30},
  ];
  receive(snapshot);
  get('expand-notes').onclick();
  assert.ok(get('transcript').classList.contains('notes-expanded'));
  const links = get('notes-content').querySelectorAll('button.note-source');
  assert.equal(links.length, 2);
  assert.match(links[1].textContent, /Similar utterance/);
  links[0].onclick();
  assert.equal(get('expand-notes').getAttribute('aria-pressed'), 'false');
  assert.equal(get('transcript-lines').querySelector('[aria-current=true]').textContent,'Ship on Friday');
  let returned = false;
  links[0].focus = () => { returned = true; };
  get('transcript-lines').querySelector('.return-to-note').onclick();
  assert.equal(returned, true);
  assert.equal(get('expand-notes').getAttribute('aria-pressed'), 'true');
});

test('GPT Live keeps attachment controls available and sends files alone into the call', async () => {
  const { get, snapshot, receive, commands } = openView('panel');
  snapshot.requesting = true;
  snapshot.live = { id: 'voice', phase: 'connected' };
  receive(snapshot);
  assert.equal(get('image').disabled, false);
  assert.equal(get('screen').disabled, false);
  snapshot.attachments = [{ id: 'one', name: 'file.txt', kind: 'document' }];
  receive(snapshot);
  const submit = () => get('ask-form').onsubmit({ preventDefault() {} });
  await submit();
  assert.deepEqual(commands.at(-1), ['live-send-files', 'voice']);
  get('question').value = 'Check it';
  await submit();
  assert.deepEqual(commands.at(-1), ['ask', { kind: 'assist', text: 'Check it', sessionId: snapshot.session.id }]);
  for (const phase of ['starting', 'stopping', undefined]) {
    snapshot.live = phase ? { id: 'voice', phase } : undefined;
    receive(snapshot);
    assert.equal(get('image').disabled, true);
    assert.equal(get('screen').disabled, true);
  }
});

test('the panel accepts screenshot drags over the question field', async () => {
  const { window, get, snapshot, commands, receive } = openView('panel');
  const imports = [];
  window.artemio.attachFiles = async (id, files) => { imports.push([id, ...files]); return true; };
  const drag = new window.Event('dragover', { bubbles: true, cancelable: true });
  drag.dataTransfer = { types: ['Files'], files: [] };
  get('question').dispatchEvent(drag);
  assert.equal(drag.defaultPrevented, true);
  assert.equal(drag.dataTransfer.dropEffect, 'copy');
  const files = [{ name: 'Снимок.png' }, { name: 'two.jpg' }, { name: 'notes.pdf' }];
  const drop = new window.Event('drop', { bubbles: true, cancelable: true });
  drop.dataTransfer = { types: ['Files'], files };
  get('chat').dispatchEvent(drop);
  assert.equal(drop.defaultPrevented, true);
  assert.deepEqual(imports, [[snapshot.session.id, ...files]]);
  assert.ok(!commands.some(([name]) => name === 'ask'));
  const paste = new window.Event('paste', { bubbles: true, cancelable: true });
  paste.clipboardData = { types: ['text/plain'], files: [] };
  get('question').dispatchEvent(paste);
  assert.equal(paste.defaultPrevented, false);
  snapshot.live = { id: 'voice', phase: 'connected' };
  snapshot.requesting = true;
  receive(snapshot);
  await new Promise(resolve => setImmediate(resolve));
  const image = new window.Event('paste', { bubbles: true, cancelable: true });
  image.clipboardData = { types: ['Files'], files: [files[0]] };
  get('question').dispatchEvent(image);
  assert.equal(image.defaultPrevented, true);
  assert.deepEqual(imports.at(-1), [snapshot.session.id, files[0]]);
});

test('the teleprompter keeps a plain-text script visible through chat updates and separate from the composer', async () => {
  const { get, snapshot, receive, commands, drafts } = openView('panel');
  const toggle = get('prompter-toggle');
  const input = get('prompter-input');
  const text = get('prompter-text');
  assert.equal(get('teleprompter').hidden, true);
  toggle.onclick();
  get('question').value = 'My question';
  input.value = 'Вступление\n<b>План</b>';
  input.oninput();
  assert.deepEqual(commands.at(-1), ['save-teleprompter', { sessionId: snapshot.session.id, text: input.value, open: true }]);
  assert.deepEqual(drafts, []);
  get('prompter-done').onclick();
  text.scrollTop = 42;
  snapshot.preferences.uiLocale = 'ru';
  snapshot.session.messages.push({ role: 'assistant', state: 'working', text: 'Ответ' });
  receive(snapshot);
  assert.match(toggle.textContent, /Суфлёр/);
  assert.equal(text.textContent, 'Вступление\n<b>План</b>');
  assert.equal(text.children.length, 0);
  assert.equal(text.scrollTop, 42);
  assert.equal(get('chat').hidden, false);
  assert.equal(get('teleprompter').hidden, false);
  await get('ask-form').onsubmit({ preventDefault() {} });
  assert.deepEqual(commands.at(-1), ['ask', { kind: 'assist', text: 'My question', sessionId: snapshot.session.id }]);
  assert.equal(input.value, text.textContent);
  get('show-session').onclick();
  assert.equal(get('teleprompter').hidden, true);
  get('show-chat').onclick();
  assert.equal(get('teleprompter').hidden, false);
  toggle.onclick();
  assert.equal(commands.at(-1)[1].open, false);
  assert.equal(get('teleprompter').hidden, true);
});

test('word navigation moves the voice marker on a page without taking over normal scrolling', async t => {
  const { get, window, snapshot, receive } = openView('panel', name => ({
    ok: true, value: name === 'teleprompter-page' ? [{ width: 200, height: 100, words: [
      { start: 0, length: 3, x: .1, y: .2, w: .1, h: .1 },
      { start: 9, length: 3, x: .8, y: .2, w: .1, h: .1 },
    ] }] : undefined,
  }));
  window.IntersectionObserver = class { observe() {} disconnect() {} };
  t.after(() => { delete window.IntersectionObserver; });
  snapshot.session = { ...snapshot.session, id: 'script', teleprompter: {
    open: true, text: 'one skip two', documents: [{ id: 'page', start: 0, end: 12 }],
  } };
  receive(snapshot);
  await new Promise(setImmediate);
  const text = get('prompter-text');
  text.getBoundingClientRect = () => ({ top: 0, left: 0, width: 100, height: 100 });
  text.querySelector('.prompter-page').getBoundingClientRect = () =>
    ({ top: 0, left: -text.scrollLeft, width: 200, height: 100 });
  const marker = () => text.querySelector('.prompter-marker')?.style.left;
  const press = (key, flags) => {
    const event = new window.Event('keydown', { bubbles: true, cancelable: true });
    text.dispatchEvent(Object.assign(event, { key }, flags));
    return event.defaultPrevented;
  };
  for (const platform of ['macOS', 'windows', 'linux']) {
    snapshot.windows = platform === 'windows';
    snapshot.linux = platform === 'linux';
    receive(snapshot);
    const modifier = platform === 'macOS' ? { altKey: true } : { ctrlKey: true };
    assert.equal(press('ArrowRight', modifier), false);
    get('prompter-follow').onclick();
    assert.equal(press('ArrowRight'), false);
    assert.equal(press('ArrowRight', { ...modifier, shiftKey: true }), false);
    assert.equal(press('ArrowRight', { ctrlKey: true, altKey: true }), false);
    assert.equal(press('ArrowRight', { ...modifier, isComposing: true }), false);
    assert.equal(press('ArrowRight', modifier), true);
    assert.equal(marker(), '10%');
    assert.equal(press('ArrowRight', modifier), true);
    assert.equal(marker(), '80%');
    assert.ok(text.scrollLeft > 0);
    press('ArrowRight', modifier);
    assert.equal(marker(), '80%');
    get('prompter-highlight').onclick();
    assert.equal(marker(), undefined);
    press('ArrowLeft', modifier);
    assert.equal(marker(), '10%');
    text.onblur();
    assert.equal(marker(), undefined);
    get('prompter-highlight').onclick();
    get('prompter-follow').onclick();
    assert.equal(marker(), undefined);
  }
});

test('a document dropped on the teleprompter never attaches to the chat or overwrites a different script', async () => {
  const { get, window, snapshot, receive, commands } = openView('panel');
  const input = get('prompter-input');
  const attachments = [];
  window.artemio.attachFiles = (...args) => attachments.push(args);
  get('prompter-toggle').onclick();
  snapshot.requesting = true;
  receive(snapshot);
  assert.equal(get('image').disabled, true);
  const drop = () => {
    const event = new window.Event('drop', { bubbles: true, cancelable: true });
    event.dataTransfer = { types: ['Files'], files: [{ name: 'outline.pdf' }] };
    input.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  };
  window.artemio.readTeleprompterFile = async () => ({ text: 'From PDF' });
  drop();
  input.value = 'Typed during import';
  input.oninput();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(input.value, 'Typed during import\n\nFrom PDF');
  window.artemio.readTeleprompterFile = async () => ({ notice: { key: 'No readable text found.' } });
  drop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(input.value, 'Typed during import\n\nFrom PDF');
  assert.equal(get('prompter-status').textContent, 'No readable text found.');

  const pending = Promise.withResolvers();
  window.artemio.readTeleprompterFile = () => pending.promise;
  drop();
  const count = commands.length;
  snapshot.session = { ...snapshot.session, id: 'other', teleprompter: { open: true, text: 'Other plan' } };
  receive(snapshot);
  pending.resolve({ text: 'Late file' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get('prompter-text').textContent, 'Other plan');
  assert.equal(input.value, 'Other plan');
  assert.equal(commands.length, count);
  assert.deepEqual(attachments, []);
});

test('the Codex folder dropdown controls this chat and displays its paths safely in both languages', async () => {
  const { document, get, commands, snapshot, receive, window } = openView('panel');
  const button = get('codex-project');
  const name = get('codex-project-name');
  const status = get('project-status');
  const toggle = get('project-auto');
  const menu = get('project-menu');
  const sessionId = snapshot.session.id;
  snapshot.preferences.uiLocale = 'ru';
  receive(snapshot);
  assert.equal(button.hidden, false);
  assert.equal(name.textContent, 'Папка не выбрана');
  assert.equal(status.textContent, 'С подтверждением');
  assert.equal(toggle.disabled, true);
  button.onclick();
  assert.equal(menu.hidden, false);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  await get('project-add').onclick();
  assert.deepEqual(commands.at(-1), ['codex-project', { sessionId, action: 'add' }]);

  const folder = '/Users/demo/Проекты/Сайт <test> & UI';
  const folders = [{ path: folder, identity: 'site' }, { path: '/Users/demo/Shared', identity: 'shared' }];
  snapshot.session.codexProject = { folders, withoutConfirmation: false };
  snapshot.session.messages = [{ role: 'user', text: 'Read this', context: { projectFolders: [folder], mode: 'General' } }];
  snapshot.preferences.showRequestDetails = true;
  receive(snapshot);
  assert.equal(name.textContent, 'Сайт <test> & UI');
  assert.equal(name.children.length, 0);
  assert.equal(get('project-count').textContent, '+1');
  assert.ok(button.title.includes(folder));
  assert.ok(document.querySelector('.request-context pre').textContent.includes(folder));
  assert.equal(document.querySelector('test'), null);
  const buttons = get('project-list').querySelectorAll('button');
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].textContent, '−');
  assert.ok(buttons[0].getAttribute('aria-label').includes(folder));
  await buttons[0].onclick();
  assert.deepEqual(commands.at(-1), ['codex-project', { sessionId, action: 'remove', identity: 'site' }]);
  assert.equal(toggle.disabled, false);
  toggle.checked = true;
  await toggle.onchange();
  assert.deepEqual(commands.at(-1), ['codex-project', {
    sessionId, action: 'without-confirmation', enabled: true, identities: ['site', 'shared'],
  }]);
  snapshot.session.codexProject.withoutConfirmation = true;
  receive(snapshot);
  assert.match(button.getAttribute('aria-label'), /Без подтверждения/);
  assert.equal(status.textContent, 'Без подтверждения');
  assert.equal(toggle.checked, true);
  const esc = new window.Event('keydown', { bubbles: true });
  esc.key = 'Escape';
  document.dispatchEvent(esc);
  assert.equal(menu.hidden, true);
  button.onclick();
  document.querySelector('[data-view="transcript"]').onclick();
  assert.equal(button.hidden, true);
  assert.equal(menu.hidden, true);
  document.querySelector('[data-view="chat"]').onclick();
  assert.equal(button.hidden, false);

  snapshot.preferences.uiLocale = 'en';
  snapshot.windows = true;
  snapshot.session = { ...snapshot.session, id: 'other',
    codexProject: { folders: [{ path: 'D:\\work\\demo', identity: 'other' }], withoutConfirmation: false } };
  snapshot.busy = true;
  receive(snapshot);
  assert.equal(name.textContent, 'demo');
  assert.equal(status.textContent, 'With confirmation');
  assert.equal(button.disabled, true);
  assert.equal(button.title.includes(folder), false);
  assert.equal(toggle.checked, false);
  snapshot.busy = false;
  delete snapshot.session.codexProject;
  receive(snapshot);
  assert.equal(name.textContent, 'No folder selected');
  assert.equal(button.disabled, false);
  snapshot.selectedProvider = 'claude';
  receive(snapshot);
  assert.equal(button.hidden, true);
});

test('changing a setting sends only the selected typed field on its own channel', async () => {
  const { commands, get } = openView('dashboard');
  assert.equal(get('speech-completion').checked, false);
  for (const [id, field, value, channel = 'preferences'] of [
    ['auto-notes', 'autoNotes', false], ['smart', 'smart', true], ['screen-use', 'screenUse', false],
    ['hardware-acceleration', 'hardwareAcceleration', false],
    ['request-details', 'showRequestDetails', true], ['echo-suppression', 'echoSuppression', true],
    ['diarization', 'diarization', false], ['diarization-engine', 'diarizationEngine', 'sherpa'],
    ['refine-speakers', 'refineSpeakers', true], ['speech-to-text', 'speechToText', 'whisper'],
    ['whisper-language', 'whisperLanguage', 'ru'], ['language', 'language', 'Russian'],
    ['voice-output', 'voiceOutput', 'speaker', 'widget-preferences'],
    ['voice-enabled', 'speakAnswers', true, 'widget-preferences'], ['auto-reply', 'autoReply', false, 'widget-preferences'],
    ['speech-completion', 'speechCompletion', true, 'widget-preferences'],
    ['speech-completion-repair', 'speechCompletionRepair', false, 'widget-preferences'],
    ['speech-completion-question', 'speechCompletionQuestion', true, 'widget-preferences'],
  ]) {
    const input = get(id);
    if (typeof value === 'boolean') input.checked = value;
    else Object.defineProperty(input, 'value', { configurable: true, value });
    await input.onchange();
    assert.deepEqual(commands.pop(), [channel, { [field]: value }]);
  }
});

test('speaker engines follow platform support, browser capture and pending transcription', () => {
  const { get, snapshot, receive } = openView('dashboard');
  assert.equal(get('diarization-options').hidden, true);
  snapshot.preferences.diarization = true;
  snapshot.diarizationEngines = ['community-1', 'sherpa', 'fluidaudio'];
  snapshot.preferences.uiLocale = 'ru';
  receive(snapshot);
  assert.equal(get('diarization-options').hidden, false);
  assert.match(get('diarization-engine').textContent, /FluidAudio/);
  assert.match(get('diarization-engine-help').textContent, /34 МБ/);
  assert.doesNotMatch(get('diarization-engine-help').textContent, /Core ML|CPU/);
  snapshot.speakerProvider = 'coreml';
  receive(snapshot);
  assert.match(get('diarization-engine-help').textContent, /Core ML/);
  snapshot.speakerProvider = 'cpu';
  receive(snapshot);
  assert.match(get('diarization-engine-help').textContent, /CPU/);
  snapshot.speakerProvider = 'coreml';
  snapshot.diarizationEngines.pop();
  snapshot.preferences.diarizationEngine = 'sherpa';
  snapshot.pendingAudio = 1;
  receive(snapshot);
  assert.doesNotMatch(get('diarization-engine').textContent, /FluidAudio/);
  assert.match(get('diarization-engine-help').textContent, /33 МБ/);
  assert.doesNotMatch(get('diarization-engine-help').textContent, /Core ML/);
  assert.equal(get('diarization-engine').disabled, true);
  assert.equal(get('refine-speakers').disabled, true);
  snapshot.preferences.microphoneBrowser = 'com.google.Chrome';
  receive(snapshot);
  assert.equal(get('diarization-options').hidden, true);
});

test('both audio input selectors send the pair and an empty provider sends nothing', async () => {
  const { commands, get } = openView('dashboard');
  for (const [id, value] of [['microphone', 'abc'], ['audio-source', '27'], ['start-provider', '']]) {
    Object.defineProperty(get(id), 'value', { value });
  }
  const initial = commands.length;
  await get('start-provider').onchange();
  assert.equal(commands.length, initial);
  for (const id of ['audio-source', 'microphone']) {
    await get(id).onchange();
    assert.deepEqual(commands.pop(), ['settings', { microphone: 'abc', audioPid: '27' }]);
  }
});

test('context names stay literal, failures revert the checkbox and plain mode disables it', async () => {
  const { window, get, commands, snapshot, receive } = openView('dashboard', () => ({ ok: false }));
  const name = '<mark>"a" & b</mark>';
  snapshot.contextItems = [{ id: 'key"&', kind: 'text', name, chars: 5, enabled: true }];
  receive(snapshot);
  const list = get('start-context');
  assert.equal(list.querySelector('mark'), null);
  assert.ok(list.textContent.includes(name));
  const box = list.querySelector('input');
  box.checked = false;
  box.dispatchEvent(new window.Event('change', { bubbles: true }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(commands.at(-1), ['update-context', { id: 'key"&', enabled: false }]);
  assert.equal(box.checked, true);
  snapshot.modeId = 'plain';
  receive(snapshot);
  assert.ok(list.querySelector('input').hasAttribute('disabled'));
});

test('changing context selections retains the controls on Home and Materials', () => {
  const { get, snapshot, receive } = openView('dashboard');
  snapshot.contextItems = [{ id: 'a', name: 'A', kind: 'text', chars: 5, enabled: true }];
  receive(snapshot);
  const lists = [get('start-context'), get('context-list')];
  const boxes = lists.map(list => list.querySelector('[data-toggle]'));
  snapshot.contextItems[0].enabled = false;
  receive(snapshot);
  lists.forEach((list, i) => {
    assert.ok(list.querySelector('[data-toggle]') === boxes[i]);
    assert.equal(boxes[i].checked, false);
  });
  snapshot.contextItems[0].name = 'Renamed';
  receive(snapshot);
  for (const list of lists) assert.match(list.textContent, /Renamed/);
});

test('history distinguishes loading and failure and ignores old matches after resetting filters', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  const { get, document, snapshot, receive, commands } = openView('dashboard', (name, value) =>
    name === 'search-history' && value.query === 'first' ? pending.promise : { ok: false });
  snapshot.sessions = ['one', 'two'].map((id, i) => ({ id, title: id, createdAt: 1, hasNotes: !i }));
  receive(snapshot);
  document.querySelector('[data-page=history]').click();
  assert.equal(document.querySelector('[data-page][aria-current=page]').dataset.page, 'history');
  const query = get('history-search');
  const onlyNotes = get('history-with-transcript-or-notes');
  onlyNotes.checked = true;
  onlyNotes.onchange();
  query.value = 'first';
  const first = query.oninput();
  assert.match(get('history-list').textContent, /Searching history/);
  query.value = 'second';
  await query.oninput();
  assert.match(get('history-list').textContent, /Could not search history/);
  t.mock.timers.tick(1000);
  assert.equal(commands.some(([name, value]) => name === 'search-history' && value.semantic), false);
  assert.equal(get('history-reset').hidden, false);
  await get('history-reset').onclick();
  pending.resolve({ ok: true, value: [{ id: 'one', source: 'chat', snippet: 'old results' }] });
  await first;
  assert.equal(query.value, '');
  assert.equal(onlyNotes.checked, false);
  assert.equal(get('history-reset').hidden, true);
  assert.equal(get('history-list').querySelectorAll('[data-session]').length, 2);
  assert.doesNotMatch(get('history-list').textContent, /old results/);
});

test('the panel follows palette switches, removes stale overrides and links to appearance settings', async () => {
  const { get, document, snapshot, receive, commands } = openView('panel', name => ({ ok: true, value: name === 'quick-settings' ? 500 : {} }));
  const root = document.documentElement;
  Object.assign(snapshot.preferences, { theme: 'nord', accentColor: '#f0d7ba' });
  receive(snapshot);
  assert.equal(root.dataset.palette, 'nord');
  assert.equal(root.style.getPropertyValue('--accent'), '#f0d7ba');
  assert.equal(root.style.getPropertyValue('--code-bg'), '#3b4252');
  Object.assign(snapshot.preferences, { theme: 'system', accentColor: '' });
  receive(snapshot);
  assert.ok(!root.style.getPropertyValue('--code-bg'));
  assert.ok(!root.hasAttribute('data-accent'));
  assert.ok(!root.hasAttribute('data-palette'));
  await get('quick-toggle').onclick();
  await get('quick-appearance').onclick();
  assert.deepEqual(commands.at(-1), ['open-dashboard', 'appearance']);
});

test('the floating panel refreshes a custom palette after edits to the same theme ID', () => {
  const { document, snapshot, receive } = openView('panel');
  const root = document.documentElement;
  const saved = { id: 'custom-ice', name: 'Ice', base: 'nord',
    bg: '#101523', panel: '#151935', ink: '#f0f3ff', accent: '#cdaaff' };
  Object.assign(snapshot.preferences, { theme: saved.id, customThemes: [saved] });
  receive(snapshot);
  assert.equal(root.style.getPropertyValue('--bg'), saved.bg);
  assert.equal(root.style.getPropertyValue('--code-bg'), saved.panel);
  snapshot.preferences.customThemes = [{ ...saved, base: 'artemio-oled', bg: '#000000', accent: '#ecffaa' }];
  receive(snapshot);
  assert.equal(root.dataset.palette, 'artemio-oled');
  assert.equal(root.style.getPropertyValue('--bg'), '#000000');
  assert.equal(root.style.getPropertyValue('--accent'), '#ecffaa');
});

test('quick settings close when focus moves outside but stay open for the audio dialog', async () => {
  const { window, get, commands } = openView('panel', name => ({ ok: true, value: name === 'quick-settings' ? 500 : {} }));
  await get('quick-toggle').onclick();
  const focus = id => get(id).dispatchEvent(new window.Event('focusin', { bubbles: true }));
  focus('quick-opacity');
  focus('audio-check-repeat');
  assert.equal(get('quick-settings').hidden, false);
  focus('question');
  assert.equal(get('quick-settings').hidden, true);
  assert.equal(get('quick-toggle').getAttribute('aria-expanded'), 'false');
  assert.deepEqual(commands.filter(([name]) => name === 'quick-settings').map(([, value]) => value), ['open', 'close']);
});

test('speech autocomplete is opt-in in quick settings, renders plain text in compact mode and respects preview', async () => {
  const { get, snapshot, receive, commands } = openView('panel', name => ({ ok: true, value: name === 'quick-settings' ? 500 : {} }));
  await get('quick-toggle').onclick();
  const checkbox = get('quick-completion');
  const repair = get('quick-completion-repair');
  assert.equal(repair.parentElement.hidden, true);
  assert.equal(get('quick-completion-repair-help').hidden, true);
  assert.equal(repair.checked, true);
  const question = get('quick-completion-question');
  assert.equal(question.parentElement.hidden, true);
  assert.equal(checkbox.checked, false);
  checkbox.checked = true;
  await checkbox.onchange();
  assert.deepEqual(commands.at(-1), ['widget-preferences', { speechCompletion: true }]);
  snapshot.preferences.speechCompletion = true;
  snapshot.preferences.uiLocale = 'ru';
  snapshot.preferences.previewRequests = true;
  snapshot.listening = true;
  receive(snapshot);
  assert.equal(get('quick-completion-paused').hidden, false);
  assert.equal(repair.parentElement.hidden, false);
  assert.equal(get('quick-completion-repair-help').hidden, false);
  assert.equal(repair.disabled, true);
  assert.equal(question.parentElement.hidden, false);
  assert.equal(question.disabled, true);
  assert.match(checkbox.parentElement.textContent, /Автодополнение речи/);
  assert.equal(get('speech-completion').hidden, true);
  snapshot.preferences.previewRequests = false;
  snapshot.speechCompletion = 'удобно работать с <div>.';
  snapshot.compact = true;
  receive(snapshot);
  assert.equal(get('speech-completion').hidden, false);
  assert.equal(repair.disabled, false);
  assert.match(repair.parentElement.textContent, /Спасение незаконченного ответа/);
  assert.match(get('quick-completion-repair-help').textContent, /Расшифровка/);
  repair.checked = false;
  await repair.onchange();
  assert.deepEqual(commands.at(-1), ['widget-preferences', { speechCompletionRepair: false }]);
  snapshot.preferences.speechCompletionRepair = false;
  receive(snapshot);
  assert.equal(repair.checked, false);
  assert.equal(question.disabled, false);
  assert.match(question.parentElement.textContent, /Учитывать вопрос собеседника/);
  question.checked = true;
  await question.onchange();
  assert.deepEqual(commands.at(-1), ['widget-preferences', { speechCompletionQuestion: true }]);
  assert.equal(get('speech-continuation').textContent, '…удобно работать с <div>.');
  assert.equal(get('speech-continuation').querySelector('div'), null);
  snapshot.listening = false;
  receive(snapshot);
  assert.equal(get('speech-completion').hidden, true);
  assert.equal(get('speech-continuation').textContent, '');
});

test('a session update preserves option elements, changing the display list preserves its picker', async () => {
  const { get, snapshot, receive } = openView('panel', name => ({ ok: true, value: name === 'quick-settings' ? 500 : {} }));
  const display = get('quick-display');
  // LinkeDOM parses custom select buttons as siblings. Restore Chromium's DOM.
  const picker = display.querySelector('button') || display.ownerDocument.createElement('button');
  if (picker.parentNode !== display) display.prepend(picker);
  await get('quick-toggle').onclick();
  const first = display.querySelector('option');
  assert.ok(picker && first, display.outerHTML);
  receive(snapshot);
  assert.equal(display.querySelector('option'), first);
  snapshot.displays = [{ id: 'd1', label: '<img src=x> & "test"' }];
  receive(snapshot);
  assert.equal(display.querySelector('button'), picker);
  assert.ok(display.textContent.includes(snapshot.displays[0].label));
  assert.equal(display.querySelector('img'), null);
});

test('a delayed answer clears the submitted draft only if the user has left it unchanged', async () => {
  const pending = Promise.withResolvers();
  const { get, commands, drafts, snapshot } = openView('panel', name => name === 'ask' ? pending.promise : { ok: true });
  const input = get('question');
  input.value = '  first  ';
  const submitted = get('ask-form').onsubmit({ preventDefault() {} });
  input.value = 'second';
  pending.resolve({ ok: true });
  await submitted;
  assert.equal(commands.at(-1)[1].text, 'first');
  assert.equal(input.value, 'second');
  await get('ask-form').onsubmit({ preventDefault() {} });
  assert.equal(input.value, '');
  assert.deepEqual({ ...drafts.at(-1) }, { sessionId: snapshot.session.id, text: '' });
});

test('a late submission cannot erase the same draft in another branch', async () => {
  const pending = Promise.withResolvers();
  const { get, snapshot, receive, drafts } = openView('panel', name => name === 'ask' ? pending.promise : { ok: true });
  get('question').value = 'Same text';
  const submitted = get('ask-form').onsubmit({ preventDefault() {} });
  receive({ ...snapshot, session: { ...snapshot.session, id: 'alternative', draft: 'Same text' } });
  pending.resolve({ ok: true });
  await submitted;
  assert.equal(get('question').value, 'Same text');
  assert.deepEqual(drafts, []);
});

test('a declined request keeps the draft and Enter ignores composition and line breaks', async () => {
  const { get } = openView('panel', () => ({ ok: true, value: false }));
  const input = get('question');
  input.value = 'draft';
  await get('ask-form').onsubmit({ preventDefault() {} });
  assert.equal(input.value, 'draft');
  let submitted = 0, prevented = 0;
  get('ask-form').requestSubmit = () => { submitted++; };
  for (const flags of [{ isComposing: true }, { shiftKey: true }, {}]) {
    input.onkeydown({ key: 'Enter', ...flags, preventDefault() { prevented++; } });
  }
  assert.deepEqual([submitted, prevented], [1, 1]);
});

test('a linked Codex chat keeps the mode and materials menus alongside the destination', async () => {
  const { get, commands, receive } = openView('panel', name => ({ ok: true, value: name === 'quick-settings' ? 500 : {} }));
  const { run } = harness();
  run("preferences.uiLocale='ru'; active().codexTarget={id:'linked', title:'Existing chat'}");
  const refresh = () => receive(JSON.parse(run('JSON.stringify(snapshot())')));
  run('restoreActiveSession()');
  refresh();
  assert.equal(get('chat-destination').hidden, false);
  const menus = [get('mode-toggle'), get('materials-toggle')];
  assert.deepEqual(menus.map(button => button.hidden), [false, false]);
  assert.equal(get('active-mode').textContent, 'Общий');
  assert.equal(get('active-material-profile').textContent, 'Глобальный');
  for (const button of menus) {
    assert.equal(button.disabled, false);
    await button.onclick();
  }
  assert.deepEqual(commands.slice(-2), [['choose-mode', null], ['choose-material-profile', null]]);
  await get('quick-toggle').onclick();
  assert.equal(get('quick-system-context').disabled, false);
  assert.equal(get('quick-knowledge').disabled, false);
  await run("action('mode','plain')");
  refresh();
  assert.equal(get('quick-system-context').disabled, true);
  assert.equal(get('quick-knowledge').disabled, true);
  run("delete active().codexTarget; active().claudeTarget={id:'another'}");
  refresh();
  assert.deepEqual(menus.map(button => button.hidden), [true, true]);
});

test('the lightning control shows automatic mode and stays available while waiting', async () => {
  const { get, commands, receive, snapshot } = openView('panel');
  const button = get('reply-pace-toggle');
  assert.equal(button.getAttribute('aria-label'), 'Brief answers · Off');
  snapshot.preferences.uiLocale = 'ru';
  snapshot.preferences.replyPace = 'auto';
  snapshot.busy = true;
  receive(snapshot);
  assert.equal(button.title, 'Короткие ответы · Авто');
  assert.equal(button.querySelector('span').hidden, false);
  assert.equal(button.classList.contains('brief'), false);
  assert.ok(!button.disabled);
  await button.onclick();
  assert.deepEqual(commands.at(-1), ['choose-reply-pace', null]);
  receive({ ...snapshot, briefReplyActive: true });
  assert.equal(button.classList.contains('brief'), true);
  assert.match(button.getAttribute('aria-label'), /Отвечаю кратко/);
});

test('only the composer sends, while both the composer and toolbar can stop a reply', async () => {
  const { get, document, commands, receive, snapshot } = openView('panel');
  const button = get('send');
  const commandStop = get('command-stop');
  const form = get('ask-form');
  const input = get('question');
  const submit = () => form.onsubmit({ preventDefault() {} });
  assert.equal(button.parentElement, form);
  assert.equal(button.previousElementSibling.id, 'live-toggle');
  const field = form.querySelector('label.question-field');
  assert.equal(field.querySelector('textarea'), input);
  assert.equal(field.nextElementSibling.id, 'mcp-open');
  assert.equal(get('mcp-open').hidden, true);
  assert.equal(get('mcp-open').type, 'button');
  assert.equal(get('mcp-open').nextElementSibling.id, 'live-mute');
  assert.equal(button.type, 'submit');
  assert.equal(button.disabled, false);
  assert.equal(get('screen').previousElementSibling, commandStop);
  assert.equal(document.querySelector('.commandbar [type="submit"]'), null);
  assert.equal(document.querySelector('[form="ask-form"]'), null);
  snapshot.preferences.shortcuts.assist = 'Control+Alt+Enter';
  snapshot.windows = true;
  receive(snapshot);
  assert.match(button.title, /Ctrl–Alt–Enter/);
  assert.equal(commandStop.hidden, true);

  Object.assign(snapshot, { busy: true, requesting: true });
  snapshot.preferences.uiLocale = 'ru';
  receive(snapshot);
  assert.equal(button.type, 'button');
  assert.equal(button.getAttribute('aria-label'), 'Остановить ответ');
  assert.equal(button.disabled, false);
  assert.equal(get('send-icon').hasAttribute('hidden'), true);
  assert.equal(get('stop-icon').hasAttribute('hidden'), false);
  assert.equal(button.title, 'Остановить ответ');
  assert.equal(commandStop.hidden, false);
  assert.equal(commandStop.textContent, 'Остановить ответ');

  input.value = 'Следующий вопрос';
  const before = commands.length;
  await submit();
  await button.onclick();
  await commandStop.onclick();
  assert.deepEqual(commands.slice(before), [['stop', null], ['stop', null]]);
  assert.equal(input.value, 'Следующий вопрос');

  snapshot.busy = false;
  receive(snapshot);
  assert.equal(button.disabled, true);
  assert.equal(commandStop.hidden, true);
  snapshot.requesting = false;
  receive(snapshot);
  assert.equal(button.type, 'submit');
  assert.equal(button.disabled, false);
  assert.match(button.title, /Ctrl–Alt–Enter/);
  assert.equal(get('stop-icon').hasAttribute('hidden'), true);
  await submit();
  assert.deepEqual(commands.at(-1), ['ask', { kind: 'assist', text: 'Следующий вопрос', sessionId: snapshot.session.id }]);

  snapshot.voiceActive = true;
  receive(snapshot);
  await commandStop.onclick();
  assert.deepEqual(commands.at(-1), ['stop-voice', null]);
});

test('the welcome wave follows the empty chat, then moves under the composer for a reply', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { snapshot: s, receive, get, document } = openView('panel');
  const wave = get('assistant-wave');
  const phase = () => wave.dataset.phase;
  s.compact = false;
  receive(s);
  assert.equal(phase(), 'idle');
  assert.equal(wave.parentElement, get('welcome-art'));
  assert.equal(wave.getAttribute('aria-hidden'), 'true');
  s.listening = true;
  receive(s);
  assert.equal(phase(), 'listening');
  document.querySelector('[data-view="transcript"]').onclick();
  assert.equal(wave.parentElement, get('ask-form'));
  document.querySelector('[data-view="chat"]').onclick();
  assert.equal(wave.parentElement, get('welcome-art'));

  s.requesting = true;
  receive(s);
  assert.equal(phase(), 'thinking');
  const reply = { role: 'assistant', state: 'working', text: '' };
  s.session.messages.push({ role: 'user', text: 'Question' }, reply);
  s.busy = true;
  receive(s);
  assert.equal(get('welcome').hidden, true);
  assert.equal(wave.parentElement, get('ask-form'));
  assert.equal(phase(), 'thinking');
  reply.text = 'First words';
  receive(s);
  assert.equal(phase(), 'answering');
  s.busy = s.requesting = false;
  reply.state = 'completed';
  s.voiceActive = true;
  receive(s);
  assert.equal(phase(), 'answering');
  s.voiceActive = false;
  receive(s);
  assert.equal(phase(), 'finished');
  t.mock.timers.tick(500);
  receive(s);
  assert.equal(phase(), 'finished');
  t.mock.timers.tick(250);
  assert.equal(phase(), 'listening');
  s.listening = false;
  receive(s);
  assert.equal(phase(), 'finished');
  t.mock.timers.tick(750);
  assert.equal(wave.hidden, true);
  s.session = { ...s.session, id: 'other', messages: [] };
  receive(s);
  assert.equal(phase(), 'idle');
  assert.equal(get('welcome').hidden, false);
  assert.equal(wave.parentElement, get('welcome-art'));
});

test('compact mode and transcript replies retain activity without showing the welcome logo', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { snapshot: s, receive, get, document } = openView('panel');
  const wave = get('assistant-wave');
  s.compact = true;
  receive(s);
  assert.ok(wave.hidden);
  s.listening = true;
  receive(s);
  assert.equal(wave.hidden, false);
  assert.equal(wave.parentElement, get('ask-form'));
  s.busy = true;
  s.session.transcriptReplies = [{ role: 'assistant', state: 'working', text: 'Partial' }];
  receive(s);
  assert.equal(wave.dataset.phase, 'answering');
  s.busy = false;
  s.session.transcriptReplies[0].state = 'interrupted';
  receive(s);
  s.requesting = true;
  receive(s);
  t.mock.timers.tick(900);
  assert.equal(wave.dataset.phase, 'thinking');
  assert.equal(document.querySelectorAll('#assistant-wave').length, 1);
});

test('the wave reacts to either source, decays in silence and stops drawing when hidden or motion is reduced', () => {
  const { document } = parseHTML(fs.readFileSync(require.resolve('../src/renderer/panel/index.html'), 'utf8'));
  const $ = id => document.getElementById(id);
  const canvas = $('assistant-wave');
  canvas.getContext = () => null; // Exercise the non-WebGL renderer.
  let frame, onMotionChange;
  const motion = { matches: false, addEventListener(_, fn) { onMotionChange = fn; } };
  const window = {
    matchMedia: query => query.includes('reduced-motion') ? motion : { matches: false },
    requestAnimationFrame(fn) { assert.equal(frame, undefined); frame = fn; return 1; },
    cancelAnimationFrame() { frame = undefined; },
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/renderer/panel/assistant-wave.js'), 'utf8'),
    { document, window, clearTimeout, setTimeout });
  const wave = window.createArtemioWave({ $ });
  const state = { session: { id: 'one', messages: [] }, compact: true, listening: true };
  let now = 0;
  function draw() {
    const callback = frame;
    frame = undefined;
    callback(now += 50);
    return canvas.style.transform;
  }
  wave.render(state);
  const quiet = draw();
  wave.onLevel({ source: 'Computer', value: 0.6 });
  wave.onLevel({ source: 'Me', value: 0 });
  const speaking = draw();
  assert.notEqual(speaking, quiet);
  for (let i = 0; i < 20; i++) draw();
  assert.notEqual(draw(), speaking);
  document.hidden = true;
  document.dispatchEvent(new document.defaultView.Event('visibilitychange'));
  assert.equal(frame, undefined);
  document.hidden = false;
  document.dispatchEvent(new document.defaultView.Event('visibilitychange'));
  assert.equal(draw(), quiet);
  wave.onLevel({ source: 'Me', value: 0.6 });
  assert.equal(draw(), speaking);
  motion.matches = true;
  onMotionChange();
  wave.render(state);
  assert.equal(frame, undefined);
});

test('empty transcript points to the available recording action and reports pending audio', () => {
  const { receive, get, snapshot } = openView('panel');
  for (const locale of ['en', 'ru']) {
    snapshot.preferences.uiLocale = locale;
    receive({ ...snapshot, sessionRunning: false, listening: false });
    const hint = get('transcript-empty-hint');
    assert.ok(hint.textContent.includes(get('session-toggle').querySelector('span').textContent));
    receive({ ...snapshot, sessionRunning: true, listening: false });
    assert.ok(hint.textContent.includes(get('listen').querySelector('span').textContent));
    receive({ ...snapshot, sessionRunning: true, listening: false, pendingAudio: 1 });
    assert.match(get('transcript-empty-title').textContent, /Transcribing audio|Распознаём речь/);
    receive({ ...snapshot, sessionRunning: true, listening: true });
    assert.match(hint.textContent, /Speak or play|Начните говорить/);
  }
});

test('recorded time accumulates across pauses without counting idle time', () => {
  const { get, snapshot, receive } = openView('panel');
  const elapsed = get('session-elapsed');
  assert.equal(elapsed.getAttribute('role'), 'timer');
  assert.equal(get('session-signal').hidden, true);
  snapshot.session.listenedMs = 3723000;
  Object.assign(snapshot, { sessionRunning: true, listening: true });
  receive(snapshot);
  assert.equal(elapsed.textContent, '1:02:03');
  assert.equal(get('session-paused').hidden, true);
  assert.equal(get('session-meter').hidden, false);
  snapshot.listening = false;
  snapshot.captureStartedAt = Date.now() - 15000;
  receive(snapshot);
  assert.equal(elapsed.textContent, '1:02:03');
  assert.equal(get('session-paused').hidden, false);
  assert.equal(get('session-meter').hidden, true);
  snapshot.sessionRunning = false;
  receive(snapshot);
  assert.equal(get('session-signal').hidden, true);
});

test('meter readings, pending transcription and startup have a stable priority', () => {
  const { receive, meter, get, snapshot: s } = openView('panel');
  Object.assign(s, { listening: true, sessionRunning: true, browserMicrophoneWaiting: true, audioProcessingStatus: 'DSP' });
  receive(s);
  meter({ source: 'Computer', value: 0.6 });
  meter({ source: 'Me', value: 0.4 });
  assert.equal(Number(get('session-meter').value), 0.6);
  assert.equal(get('capture-status').textContent, 'Hearing microphone + computer audio… · Connecting to the browser microphone… · DSP');
  s.pendingAudio = 2;
  receive(s);
  assert.match(get('capture-status').textContent, /^Transcribing 2 audio segments/);
  s.audioBusy = true;
  s.audioStatus = 'Starting capture';
  receive(s);
  assert.match(get('capture-status').textContent, /^Starting capture/);
  assert.equal(get('listen').disabled, true);
});

test('transcript rows and labels keep untrusted characters as text across locale changes', () => {
  const { get, receive, snapshot: s } = openView('panel');
  const text = '<em> & "example"';
  s.session.transcriptGroups = [{ at: 100, source: 'Me', text, keys: ['a'] }];
  receive(s);
  const row = get('transcript-lines').firstElementChild;
  const label = row.querySelector('[data-transcript-explain]').title;
  assert.equal(row.querySelector('.transcript-text').textContent, text);
  assert.equal(row.querySelector('em'), null);
  receive(s);
  assert.equal(get('transcript-lines').firstElementChild, row);
  s.preferences.uiLocale = 'ru';
  receive(s);
  const translated = get('transcript-lines').firstElementChild;
  assert.equal(translated.querySelector('.transcript-text').textContent, text);
  assert.notEqual(translated.querySelector('[data-transcript-explain]').title, label);
});

test('chat rendering retains escaped sources and only replaces controls for a completed stream', () => {
  const { snapshot, get, receive } = openView('panel');
  snapshot.preferences.showRequestDetails = true;
  const context = {
    transcriptCount: 1, mode: 'Example', screen: true, smart: true,
    attachedDocuments: ['<b>file</b>', 'report.toml'],
    knowledgeSources: [{ id: 'R', name: '<i>note</i>', number: 2 }, { id: 'S', name: 'Decision', memory: true, number: 1 }],
  };
  const question = { role: 'user', text: 'question', prompt: '<hr>', context };
  const answer = { role: 'assistant', text: '', state: 'working' };
  const progress = get('answer-progress');
  assert.equal(progress.textContent, '');
  snapshot.busy = true;
  snapshot.session.messages = [question, answer];
  receive(snapshot);
  assert.equal(progress.textContent, 'Generating answer…');
  answer.text = 'content';
  receive(snapshot);
  assert.equal(progress.textContent, 'Generating answer…');
  const [user, response] = get('messages').children;
  assert.equal(user.querySelector('.message-documents li').textContent, '<b>file</b>');
  assert.ok(user.querySelector('.message-documents li .file-icon').src.endsWith('/file.svg'));
  assert.ok(user.querySelector('.message-documents li source').getAttribute('srcset').endsWith('/toml_light.svg'));
  assert.equal(user.querySelector('.request-context pre').textContent, '<hr>');
  assert.deepEqual(Array.from(user.querySelectorAll('.knowledge-sources li'), item => item.textContent),
    ['[R] <i>note</i> · excerpt 2', '[S] Decision · note']);
  assert.equal(user.querySelector('b, i, hr'), null);
  const content = response.querySelector('.markdown');
  assert.equal(response.querySelector('[data-copy]'), null);
  answer.state = 'completed';
  snapshot.busy = false;
  snapshot.voiceActive = true;
  receive(snapshot);
  assert.equal(progress.textContent, '');
  assert.equal(response.querySelector('.markdown'), content);
  assert.equal(response.querySelector('[data-copy]').dataset.copy, '1');
  assert.equal(response.querySelector('[data-retry]').dataset.retry, '1');
});

test('a bookmark over the memory limit waits for a valid edit before saving', async () => {
  const { snapshot, get, receive, commands } = openView('panel');
  snapshot.preferences.uiLocale = 'ru';
  snapshot.session.messages = [{ role: 'assistant', state: 'completed', text: 'a'.repeat(1300) }];
  snapshot.materialProfiles.push({ id: 'team', name: 'Work <b>' });
  snapshot.materialProfileId = 'team';
  receive(snapshot);
  const dialog = get('memory-dialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.onclose(); };
  const bookmark = get('messages').querySelector('[data-remember]');
  assert.equal(bookmark.title, 'Сохранить в базу знаний…');
  await get('messages').onclick({ target: bookmark });
  assert.equal(dialog.open, true);
  assert.equal(get('memory-title').textContent, 'Сохранить в базу знаний профиля «Work <b>»');
  assert.equal(get('memory-title').querySelector('b'), null);
  assert.equal(get('memory-body').value.length, 1300);
  assert.equal(get('memory-done').disabled, true);
  assert.equal(commands.length, 0);
  get('memory-name').value = 'Decision';
  get('memory-body').value = 'Use SQLite.';
  get('memory-body').oninput();
  await get('memory-form').onsubmit({ preventDefault() {} });
  assert.deepEqual(commands.at(-1), ['save-memory', { sessionId: snapshot.session.id, profileId: 'team', name: 'Decision', text: 'Use SQLite.' }]);
  assert.equal(dialog.open, false);
  assert.equal(get('memory-body').value, '');
});

test('the panel and settings offer independent deletion only for saved screen regions', async () => {
  for (const view of ['panel', 'dashboard']) {
    const { get, commands, receive, snapshot } = openView(view, name => ({ ok:true, value:name === 'quick-settings' ? 500 : {} }));
    const screenshot = get(view === 'panel' ? 'quick-display' : 'screenshot-source');
    const context = get('context-source');
    const remove = select => select.querySelector('option[value="delete-region"]');
    const { preferences } = snapshot;
    preferences.uiLocale = 'ru';
    preferences.displayId = 'previous';
    preferences.screenshotTarget = { kind: 'region' }; // Unavailable regions can still be removed.
    preferences.contextTarget = { kind: 'window', id: 'B' };
    receive(snapshot);
    if (view === 'panel') await get('quick-toggle').onclick();
    assert.equal(remove(screenshot)?.textContent, 'Удалить область');
    assert.equal(remove(context), null);
    Object.defineProperty(screenshot, 'value', { value: 'delete-region', writable: true });
    await screenshot.onchange();
    assert.deepEqual(commands.at(-1), ['widget-preferences', { displayId: 'previous' }]);

    preferences.screenshotTarget = null;
    preferences.contextTarget = { kind: 'region' };
    receive(snapshot);
    assert.equal(remove(screenshot), null);
    assert.equal(remove(context)?.textContent, 'Удалить область');
    Object.defineProperty(context, 'value', { value: 'delete-region', writable: true });
    await context.onchange();
    assert.deepEqual(commands.at(-1), ['widget-preferences', { contextDisplays: [] }]);
  }
});

test('named regions appear once, preview on hover and switch by ID in both source pickers and views', async () => {
  for (const view of ['panel', 'dashboard']) {
    const { window, get, commands, receive, snapshot } = openView(view, name => ({ ok:true, value:name === 'quick-settings' ? 500 : {} }));
    const size = { width: 1440, height: 900 };
    const crop = { kind:'region', displayId:'1', size, rotation:0, rect:{ x:10, y:10, width:200, height:100 } };
    const saved = { ...crop, id:'editor', name:'<b>Editor</b>' };
    const unavailable = { ...crop, id:'slides', name:'Slides', displayId:'2' };
    snapshot.displays = [{ id:'1', index:1, size, rotation:0 }];
    Object.assign(snapshot.preferences, { uiLocale:'ru', savedRegions:[saved, unavailable], screenshotTarget:saved, contextTarget:crop });
    receive(snapshot);
    if (view === 'panel') await get('quick-toggle').onclick();
    const screenshot = get(view === 'panel' ? 'quick-display' : 'screenshot-source');
    const context = get('context-source');
    for (const select of [screenshot, context]) {
      assert.equal(select.querySelectorAll('option[value="region:editor"]').length, 1);
      const option = select.querySelector('option[value="region:editor"]');
      assert.equal(option.textContent, '<b>Editor</b> · 200 × 100');
      assert.equal(select.querySelector('b'), null);
      assert.match(select.querySelector('option[value="region:slides"]').textContent, /^Slides · Недоступ/);
      const before = commands.length;
      option.dispatchEvent(new window.Event('pointerover', { bubbles: true }));
      option.dispatchEvent(new window.Event('pointerout', { bubbles: true }));
      assert.deepEqual(commands.slice(before), [['preview-display', { hover:'region:editor' }], ['preview-display', null]]);
    }
    assert.equal(screenshot.querySelector('option[value="current"]'), null);
    assert.equal(screenshot.querySelector('option[value="edit-region"]').textContent, 'Изменить область…');
    assert.equal(context.querySelector('option[value="edit-region"]'), null);
    Object.defineProperty(screenshot, 'value', { value:'edit-region', writable:true });
    await screenshot.onchange();
    assert.equal(screenshot.value, 'region:editor');
    assert.deepEqual(commands.at(-1), ['select-capture-target', { scope:'screenshot', kind:'region', id:'editor' }]);
    assert.equal(screenshot.querySelector('option[value="name-region"]').textContent, 'Переименовать область…');
    assert.equal(context.querySelector('option[value="name-region"]').textContent, 'Сохранить область…');
    Object.defineProperty(context, 'value', { value:'region:editor', writable:true });
    await context.onchange();
    assert.deepEqual(commands.at(-1), ['saved-region', { operation:'select', scope:'context', id:'editor' }]);
  }
});

test('only a selected context window offers text capture in the panel and settings', async () => {
  for (const view of ['panel', 'dashboard']) {
    const { get, commands, receive, snapshot } = openView(view, name => ({ ok:true, value:name === 'quick-settings' ? 500 : {} }));
    const id = 'window:518:0';
    const window = {kind:'window', id, name:'Editor'};
    snapshot.preferences.screenshotTarget = window;
    receive(snapshot);
    if (view === 'panel') await get('quick-toggle').onclick();
    assert.equal(get('window-text-options').hidden, true);
    snapshot.preferences.contextTarget = window;
    receive(snapshot);
    assert.equal(get('window-text-options').hidden, false);
    const selection = get('window-selection');
    assert.equal(selection.checked, false);
    assert.equal(get('window-document').checked, false);
    selection.checked = true;
    await selection.onchange();
    assert.deepEqual(commands.at(-1), ['window-text',{id,field:'selection',enabled:true}]);
    window.text = {selection:true};
    snapshot.modeId = 'plain';
    receive(snapshot);
    assert.equal(get('window-document').disabled, true);
    assert.equal(get('window-text-paused').hidden, false);
    snapshot.preferences.contextTarget = {kind:'window'};
    receive(snapshot);
    assert.equal(get('window-text-options').hidden, true);
    assert.equal(selection.checked, false);
  }
});

test('window context review shows the untrusted payload as plain text and clears it on dismissal', () => {
  const { get, receive, snapshot } = openView('panel');
  const dialog = get('request-preview');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  snapshot.requestPreview = {
    id:'window', provider:'fixture', windowNotice:'Document captured.', text:'<img> Private',
    history:[], images:[], folders:[],
  };
  receive(snapshot);
  const content = get('outgoing-content');
  assert.equal(dialog.open, true);
  assert.match(content.textContent, /Document captured.*<img> Private/);
  assert.equal(content.querySelector('img'), null);
  delete snapshot.requestPreview;
  receive(snapshot);
  assert.equal(dialog.open, false);
  assert.equal(content.textContent, '');
});

test('screen context keeps display selections separate from manual screenshots and labels temporary views', async () => {
  const { get, commands, receive, snapshot } = openView('panel', name => ({ ok:true, value:name === 'quick-settings' ? 500 : {} }));
  snapshot.preferences.uiLocale = 'ru';
  snapshot.displays = [{id:'d1',index:1,label:'<test>'},{id:'d2',index:2,label:'USB'}];
  snapshot.preferences.contextDisplays = ['d1'];
  snapshot.screenContext = {active:1};
  receive(snapshot);
  await get('quick-toggle').onclick();
  const group = get('context-displays');
  const duration = get('screen-history');
  assert.equal(get('screen-history-value').textContent,'30 с');
  duration.value='90';
  duration.oninput();
  assert.equal(get('screen-history-value').textContent,'90 с');
  await duration.onchange();
  assert.deepEqual(commands.at(-1),['widget-preferences',{screenHistorySeconds:90}]);
  snapshot.preferences.screenHistorySeconds=90;
  const [first,second] = group.querySelectorAll('input[type="checkbox"]');
  assert.equal(first.checked,true);
  assert.equal(second.checked,false);
  assert.equal(group.querySelector('test'),null);
  second.focus();
  assert.deepEqual(commands.at(-1), ['preview-display', 'd2']);
  second.blur();
  assert.deepEqual(commands.at(-1), ['preview-display', null]);
  assert.equal(second.checked, false);
  second.checked = true;
  await second.onchange();
  assert.deepEqual(commands.at(-1), ['widget-preferences',{contextDisplays:['d1','d2']}]);
  snapshot.preferences.contextDisplays = ['d1','d2'];
  snapshot.session.messages = [{role:'user',text:'Question'},{role:'assistant',state:'working',text:''}];
  snapshot.session.transcriptGroups = [{at:5,text:'Где ошибка?',source:'Computer',keys:['speech']}];
  const answer = {entry:'speech',estimated:true,images:[{id:'one',at:5,name:'Монитор 2',preview:'data:image/jpeg;base64,/9g=',pointer:[23,44]}]};
  snapshot.screenContext = {active:2,answerIndex:1,answer,spoken:answer};
  receive(snapshot);
  assert.equal(get('screen-context-indicator').textContent.trim(),'2/2');
  const screen = get('messages').querySelector('.screen-moment');
  assert.match(screen.textContent,/Монитор 2/);
  assert.match(screen.textContent,/Время приблизительное/);
  assert.ok(screen.querySelector('circle'));
  assert.ok(get('transcript-lines').querySelector('.screen-moment'));
  snapshot.session.messages[1].text = 'Reply';
  receive(snapshot);
  assert.ok(get('messages').querySelector('.screen-moment') === screen);
  answer.history = true;
  answer.images[0].id = 'found';
  receive(snapshot);
  assert.match(get('messages').querySelector('.screen-moment').textContent,/Из истории/);
  assert.equal(get('screen-history').value,'90');
  await group.querySelector('button').onclick();
  assert.deepEqual(commands.at(-1),['widget-preferences',{contextDisplays:[]}]);
  delete snapshot.screenContext;
  snapshot.preferences.contextDisplays = [];
  receive(snapshot);
  assert.ok(!get('messages').querySelector('.screen-moment'));
  assert.ok(get('screen-context-indicator').hidden);
});

test('the reply shows usage for the visible version, explains cache and estimates and keeps the response timing', async () => {
  const { get, document, snapshot, receive } = openView('panel');
  snapshot.preferences.uiLocale = 'ru';
  const message = {
    role: 'assistant', state: 'completed', provider: 'codex', text: 'Example', model: 'gpt-5.4',
    responseTiming: { firstMs: 200, totalMs: 400 },
    usage: { inputTokens: 1000, cachedInputTokens: 400, outputTokens: 22, totalTokens: 1022, costUsd: 0.000002, costEstimated: true },
  };
  snapshot.session.messages = [message];
  const open = async () => {
    receive(snapshot);
    const button = document.querySelector('button.response-provider');
    await get('messages').onclick({ target: button.querySelector('span') });
    return { button, popup: get(button.getAttribute('popovertarget')) };
  };
  const { button, popup } = await open();
  assert.match(button.textContent, /1\s022 токена · <0,0001/);
  assert.match(button.getAttribute('aria-label'), /Токены и стоимость/);
  assert.match(popup.textContent, /Время ответа/);
  assert.match(popup.textContent, /уже учтены в запросе/);
  assert.match(popup.textContent, /по стандартным тарифам API/);
  assert.deepEqual(Array.from(popup.querySelectorAll('.response-usage dl:last-of-type dd'),
    node => node.textContent.replace(/\s/g, '')), ['1000', '400', '22']);
  snapshot.preferences.uiLocale = 'en';
  message.usage = { totalTokens: 320 };
  const other = await open();
  assert.match(other.button.textContent, /320 tokens/);
  assert.doesNotMatch(other.button.textContent, /\$/);
  assert.match(other.popup.textContent, /No price available/);
  assert.match(other.popup.textContent, /only the total token count/);
  assert.doesNotMatch(other.popup.textContent, /Input tokens|NaN|undefined/);
});

test('usage statistics follow the history filters and period and reject stale responses', async () => {
  const { usageStatistics } = require('../src/conversation/request-usage.cjs');
  const pending = Promise.withResolvers();
  const data = [
    { id: 'one', title: 'Test', createdAt: 1, hasNotes: true, messages: [
      { role: 'assistant', state: 'completed', provider: 'codex', model: '<example>', completedAt: Date.now() / 1000,
        usage: { inputTokens: 15, outputTokens: 6, totalTokens: 21, costUsd: 0.008, costEstimated: true } },
    ] },
    { id: 'two', title: 'Test two', createdAt: 1, messages: [
      { role: 'assistant', state: 'completed', provider: 'custom', model: 'local', completedAt: 1,
        usage: { totalTokens: 100, estimated: true } },
    ] },
  ];
  const { get, snapshot, receive, document, commands } = openView('dashboard', (name, value) => {
    if (name !== 'usage-statistics') return { ok: true };
    if (value.days === 7) return pending.promise;
    return { ok: true, value: usageStatistics(data.filter(chat => value.ids.includes(chat.id)), value.days) };
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  snapshot.preferences.uiLocale = 'en';
  snapshot.sessions = data;
  receive(snapshot);
  document.querySelector('[data-page=history]').click();
  await settle();
  const usage = get('usage-data');
  assert.match(usage.textContent, /Partial cost/);
  assert.match(usage.textContent, /Cost available for 1 of 2 requests/);
  assert.match(usage.textContent, /<example>/);
  assert.equal(usage.querySelector('example'), null);
  assert.equal(get('usage-summary').textContent, '≈121 tokens');
  assert.match(get('history-list').textContent, /21 tokens · ≈\$0.008/);
  const period = get('usage-period');
  Object.defineProperty(period, 'value', { value: '7', writable: true });
  const first = period.onchange();
  period.value = '1';
  await period.onchange();
  pending.resolve({ ok: true, value: usageStatistics(data) });
  await first;
  assert.equal(get('usage-summary').textContent, 'Today · 21 tokens · ≈$0.008');
  assert.doesNotMatch(usage.textContent, /Partial cost|local/);
  const filter = get('history-with-transcript-or-notes');
  filter.checked = true;
  filter.onchange();
  await settle();
  assert.deepEqual(commands.at(-1), ['usage-statistics', { ids: ['one'], days: 1 }]);
  snapshot.preferences.uiLocale = 'ru';
  receive(snapshot);
  await settle();
  assert.match(get('usage-summary').textContent, /Сегодня · 21 токен/);
  snapshot.sessions = [];
  receive(snapshot);
  await settle();
  assert.match(usage.textContent, /За этот период данных нет/);
});

test('the teleprompter combines dropped decks and documents, previews edits and replaces the old script only on request', async () => {
  const { get, window, snapshot, receive, commands, drafts } = openView('panel', command => ({
    ok: true, value: command === 'teleprompter-generate' ? 'Слайд 1\nДобрый день\n\nСлайд 2\nСпасибо' : true,
  }));
  const files = {
    'deck.pptx': { slides: ['Заголовок', 'Итог'] },
    'docs.pdf': { slides: ['Страница 1', 'Страница 2'] },
    '<notes>.md': { text: 'Заметки' },
    'bad.zip': { notice: { key: 'No readable text found.' } },
  };
  const sessionId = snapshot.session.id;
  const reads = [];
  window.artemio.readTeleprompterFile = async (id, file, source) => {
    reads.push([id, file.name, source]);
    return files[file.name];
  };
  get('prompter-toggle').click();
  const manual = get('prompter-input');
  manual.value = 'Мой текст';
  manual.oninput();
  const drop = new window.Event('drop', { bubbles: true, cancelable: true });
  drop.dataTransfer = { types: ['Files'], files: Object.keys(files).map(name => new File([name], name)) };
  manual.dispatchEvent(drop);
  await new Promise(setImmediate);
  assert.deepEqual(reads, Object.keys(files).map(name => [sessionId, name, true]));
  assert.equal(get('prompter-generator').hidden, false);
  assert.equal(get('prompter-generate').disabled, true);
  const list = get('prompter-source-list');
  assert.match(list.textContent, /No readable text found/);
  assert.ok(list.textContent.includes('<notes>.md'));
  assert.equal(list.querySelector('notes'), null);
  list.lastElementChild.querySelector('button').click();
  assert.equal(get('prompter-generate').disabled, false);
  assert.equal(commands.length, 1);
  snapshot.preferences.uiLocale = 'ru';
  receive(snapshot);
  const [deck, pdf] = list.querySelectorAll('input');
  assert.equal(deck.checked, true);
  assert.equal(pdf.checked, false);
  assert.match(list.textContent, /Слайды \(2\)/);
  assert.equal(get('prompter-visuals').checked, true);
  assert.match(get('prompter-privacy').textContent, /снимки слайдов/);
  get('prompter-brief').value = 'Пять минут';
  await get('prompter-generate').onclick();
  assert.deepEqual(commands.at(-1), ['teleprompter-generate', {
    sessionId, slides: ['Заголовок', 'Итог'], documents: ['Страница 1\nСтраница 2', 'Заметки'], brief: 'Пять минут',
    decks: [{ extension: 'pptx', count: 2, bytes: { ...Buffer.from('deck.pptx') } }],
  }]);
  assert.equal(get('prompter-preview').hidden, false);
  assert.equal(get('prompter-use').textContent, 'Заменить текст');
  assert.equal(manual.value, 'Мой текст');
  const draft = get('prompter-draft');
  draft.value += '!';
  draft.oninput();
  get('prompter-manual-mode').click();
  assert.equal(manual.value, 'Мой текст');
  get('prompter-ai-mode').click();
  get('prompter-use').click();
  assert.equal(manual.value, 'Слайд 1\nДобрый день\n\nСлайд 2\nСпасибо!');
  assert.deepEqual(commands.at(-1), ['save-teleprompter', { sessionId, text: manual.value, open: true }]);
  assert.equal(get('prompter-text').textContent, manual.value);
  assert.equal(list.childElementCount, 0);
  assert.equal(draft.value, '');
  assert.deepEqual(drafts, []);
});

test('slide images require a capable model and are omitted when the speaker opts out', async () => {
  const { get, window, snapshot, receive, commands } = openView('panel', () => ({ ok: true }));
  get('prompter-toggle').click();
  get('prompter-ai-mode').click();
  const picker = get('prompter-files');
  const visuals = get('prompter-visuals');
  const generate = get('prompter-generate');
  const add = async text => {
    window.artemio.readTeleprompterFile = async () => ({ slides: [text] });
    picker.files = [{ name: 'Chart.pdf', arrayBuffer: assert.fail }];
    picker.onchange();
    await new Promise(setImmediate);
  };
  await add('Summary');
  visuals.checked = false;
  visuals.onchange();
  assert.doesNotMatch(get('prompter-privacy').textContent, /slide images/);
  await generate.onclick();
  assert.deepEqual(commands.at(-1), ['teleprompter-generate', {
    sessionId: snapshot.session.id, slides: ['Summary'], documents: [], brief: '',
  }]);
  await add('');
  assert.equal(generate.disabled, true);
  visuals.checked = true;
  visuals.onchange();
  assert.equal(generate.disabled, false);
  snapshot.models[0].inputModalities = ['text'];
  receive(snapshot);
  assert.equal(visuals.disabled, true);
  assert.equal(visuals.checked, false);
  assert.equal(generate.disabled, true);
  assert.match(get('prompter-privacy').textContent, /only accepts text/);
});

test('the teleprompter ignores cancelled drafts and clears sources, preferences and pending imports on chat change', async () => {
  const generation = Promise.withResolvers();
  const { get, window, snapshot, receive, commands } = openView('panel', command =>
    command === 'teleprompter-generate' ? generation.promise : { ok: true });
  get('prompter-toggle').click();
  get('prompter-ai-mode').click();
  const picker = get('prompter-files');
  const add = async () => {
    picker.files = [{ name: 'Report.pdf' }];
    picker.onchange();
    await new Promise(setImmediate);
  };
  window.artemio.readTeleprompterFile = async () => ({ slides: ['Report', 'Details'] });
  await add();
  const slides = get('prompter-source-list').querySelector('input');
  assert.equal(slides.checked, true);
  slides.checked = false;
  slides.onchange();
  get('prompter-brief').value = 'Two minutes';
  const pending = get('prompter-generate').onclick();
  assert.deepEqual(commands.at(-1)[1].documents, ['Report\nDetails']);
  assert.deepEqual(commands.at(-1)[1].slides, []);
  get('prompter-cancel').click();
  assert.deepEqual(commands.at(-1), ['teleprompter-cancel', snapshot.session.id]);
  generation.resolve({ ok: true, value: 'Ignore me' });
  await pending;
  assert.equal(get('prompter-preview').hidden, true);
  const reading = Promise.withResolvers();
  window.artemio.readTeleprompterFile = () => reading.promise;
  await add();
  snapshot.session = { ...snapshot.session, id: 'another' };
  receive(snapshot);
  reading.resolve({ text: 'Late import' });
  await new Promise(setImmediate);
  assert.equal(get('prompter-generator').hidden, true);
  assert.equal(get('prompter-source-list').childElementCount, 0);
  assert.equal(get('prompter-brief').value, '');
  assert.equal(get('prompter-draft').value, '');
  assert.equal(get('prompter-input').value, '');
});

test('appending, merging and correcting transcript groups keeps the unchanged prefix and stable row indexes', () => {
  const { get, receive, snapshot: s } = openView('panel');
  const list = get('transcript-lines');
  const line = (key, text) => ({ keys: [key], text, at: 8, source: 'Computer' });
  const lines = s.session.transcriptGroups = [line('a', 'First')];
  receive(s);
  const first = list.firstElementChild;
  lines.push(line('b', '<next>'));
  receive(s);
  assert.ok(first === list.firstElementChild);
  assert.equal(list.lastElementChild.dataset.transcriptIndex, '1');
  assert.equal(list.lastElementChild.querySelector('.transcript-text').textContent, '<next>');
  lines[1].keys.push('c');
  lines[1].text = 'Merged';
  receive(s);
  assert.ok(first === list.firstElementChild);
  assert.equal(list.lastElementChild.querySelector('.transcript-text').textContent, 'Merged');
  lines.splice(1, 0, line('earlier', 'Late arrival'));
  receive(s);
  assert.equal(list.children[1].querySelector('.transcript-text').textContent, 'Late arrival');
  assert.equal(list.children[2].dataset.transcriptIndex, '2');
  lines.splice(1);
  receive(s);
  assert.equal(list.children.length, 1);
  assert.ok(first === list.firstElementChild);
  s.session = { ...s.session, id: 'other' };
  receive(s);
  assert.ok(first !== list.firstElementChild);
});

test('streamed text leaves past answers and answer navigation alone until the turn changes', () => {
  const { get, receive, snapshot: s, delta } = openView('panel');
  const past = Array.from({ length: 60 }, (_, i) => ({ role: 'assistant', text: 'Previous ' + i, state: 'completed' }));
  s.session.messages = [...past, { role: 'assistant', state: 'working', streamId: 7, text: 'New' }];
  receive(s);
  const list = get('messages');
  const first = list.firstElementChild;
  const count = get('answer-count').firstChild;
  const select = list.querySelectorAll.bind(list);
  let scans = 0;
  list.querySelectorAll = selector => { scans++; return select(selector); };
  delta({ sessionId: s.session.id, streamId: 7, list: 'messages', index: 60, offset: 3, chunk: ' text' });
  assert.equal(scans, 0);
  assert.ok(first === list.firstElementChild && count === get('answer-count').firstChild);
  assert.match(list.lastElementChild.querySelector('.markdown').textContent, /New text/);
  s.session.messages[60] = { role: 'assistant', state: 'completed', text: 'New text!' };
  receive(s);
  assert.ok(first === list.firstElementChild);
  assert.match(list.lastElementChild.querySelector('.markdown').textContent, /New text!/);
});

test('response stages show measured intervals only, with localized names in the panel and history', async () => {
  const panel = openView('panel');
  const s = panel.snapshot;
  s.preferences.uiLocale = 'ru';
  s.session.messages = [{ role: 'assistant', state: 'completed', provider: 'codex', text: 'Ready',
    responseTiming: { firstMs: 223, totalMs: 310, preparationMs: 23 }, responseStages: { preparation: 23, provider: 200 } }];
  panel.receive(s);
  await panel.get('messages').onclick({ target: panel.document.querySelector('button.response-provider') });
  const popup = panel.document.querySelector('.response-timing');
  assert.match(popup.textContent, /Время по этапам/);
  assert.match(popup.textContent, /Подготовка запроса0,023 с/);
  assert.doesNotMatch(popup.textContent, /после расшифровки/);
  const dashboard = openView('dashboard', () => ({ ok: true, value: [
    { provider: 'codex', model: 'example', count: 4, first: { median: 100, p95: 150 }, full: { median: 400, p95: 900 },
      profile: {name:'Interview', mode:'interview', range:4000, phase:'reused', effort:'low', spoken:true},
      stages: { preparation: { count: 3, median: 20, p95: 51 } } },
  ] }));
  dashboard.get('history-timing').open = true;
  await dashboard.get('history-timing').ontoggle();
  const data = dashboard.get('timing-data');
  assert.match(data.textContent, /Time by stage/);
  assert.match(data.textContent, /Interview.*Speak answers.*Input tokens.*Reusing an open Codex chat/);
  assert.deepEqual(Array.from(data.querySelector('details').querySelectorAll('td'), cell => cell.textContent),
    ['Request preparation', '3', '20 / 51']);
});

test('panel receives transcript tails, repairs missed updates and resets across chats and windows', async () => {
  const { createPanelTranscript } = require('../src/main/panel-transcript.cjs');
  const { groupTranscript } = require('../src/conversation/transcript-groups.cjs');
  const { window, receive, snapshot:s, get } = openView('panel');
  const stream = createPanelTranscript();
  const lines = s.session.transcript = Array.from({length:80}, (_,i)=>({
    id:'e'+i, text:'Original '+i, source:'Computer', duration:1, at:i*10,
  }));
  function frame(target=1) {
    s.session.transcriptGroups = groupTranscript(lines);
    return structuredClone(stream.encode(s,target));
  }
  receive(frame());
  const unchanged = frame();
  assert.equal(unchanged.session.transcript,undefined);
  assert.deepEqual(Object.keys(unchanged.transcriptPatch),['from']);
  receive(unchanged);
  const list = get('transcript-lines'), original = list.firstElementChild;
  lines[79].text = 'Corrected';
  const correction = frame();
  assert.equal(correction.transcriptPatch.transcript[0],79);
  receive(correction);
  assert.ok(list.firstElementChild === original);
  assert.match(list.lastElementChild.textContent,/Corrected/);
  lines.push({id:'extra', text:'More',source:'Computer',at:791,duration:1});
  const merged = frame();
  assert.equal(merged.transcriptPatch.transcriptGroups[0],79);
  receive(merged);
  assert.match(list.lastElementChild.textContent,/Corrected More/);
  lines[0].text = 'Recovered';
  frame(); // missed during reload
  let repairs=0;
  window.artemio.snapshot=async()=>{repairs++;return structuredClone(s);};
  receive(frame());
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(repairs,1);
  assert.match(list.firstElementChild.textContent,/Recovered/);
  assert.ok(frame(2).session.transcript);
  s.session.id = 'other';
  assert.ok(frame(2).session.transcript);
  s.preferences.uiLocale='ru';
  assert.ok(frame(2).session.transcript);
  stream.reset();
  assert.ok(frame(2).session.transcript);
});

test('long conversations mount the latest rows and restore earlier chat and transcript contents on demand', () => {
  const observers = new Map();
  class Observer {
    constructor(callback, {root}) { observers.set(root.id, callback); }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const { get, snapshot, receive } = openView('panel', undefined, Observer);
  const session = snapshot.session;
  session.messages = Array.from({length:120}, (_,i)=>({role:'assistant',state:'completed',text:'Response '+i}));
  session.transcriptGroups = Array.from({length:120}, (_,i)=>({source:'Computer',at:10*i,text:'Phrase '+i,keys:['e'+i]}));
  receive(snapshot);
  const chat = get('messages'), lines = get('transcript-lines');
  assert.equal(chat.children.length,120);
  assert.equal(lines.children.length,120);
  assert.equal(chat.querySelectorAll('.markdown').length,8);
  assert.equal(lines.querySelectorAll('.transcript-text').length,8);
  assert.match(lines.lastElementChild.textContent,/Phrase 119/);
  session.messages[5].text='Updated answer';
  receive(snapshot);
  for (const [view,list,expected] of [['content',chat,/Updated answer/],['transcript',lines,/Phrase 5/]]) {
    const target = list.children[5];
    assert.equal(target.textContent,'');
    observers.get(view)([{target,isIntersecting:true,boundingClientRect:{bottom:250,height:90}}]);
    assert.match(target.textContent,expected);
  }
  session.messages.length = session.transcriptGroups.length = 12;
  receive(snapshot);
  assert.equal(chat.querySelectorAll('.markdown').length,12);
  assert.equal(lines.querySelectorAll('.transcript-text').length,12);
});
