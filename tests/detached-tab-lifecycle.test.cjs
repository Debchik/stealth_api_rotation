const test = require('node:test');
const assert = require('node:assert/strict');
const TabWindow = require('./helpers/tab-window.cjs');
const { createDetachedTabs } = require('../src/main/windows/detached-tabs.cjs');

function fixture(BrowserWindow = TabWindow) {
  const panel = new TabWindow();
  panel.show();
  panel.setBounds({ x: 510, y: 120, width: 690, height: 500 });
  const session = { id: 'one', draft: 'private', messages: [], transcriptGroups: [] };
  const preferences = { uiLocale: 'en', contentProtection: true, noFocusWhenPrivate: true };
  const actions = [], errors = [];
  const parts = {
    sessions: { active: () => session },
    windows: { state: { win: panel, privacy: { noFocus: true } } },
    settings: { state: { preferences } },
    attachments: { state: {}, openNoteImages: () => ({ async close() {} }) },
    lifecycle: { state: {} }, recording: { state: {} }, answers: { state: {} },
    providers: { state: { connected: true } },
    live: { liveStatus: () => false },
    actions: { async action(...args) { actions.push(args); } },
    presentation: { update() {}, report: error => errors.push(error) },
    panelLayout: { setCompact: value => { panel.compact = value; } },
  };
  const workArea = { x: 0, y: 0, width: 1920, height: 1080 };
  const tabs = createDetachedTabs({ rendererDir: 'renderer', macOS: true }, parts, {
    BrowserWindow, screen: { getDisplayMatching: () => ({ workArea }) },
    bindNavigation() {}, bindDialogTheme() {},
    applyWindowPrivacy(win, editor) { win.protectNotes = editor; },
    showWindow: () => panel.show(),
    rememberFocus: () => () => panel.focus(),
  });
  async function open(view) {
    assert.equal(await tabs.detach(view), true);
    return tabs.tabs.get(view).window;
  }
  return { tabs, open, panel, actions, errors, session, preferences, parts };
}

test('chat commands are scoped to the visible main frame and the original session', async () => {
  const { open, actions, session, preferences, parts, panel } = fixture();
  const chat = await open('chat');
  const command = (...args) => chat.invoke('tab-command', ...args);
  assert.equal(await chat.handlers.get('tab-command')({ senderFrame: {} }, 'send', 'hello'), false);
  for (const [object, key, blocked] of [
    [chat, 'visible', false], [session, 'id', 'other'], [parts.lifecycle.state, 'quitting', true],
    [parts.attachments.state, 'capturing', true], [parts.windows.state, 'interactionLocked', true],
    [parts.live, 'liveStatus', () => true], [parts.recording.state, 'audioBusy', true],
    [parts.answers.state, 'requesting', true],
  ]) {
    const original = object[key];
    object[key] = blocked;
    assert.equal(await command('send', 'hello'), false, key);
    assert.equal(await command('listen'), false, key);
    object[key] = original;
  }
  for (const text of [null, {}, '   ', 'a'.repeat(16001)]) assert.equal(await command('send', text), false);
  assert.equal(await command('screen', 'hello'), false);
  session.attachments = [{ path: '/private' }];
  assert.equal(await command('send', 'hello'), false);
  session.attachments = [];
  parts.answers.state.busy = true;
  assert.equal(await command('send', 'hello'), false);
  parts.answers.state.busy = false;
  parts.providers.state.connected = false;
  assert.equal(await command('send', 'hello'), false);
  assert.deepEqual(actions, []);
  assert.equal(await command('listen'), true);
  parts.providers.state.connected = true;
  preferences.previewRequests = true;
  panel.hide();
  assert.equal(await command('send', '  hello  '), true);
  assert.equal(panel.isVisible(), true);
  assert.deepEqual(actions, [['listen'], ['ask', { kind: 'assist', detached: true, sessionId: 'one', text: 'hello' }]]);
  assert.equal(await command('send', 'a'.repeat(16000)), true);
});

test('detached actions return refusals and report failures without claiming a send', async () => {
  const { open, parts, errors } = fixture();
  const chat = await open('chat');
  parts.actions.action = async () => false;
  assert.equal(await chat.invoke('tab-command', 'send', 'hello'), false);
  assert.equal(await chat.invoke('tab-command', 'listen'), false);
  const failure = new Error('offline');
  parts.actions.action = async () => { throw failure; };
  assert.equal(await chat.invoke('tab-command', 'send', 'hello'), false);
  assert.deepEqual(errors, [failure]);
});

