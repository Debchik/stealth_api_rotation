const { test } = require('node:test');
const assert = require('node:assert/strict');
const scenario = require('./helpers/app-scenario.cjs');
const { tabContent } = require('../src/main/windows/detached-tabs.cjs');

test('only the panel can detach a known view and captures block new windows', async () => {
  const app = scenario({ BrowserWindow: class { constructor() { assert.fail('Unexpected window'); } } });
  const action = app.ipc.get('action');
  for (const command of ['detach-view', 'dock-view']) {
    assert.equal((await action({ sender: {} }, command, 'chat')).ok, false);
  }
  const panel = { sender: app.run('win.webContents') };
  for (const view of ['settings', '../dashboard', null, ['chat']]) {
    const result = await action(panel, 'detach-view', view);
    assert.ok(result.ok && result.value === false);
  }
  app.run('capturing = true');
  assert.equal((await action(panel, 'detach-view', 'chat')).value, false);
  assert.deepEqual(app.snapshot().detachedViews, []);
});

test('each reader gets just the displayed text, thumbnails and labels of its own tab', () => {
  const snapshot = {
    session: {
      id: 'private-id', draft: 'private-draft', notes: 'private-notes',
      messages: [
        { role: 'user', text: 'Question', prompt: 'private-prompt', images: [{ preview: 'thumbnail', path: 'private-path' }] },
        { role: 'assistant', text: '', state: 'failed', error: { key: 'Answer stopped' } },
      ],
      transcriptGroups: [{ source: 'Computer', text: 'Speech', at: 1, keys: ['private-key'] }],
    },
    preferences: { uiLocale: 'ru', contentProtection: true, shortcuts: { listen: 'private-shortcut' } },
    account: 'private-account',
  };
  const chat = tabContent('chat', snapshot);
  const transcript = tabContent('transcript', snapshot);
  assert.equal(chat.title, 'Чат');
  assert.equal(chat.rows[0].text, 'Question');
  assert.deepEqual(chat.rows[0].images, ['thumbnail']);
  assert.equal(typeof chat.rows[1].text, 'string');
  assert.equal(transcript.rows[0].text, 'Speech');
  assert.equal(transcript.locked, true);
  assert.doesNotMatch(JSON.stringify(chat), /private-|Speech/);
  assert.doesNotMatch(JSON.stringify(transcript), /private-|Question|thumbnail/);
});

test('detached chat keeps partial answers and distinguishes empty, pending and stopped replies', () => {
  const messages = [
    { role: 'user', text: 'Question', images: [{ preview: 'thumbnail' }, { path: 'local-only' }] },
    { role: 'user', text: 'Follow up', image: 'legacy-thumbnail' },
    { role: 'user', text: 'Text only' },
    { role: 'assistant', state: 'working' },
    { role: 'assistant', state: 'completed', text: '' },
    { role: 'assistant', state: 'interrupted', text: 'Partial' },
    { role: 'assistant', state: 'failed' },
    { role: 'assistant', state: 'failed', text: 'Draft', error: { key: 'Answer stopped' } },
  ];
  const chat = tabContent('chat', { preferences: { uiLocale: 'en' }, session: { messages } });
  assert.equal(chat.empty, 'Ready for your next question');
  assert.deepEqual(chat.rows.slice(0, 3), [
    { label: 'Me', text: 'Question', images: ['thumbnail'] },
    { label: 'Me', text: 'Follow up', images: ['legacy-thumbnail'] },
    { label: 'Me', text: 'Text only', images: [] },
  ]);
  assert.deepEqual(chat.rows.slice(3), [
    'Generating answer…', 'Nothing to add right now.', 'Partial\n\nAnswer stopped',
    'Something went wrong. Try again.', 'Draft\n\nAnswer stopped',
  ].map(text => ({ label: 'Assistant', answer: true, text })));
});

test('a detached transcript distinguishes idle recording from waiting for speech', () => {
  const snapshot = { preferences: { uiLocale: 'en' }, session: { transcriptGroups: [] } };
  const idle = tabContent('transcript', snapshot);
  assert.equal(idle.title, 'Transcript');
  assert.equal(idle.empty, 'Recording is off');
  const listening = tabContent('transcript', { ...snapshot, listening: true });
  assert.equal(listening.empty, 'Listening · waiting for speech…');
});

test('detached chat separates capture, recording and send restrictions', () => {
  const chat = overrides => tabContent('chat', {
    preferences: { uiLocale: 'en' }, session: { messages: [] }, connected: true, ...overrides,
  });
  const ready = chat();
  for (const flag of ['disabled', 'audioDisabled', 'sendDisabled', 'pendingFiles', 'locked']) {
    assert.equal(ready[flag], false, flag);
  }
  for (const flag of ['capturing', 'interactionLocked']) assert.equal(chat({ [flag]: true }).disabled, true, flag);
  for (const flag of ['live', 'requesting', 'audioBusy']) assert.equal(chat({ [flag]: true }).audioDisabled, true, flag);
  assert.equal(chat({ busy: true }).sendDisabled, true);
  assert.equal(chat({ connected: false }).sendDisabled, true);
  const attached = chat({ session: { messages: [], attachments: [{ path: 'private-path' }] } });
  assert.equal(attached.pendingFiles, true);
  assert.equal(attached.sendDisabled, true);
  assert.doesNotMatch(JSON.stringify(attached), /private-path/);
});

test('a detached text submission does not capture the screen, change the panel draft or consume pending files', async () => {
  const app = scenario();
  const chat = app.chat();
  chat.draft = 'unsent';
  chat.attachments = [{ id: 'later', kind: 'document', text: 'not sent', name: 'file.txt' }];
  app.application.settings.state.preferences.screenUse = true;
  app.application.attachments.captureScreen = () => assert.fail('Unexpected capture');
  app.application.windows.showWindow = () => assert.fail('Unexpected focus change');
  await app.action('ask', { detached: true, text: 'From another window', sessionId: chat.id });
  assert.equal(chat.draft, 'unsent');
  assert.equal(chat.attachments.length, 1);
  assert.equal(chat.messages[0].text, 'From another window');
  assert.doesNotMatch(chat.messages[0].prompt, /not sent/);
  app.complete({ text: 'Done' });
});