test('streaming updates never leak into another chat, transcript or toolbar', async () => {
  const { tabs, open, session, preferences } = fixture();
  const chat = await open('chat');
  const transcript = await open('transcript');
  const toolbar = await open('toolbar');
  const answer = { sessionId: session.id, list: 'messages', index: 3,
    message: { text: 'Reply\n<followups>["Next?"]</followups>', prompt: 'private' } };
  tabs.delta({ ...answer, sessionId: 'other' });
  tabs.delta({ ...answer, list: 'transcriptReplies' });
  assert.deepEqual(chat.sent, []);
  tabs.delta(answer);
  assert.deepEqual(chat.sent, [['tab-answer', { index: 3, text: 'Reply' }]]);
  assert.deepEqual(transcript.sent, []);
  assert.deepEqual(toolbar.sent, []);
  chat.loading = true;
  tabs.update({ session, preferences, listening: true });
  assert.equal(chat.sent.length, 1);
  assert.equal(toolbar.sent[0][1].listening, true);
  assert.equal('rows' in toolbar.sent[0][1], false);
  assert.equal(transcript.sent[0][1].title, 'Transcript');
  chat.loading = false;
  tabs.update({ session: { ...session, id: 'next', messages: [{ text: 'private' }] }, preferences });
  for (const win of [chat, transcript, toolbar]) {
    assert.equal(win.isDestroyed(), true);
    assert.equal(win.sent.length, 1);
  }
  assert.equal(tabs.tabs.size, 0);
  tabs.delta(answer);
});

test('switching sessions replaces a minimized tab and revokes commands from its old frame', async () => {
  const { open, tabs, parts, preferences, session, actions } = fixture();
  const original = await open('chat');
  preferences.noFocusWhenPrivate = false;
  tabs.applyPrivacy(original);
  assert.equal(original.focusable, true);
  original.minimized = true;
  assert.equal(await open('chat'), original);
  assert.equal(original.isMinimized(), false);
  assert.equal(original.isFocused(), false);
  parts.windows.state.privacy = undefined;
  parts.sessions.active = () => ({ ...session, id: 'next' });
  const next = await open('chat');
  assert.equal(original.isDestroyed(), true);
  assert.equal(next.isFocused(), true);
  assert.equal(await original.invoke('tab-command', 'send', 'old'), false);
  assert.deepEqual(actions, []);
  tabs.close('chat');
  tabs.close('chat');
  assert.equal(next.isDestroyed(), true);
});

test('the toolbar permits only its own commands and cannot hide a request preview or live session', async () => {
  const { open, parts, panel, actions, session } = fixture();
  const bar = await open('toolbar');
  const act = (name, event = bar.event) => bar.webContents.ipc.emit('toolbar-action', event, name);
  act('ask');
  act('screen', { senderFrame: {} });
  for (const [object, key, blocked] of [
    [bar, 'visible', false], [session, 'id', 'other'], [parts.lifecycle.state, 'quitting', true],
    [parts.attachments.state, 'capturing', true], [parts.windows.state, 'interactionLocked', true],
  ]) {
    const original = object[key];
    object[key] = blocked;
    act('screen');
    object[key] = original;
  }
  parts.recording.state.audioBusy = true;
  act('listen');
  parts.recording.state.audioBusy = false;
  parts.answers.state.requesting = true;
  act('listen');
  parts.answers.state.requesting = false;
  parts.live.liveStatus = () => true;
  act('listen');
  act('screen');
  act('show');
  assert.equal(panel.isVisible(), true);
  parts.live.liveStatus = () => false;
  parts.answers.state.requestPreview = {};
  act('show');
  assert.equal(panel.isVisible(), true);
  parts.answers.state.requestPreview = undefined;
  act('show');
  assert.equal(panel.isVisible(), false);
  act('show');
  assert.equal(panel.isVisible(), true);
  for (const name of ['listen', 'screen', 'toggle-privacy']) act(name);
  assert.deepEqual(actions, [['screen'], ['listen'], ['screen'], ['toggle-privacy']]);
});

test('the session, capture lock and window lifetime are rechecked after loading', async () => {
  for (const reason of ['switch', 'capture', 'close', 'failure']) {
    const load = Promise.withResolvers();
    const { tabs, session, parts } = fixture(class extends TabWindow { loadFile() { return load.promise; } });
    const opening = tabs.detach('chat');
    const win = tabs.tabs.get('chat').window;
    assert.equal(await tabs.detach('chat'), true);
    assert.equal(win.isVisible(), false);
    if (reason === 'switch') session.id = 'other';
    if (reason === 'capture') parts.attachments.state.capturing = true;
    if (reason === 'close') tabs.close('chat');
    if (reason === 'failure') {
      load.reject(new Error('load failed'));
      await assert.rejects(opening, /load failed/);
    } else {
      load.resolve();
      assert.equal(await opening, false);
    }
    assert.equal(win.isDestroyed(), true);
    assert.equal(tabs.tabs.size, 0);
  }
});

test('screen capture restores only visible surviving windows without taking focus', async () => {
  const { tabs, open, parts } = fixture();
  const chat = await open('chat');
  const transcript = await open('transcript');
  const toolbar = await open('toolbar');
  assert.equal(chat.skipTaskbar, true);
  assert.equal(chat.focusable, false);
  assert.equal(chat.protectNotes, false);
  transcript.minimized = true;
  const restore = tabs.hideForCapture();
  assert.equal(chat.isVisible(), false);
  assert.equal(toolbar.isVisible(), false);
  assert.equal(transcript.isVisible(), true);
  toolbar.webContents.emit('render-process-gone');
  restore();
  assert.equal(chat.isVisible(), true);
  assert.equal(chat.isFocused(), false);
  assert.equal(toolbar.isVisible(), false);
  const duringQuit = tabs.hideForCapture();
  parts.lifecycle.state.quitting = true;
  duringQuit();
  assert.equal(chat.isVisible(), false);
});

test('hiding the notepad during capture keeps it hidden until the next shortcut', async () => {
  const { tabs, panel, session, preferences } = fixture();
  panel.hide();
  assert.equal(await tabs.detach('chat'), false);
  assert.equal(await tabs.toggleNotepad(), true);
  const editor = tabs.tabs.get('notepad').window;
  assert.equal(editor.protectNotes, true);
  assert.equal(editor.focusable, true);
  assert.equal(editor.isFocused(), true);
  const restore = tabs.hideForCapture();
  assert.equal(await tabs.toggleNotepad(), true);
  restore();
  assert.equal(editor.isVisible(), false);
  await tabs.toggleNotepad();
  assert.equal(editor.isFocused(), true);
  assert.equal(editor.sent.at(-1)[1].resume, true);
  tabs.update({ session, preferences });
  assert.deepEqual(editor.sent.at(-1), ['tab-content', { locale: 'en' }]);
  editor.webContents.ipc.emit('hide-notepad', editor.event);
  assert.equal(panel.isFocused(), true);
  assert.equal(editor.isVisible(), false);
  assert.equal(editor.isDestroyed(), false);
});

test('a second shortcut while loading leaves the editor hidden and keeps the original session', async () => {
  const { tabs } = fixture();
  const opening = tabs.toggleNotepad();
  const editor = tabs.tabs.get('notepad').window;
  assert.equal(tabs.toggleNotepad(), true);
  assert.equal(await opening, true);
  assert.equal(editor.isVisible(), false);
  assert.equal(editor.isDestroyed(), false);
});

test('docking only accepts the main frame and cannot interrupt capture', async () => {
  const { open, panel, parts } = fixture();
  const chat = await open('chat');
  panel.hide();
  chat.webContents.ipc.emit('dock-tab', { senderFrame: {} });
  parts.attachments.state.capturing = true;
  chat.webContents.ipc.emit('dock-tab', chat.event);
  assert.equal(chat.isDestroyed(), false);
  assert.equal(panel.isVisible(), false);
  parts.attachments.state.capturing = false;
  chat.webContents.ipc.emit('dock-tab', chat.event);
  assert.equal(chat.isDestroyed(), true);
  assert.equal(panel.compact, false);
  assert.equal(panel.isVisible(), true);
  assert.deepEqual(panel.sent, [['navigate', { dock: 'chat' }]]);
});
