const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const createPanelDOM = require('./helpers/panel-dom.cjs');
const scenario = require('./helpers/app-scenario.cjs');
const { parsePlan } = require('../src/main/meeting-tracker.cjs');

async function meeting(text = '# Delivery\nBudget\nDate') {
  const app = scenario();
  const sessionId = app.chat().id;
  const panel = { sender: app.run('fakeWin.webContents') };
  const action = app.ipc.get('action');
  async function send(name, payload) {
    const result = await action(panel, name, payload);
    assert.ok(result.ok, result.error);
    return result.value;
  }
  const plan = text => send('tracker-plan', { sessionId, text });
  const mark = (index, done) => send('tracker-mark', { sessionId, index, done });
  const automatic = enabled => send('tracker-auto', { sessionId, enabled });
  const check = () => send('tracker-check', sessionId);
  const agenda = () => app.snapshot().session.agenda;
  const status = () => app.snapshot().tracker;
  const requests = [];
  app.codex.generateText = async request => {
    requests.push(JSON.parse(request.text));
    return '[]';
  };
  assert.equal(await plan(text), true);
  return { app, sessionId, plan, mark, automatic, check, status, agenda, requests };
}

test('meeting plan validates limits, deduplicates titles within a stage and issues distinct IDs', () => {
  const long = 'a'.repeat(300);
  const sixty = Array.from({ length: 60 }, (_, i) => String(i)).join('\n');
  for (const invalid of [null, {}, '# Only a header', long + 'b', sixty + '\n61', ' '.repeat(20001)]) {
    assert.throws(() => parsePlan(invalid), /60 items/);
  }
  assert.equal(parsePlan(long).length, 1);
  assert.equal(parsePlan(sixty).length, 60);
  assert.deepEqual(parsePlan('  \n'), []);
  const previous = [{ stage: 'First', text: 'Date', done: true, source: 'line' }];
  const parsed = parsePlan(' # First\r\nDate \nDate\n\n## Second\nDate\nBudget', previous);
  assert.ok(parsed.every(row => typeof row.id === 'string' && row.id));
  assert.equal(new Set(parsed.map(row => row.id)).size, 3);
  assert.deepEqual(parsed.map(({ id: _id, ...row }) => row), [
    ...previous, { stage: 'Second', text: 'Date', done: false }, { stage: 'Second', text: 'Budget', done: false },
  ]);
  const ids = parsed.map(row => row.id);
  assert.throws(() => parsePlan('Date\nDate', parsed, ids), /distinct topic titles/);
  const renamed = parsePlan('# Alpha\nDate\n# Beta\nDate\nAmount', parsed, [null, ids[0], null, ids[1], ids[2]]);
  assert.deepEqual(renamed.map(item => item.id), ids);
  assert.equal(renamed[0].source, 'line');
});

test('tracker IPC is panel-only, rejects stale sessions and protects manual marks', async () => {
  const { app, sessionId, mark, plan, check, agenda, requests } = await meeting();
  const dashboard = { sender: app.run('(dashboard = {...fakeWin, webContents: {send() {}}}).webContents') };
  for (const name of ['tracker-plan', 'tracker-mark', 'tracker-auto', 'tracker-check']) {
    const result = await app.ipc.get('action')(dashboard, name, { sessionId });
    assert.equal(result.ok, false);
  }
  assert.equal(await app.action('tracker-plan', { sessionId: 'stale', text: 'Replacement' }), false);
  assert.equal(await app.action('tracker-check', 'stale'), false);
  assert.equal(await check(), false);
  assert.equal(await mark('0', true), false);
  assert.equal(await mark(10, true), false);
  assert.equal(await mark(0, 'true'), false);
  assert.equal(await mark(0, true), true);
  await plan('# Delivery\nDate\nBudget');
  assert.equal(agenda()[1].done, true);
  app.speak('Generated voice', { id: 'excluded', duringVoicePlayback: true });
  app.speak('We ship on Friday.', { id: 'date' });
  assert.equal(await check(), true);
  assert.deepEqual(requests, [{
    items: [{ stage: 'Delivery', text: 'Date' }],
    entries: ['We ship on Friday.'],
  }]);
  assert.equal(app.calls.length, 0);
});

test('manual check validates source pairs and indexes remaining questions for each batch', async () => {
  const { app, check, agenda } = await meeting();
  const ids = agenda().map(item => item.id);
  app.speak('x'.repeat(1200), { id: 'long' });
  for (let i = 1; i <= 100; i++) app.speak('Entry ' + i, { id: 'id' + i });
  const batches = [];
  app.codex.generateText = async request => {
    batches.push(JSON.parse(request.text));
    return batches.length === 1 ?
      '```json\n[null,[1],[1,-1],[1,100],[1,2,3],["1",0],[1,1.5],[0,99],[0,0]]\n```' : '[[0,0]]';
  };
  assert.equal(await check(), true);
  assert.equal(batches.length, 2);
  assert.equal(batches[0].entries.length, 100);
  assert.equal(batches[0].entries[0].length, 1000);
  assert.deepEqual(batches[1], { items: [{ stage: 'Delivery', text: 'Date' }], entries: ['Entry 100'] });
  assert.deepEqual(agenda(), [
    { id: ids[0], stage: 'Delivery', text: 'Budget', done: true, source: 'id99' },
    { id: ids[1], stage: 'Delivery', text: 'Date', done: true, source: 'id100' },
  ]);
  assert.equal(await check(), false);
});

test('stale tracker results cannot re-mark manual edits or revive deleted sources', async () => {
  const { app, check, mark, status, agenda } = await meeting();
  const ids = agenda().map(item => item.id);
  app.speak('Amount decided.', { id: 'amount' });
  app.speak('Date decided.', { id: 'date' });
  const pending = Promise.withResolvers();
  app.codex.generateText = () => pending.promise;
  const response = check();
  assert.equal(status().checking, true);
  assert.equal(await check(), false);
  await mark(0, true);
  await mark(0, false);
  app.chat().transcript.pop();
  pending.resolve('[[0,0],[1,1]]');
  await response;
  assert.equal(status().checking, false);
  assert.deepEqual(agenda(), [
    { id: ids[0], stage: 'Delivery', text: 'Budget', done: false, manual: true },
    { id: ids[1], stage: 'Delivery', text: 'Date', done: false },
  ]);
});

test('changing the plan or switching sessions aborts an in-flight check and drops a late response', async () => {
  for (const mode of ['edit', 'switch']) {
    const { app, plan, check, status } = await meeting();
    app.speak('Approved.', { id: 'line' });
    const previous = app.chat();
    const pending = Promise.withResolvers();
    let signal;
    app.codex.generateText = request => {
      signal = request.signal;
      return pending.promise;
    };
    const response = check();
    if (mode === 'edit') await plan('# Delivery\nBudget\nScope');
    else await app.action('new');
    assert.equal(signal.aborted, true);
    pending.resolve('[[0,0]]');
    assert.equal(await response, false);
    assert.equal(status().checking, false);
    assert.equal(previous.agenda[0].done, false);
  }
});

test('request previews disable automatic checks and require explicit consent for manual checks', async () => {
  const { app, check, automatic, status, requests } = await meeting();
  app.speak('Budget is set.', { id: 'budget' });
  app.run('preferences.previewRequests = true');
  assert.equal(await automatic(true), false);
  for (const send of [false, true]) {
    const response = check();
    const { id } = app.run('requestPreview');
    assert.equal(requests.length, 0);
    await app.action('resolve-request-preview', { id, send });
    assert.equal(await response, send);
    assert.equal(status().checking, false);
    assert.equal(requests.length, Number(send));
  }
});

test('automatic checks run after 15 seconds or five new lines, preserving five lines of context', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, sessionId, automatic, requests, status } = await meeting();
  app.run('listening = true; sessionRunning = true');
  const speak = at => app.audio.emit('transcript', { sessionId, source: 'Computer', text: 'Meeting topic ' + at, at });
  assert.equal(await automatic(true), true);
  speak(1);
  t.mock.timers.tick(14999);
  assert.equal(requests.length, 0);
  t.mock.timers.tick(1);
  await nextTurn();
  assert.equal(requests.length, 1);
  for (let i = 2; i <= 6; i++) speak(i);
  t.mock.timers.tick(0);
  await nextTurn();
  assert.equal(requests[1].entries.length, 6);
  app.run('busy = true');
  speak(7);
  t.mock.timers.tick(15000);
  assert.equal(requests.length, 2);
  app.run('busy = false');
  t.mock.timers.tick(15000);
  await nextTurn();
  assert.deepEqual(requests[2].entries, [2, 3, 4, 5, 6, 7].map(i => 'Meeting topic ' + i));
  assert.deepEqual(status(), { automatic: true, checking: false });
  speak(8);
  await automatic(false);
  t.mock.timers.tick(15000);
  assert.equal(requests.length, 3);
});

test('invalid model output and a model switch both prevent stale automatic updates', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, automatic, status, agenda } = await meeting();
  app.speak('A budget was approved.', { id: 'approved' });
  app.codex.generateText = async () => '{"done":true}';
  await automatic(true);
  t.mock.timers.tick(15000);
  await nextTurn();
  assert.deepEqual(status(), { automatic: false, checking: false });
  assert.equal(agenda()[0].done, false);
  assert.match(app.snapshot().problem, /meeting progress/);

  const pending = Promise.withResolvers();
  app.codex.generateText = () => pending.promise;
  await automatic(true);
  t.mock.timers.tick(15000);
  assert.equal(status().checking, true);
  app.run("selectedModel = 'different-model'");
  pending.resolve('[[0,0]]');
  await nextTurn();
  assert.deepEqual(status(), { automatic: false, checking: false });
  assert.equal(agenda()[0].done, false);
});

test('plan editor, progress, evidence links and manual checkboxes use current panel IPC state', async () => {
  const { app } = await meeting('');
  const { window, document } = createPanelDOM();
  const file = require.resolve('../src/renderer/panel/meeting-tracker.js');
  runInNewContext(readFileSync(file, 'utf8'), { window, document }, { filename: file });
  const $ = id => document.getElementById(id);
  const panel = { sender: app.run('fakeWin.webContents') };
  const links = [];
  const tracker = window.createArtemioMeetingTracker({
    $, t: key => key, showEntry: source => links.push(source),
    act: (name, payload) => app.ipc.get('action')(panel, name, payload),
  });
  const refresh = () => tracker.render(app.snapshot());
  refresh();
  assert.equal($('tracker-editor').hidden, false);
  const plan = '# Scope\nLaunch <date>\nBudget';
  const picker = $('tracker-file');
  picker.files = [{ name: 'agenda.md', size: 60, text: async () => '# Scope\r\n- [ ] Launch <date>\n2. Budget' }];
  await picker.onchange();
  assert.equal($('tracker-plan').value, plan);
  picker.files = [{ name: 'bad.txt', size: 80001 }];
  await picker.onchange();
  assert.equal($('tracker-error').hidden, false);
  refresh();
  assert.equal($('tracker-plan').value, plan);
  await $('tracker-save').onclick();
  refresh();
  assert.equal($('tracker-editor').hidden, true);
  assert.equal($('tracker-count').textContent, '0 / 2');
  assert.equal($('tracker-check').disabled, true);
  assert.equal($('tracker-stages').querySelector('date'), null);
  assert.match($('tracker-stages').textContent, /Launch <date>/);
  app.speak('We launch tomorrow.', { id: 'launch' });
  app.codex.generateText = async () => '[[0,0]]';
  refresh();
  assert.equal($('tracker-check').disabled, false);
  await $('tracker-check').onclick();
  refresh();
  assert.equal($('tracker-count').textContent, '1 / 2');
  assert.equal($('tracker-percent').textContent, '50%');
  assert.equal($('tracker-stages').querySelector('summary').textContent, 'Scope · 1/2');
  $('tracker-stages').querySelector('.tracker-item button').onclick();
  assert.deepEqual(links, ['launch']);
  const group = $('tracker-stages').querySelector('details');
  group.open = false;
  const budget = group.querySelector('[data-topic="1"]');
  budget.checked = true;
  await budget.onchange();
  refresh();
  assert.equal($('tracker-check').disabled, true);
  assert.equal($('tracker-stages').querySelector('details').open, false);
  assert.equal($('tracker-count').textContent, '2 / 2');
  const second = $('tracker-stages').querySelectorAll('.tracker-item')[1];
  second.querySelector('button').onclick();
  const select = second.querySelector('select');
  assert.equal(select.lastElementChild.value, 'launch');
  select.lastElementChild.selected = true;
  await select.onchange();
  refresh();
  assert.equal(app.snapshot().session.agenda[1].source, 'launch');
  const reopened = $('tracker-stages').querySelector('[data-topic="1"]');
  reopened.checked = false;
  await reopened.onchange();
  assert.equal(app.snapshot().session.agenda[1].source, 'launch');
  refresh();
  assert.equal($('tracker-count').textContent, '1 / 2');
  assert.equal($('tracker-check').disabled, true);
  $('tracker-edit').onclick();
  assert.equal($('tracker-plan').value, plan);
  $('tracker-cancel').onclick();
  const [date, amount] = app.snapshot().session.agenda;
  const draft = $('tracker-plan');
  let selected;
  draft.setSelectionRange = (start, end) => { selected = draft.value.slice(start, end); };
  $('tracker-stages').querySelectorAll('.tracker-item')[1].lastElementChild.onclick();
  assert.equal(selected, 'Budget');
  for (const text of ['# Scope\nLaunch <date>\n', '# Scope\nLaunch <date>\nApprove funding',
    '# Scope\nStart recruiting\nApprove funding', '# Staffing\nNew topic\nStart recruiting\nApprove funding']) {
    draft.value = text;
    draft.oninput();
  }
  await $('tracker-save').onclick();
  refresh();
  const [newTopic, renamedDate, renamedAmount] = app.snapshot().session.agenda;
  assert.equal(newTopic.done, false);
  assert.notEqual(newTopic.id, date.id);
  assert.notEqual(newTopic.id, amount.id);
  assert.deepEqual(renamedDate, { ...date, stage: 'Staffing', text: 'Start recruiting' });
  assert.deepEqual(renamedAmount, { ...amount, stage: 'Staffing', text: 'Approve funding' });
  $('tracker-edit').onclick();
  picker.files = [{ name: 'other.txt', size: 30, text: async () => 'Alpha\nBeta\nGamma' }];
  await picker.onchange();
  await $('tracker-save').onclick();
  refresh();
  assert.ok(app.snapshot().session.agenda.every(row => !row.manual && !row.done && !row.source));
  $('tracker-edit').onclick();
  await app.action('new');
  refresh();
  assert.equal($('tracker-plan').value, '');
  assert.equal($('tracker-stages').childElementCount, 0);
});

test('manually reopened topics stay out of automatic and explicit provider requests', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, mark, check, automatic, requests, agenda } = await meeting();
  app.speak('Budget and date confirmed.', { id: 'source' });
  await mark(0, true);
  await mark(0, false);
  await check();
  assert.deepEqual(requests[0].items, [{ stage: 'Delivery', text: 'Date' }]);
  await mark(1, true);
  await automatic(true);
  t.mock.timers.tick(15000);
  await nextTurn();
  assert.equal(await check(), false);
  assert.equal(requests.length, 1);
  assert.equal(agenda()[0].done, false);
});

test('a provider ignoring cancellation does not block or finish the replacement check', async () => {
  const { app, plan, check, status, agenda } = await meeting();
  app.speak('This topic was covered.', { id: 'evidence' });
  const old = Promise.withResolvers();
  const current = Promise.withResolvers();
  app.codex.generateText = () => old.promise;
  const first = check();
  await plan('New topic');
  assert.equal(status().checking, false);
  app.codex.generateText = () => current.promise;
  const second = check();
  old.resolve('[[0,0]]');
  assert.equal(await first, false);
  assert.equal(status().checking, true);
  assert.equal(agenda()[0].done, false);
  current.resolve('[[0,0]]');
  assert.equal(await second, true);
  assert.equal(status().checking, false);
  assert.equal(agenda()[0].source, 'evidence');
});

test('history transfer remaps agenda evidence and preserves manual decisions', async () => {
  const { exportData, readData, importChats } = require('../src/main/transfer-format.cjs');
  const { app, mark, check, agenda } = await meeting();
  app.speak('The budget was approved.');
  app.speak('Voice playback.', { duringVoicePlayback: true });
  app.codex.generateText = async () => '[[0,0]]';
  await check();
  await mark(1, true);
  const parts = { presentation: { ui: app.run('ui') } };
  const data = { ...exportData(parts, [app.chat()]), images: [] };
  const [chat] = readData(JSON.parse(JSON.stringify(data)), 'history').chats;
  const [restored] = importChats([chat], new Set([0]), app.run('sessionRecord'), new Map(), new Map(), files => files);
  assert.deepEqual(restored.agenda.map(row => row.id), agenda().map(row => row.id));
  assert.notEqual(restored.transcript[0].id, agenda()[0].source);
  assert.equal(restored.agenda[0].source, restored.transcript[0].id);
  assert.equal(restored.transcript[1].duringVoicePlayback, true);
  assert.equal(restored.agenda[1].manual, true);
  assert.equal(restored.agenda[1].done, true);
  delete data.chats[0].agenda[0].id;
  const [legacy] = readData(JSON.parse(JSON.stringify(data)), 'history').chats;
  assert.ok(legacy.agenda[0].id);
  assert.notEqual(legacy.agenda[0].id, legacy.agenda[1].id);
  assert.equal(legacy.agenda[0].source, agenda()[0].source);
});

test('late transcript insertions are checked even when they precede the previous context window', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, sessionId, automatic, requests } = await meeting();
  app.run('listening = true; sessionRunning = true');
  const speak = at => app.audio.emit('transcript', { sessionId, source: 'Computer', text: 'Topic ' + at, at });
  await automatic(true);
  for (let n = 2; n < 13; n++) speak(n);
  t.mock.timers.tick(0);
  await nextTurn();
  assert.equal(requests.length, 1);
  speak(1);
  t.mock.timers.tick(15000);
  await nextTurn();
  assert.deepEqual(requests[1].entries, ['Topic 1']);
});

test('enabling request preview revokes automatic tracking until the user opts in again', async () => {
  const { app, automatic, status } = await meeting();
  assert.equal(await automatic(true), true);
  await app.action('preferences', { previewRequests: true });
  await app.action('preferences', { previewRequests: false });
  assert.equal(status().automatic, false);
  app.run('connected = false');
  assert.equal(await automatic(true), false);
});

test('edits preserve automatic tracking and manual evidence, but reject unknown sources', async () => {
  const { app, plan, automatic, status, agenda, sessionId, mark } = await meeting();
  app.speak('Confirmed.', { id: 'real' });
  const bind = source => app.action('tracker-mark', { sessionId, index: 0, done: true, source });
  assert.equal(await bind('stale'), false);
  assert.equal(await bind('real'), true);
  await mark(0, false);
  await mark(0, true);
  await automatic(true);
  await plan('# Delivery\nBudget\nDate\nNext call');
  assert.equal(status().automatic, true);
  assert.equal(agenda()[0].source, 'real');
  assert.equal(await bind(null), true);
  assert.equal(agenda()[0].source, undefined);
  await plan('');
  assert.equal(status().automatic, false);
});

test('marks and evidence follow the topic ID through renames and reordering, never an old row index', async () => {
  const { app, plan, sessionId, agenda } = await meeting();
  app.speak('Confirmed.', { id: 'real' });
  const [budget, date] = agenda();
  const mark = (id, done) => app.action('tracker-mark', { sessionId, id, index: 0, done, source: 'real' });
  assert.equal(await mark(budget.id, true), true);
  const original = agenda()[0];
  await plan('# Delivery\nBudget.\nDate');
  assert.deepEqual(agenda()[0], { ...original, text: 'Budget.' });
  await plan('# Approval\nDate\nFinancial terms');
  assert.deepEqual(agenda()[1], { ...original, stage: 'Approval', text: 'Financial terms' });
  assert.equal(agenda()[0].id, date.id);
  assert.equal(await mark(budget.id, false), true);
  assert.equal(agenda()[1].done, false);
  assert.equal(agenda()[1].source, 'real');
  assert.equal(agenda()[0].manual, undefined);
  await plan('# Approval\nDate');
  assert.equal(await mark(budget.id, true), false);
  assert.equal(agenda()[0].done, false);
});

test('a 205-entry meeting is not resent for reorders or renames, and only new topics need backfill', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, plan, sessionId, requests, automatic, status } = await meeting();
  const tick = async () => { t.mock.timers.tick(15000); await nextTurn(); };
  for (let i = 1; i <= 205; i++) app.speak('Line ' + i);
  await automatic(true);
  await tick();
  assert.deepEqual(requests.map(r => r.entries.length), [100, 100, 5]);
  await plan('# Delivery\nDate\nBudget');
  await tick();
  await plan('# Delivery\nDate\nBudget.');
  await automatic(true);
  await tick();
  assert.equal(requests.length, 3);
  assert.equal(status().automatic, true);
  await plan('# Delivery\nDate\nBudget.\nOwner');
  await tick();
  assert.equal(requests.length, 6);
  for (const request of requests.slice(3)) assert.deepEqual(request.items, [{ stage: 'Delivery', text: 'Owner' }]);
  app.run('listening = true; sessionRunning = true');
  app.audio.emit('transcript', { sessionId, source: 'Computer', text: 'Line 206', at: 206 });
  await tick();
  assert.equal(requests.length, 7);
  assert.deepEqual(requests[6].entries, [201, 202, 203, 204, 205, 206].map(n => 'Line ' + n));
  assert.deepEqual(requests[6].items.map(item => item.text), ['Date', 'Budget.', 'Owner']);
});

test('reordering during a check applies the original response indices to the correct topics', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, agenda, plan, automatic, status } = await meeting();
  app.speak('Budget confirmed.', { id: 'evidence' });
  const result = Promise.withResolvers();
  let requests = 0;
  app.codex.generateText = () => { requests++; return result.promise; };
  await automatic(true);
  t.mock.timers.tick(15000);
  assert.equal(status().checking, true);
  await plan('# Delivery\nDate\nBudget');
  assert.equal(status().checking, true);
  result.resolve('[[0,0]]');
  await nextTurn();
  t.mock.timers.tick(15000);
  await nextTurn();
  assert.equal(requests, 1);
  assert.equal(agenda()[1].source, 'evidence');
  assert.equal(agenda()[0].done, false);
});

test('editing a running automatic check retains successfully processed batches', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, plan, automatic, status } = await meeting();
  for (let i = 1; i <= 205; i++) app.speak('Line ' + i);
  const delayed = Promise.withResolvers();
  const requests = [];
  app.codex.generateText = async request => {
    requests.push(JSON.parse(request.text));
    return requests.length === 2 ? delayed.promise : '[]';
  };
  await automatic(true);
  t.mock.timers.tick(0);
  await nextTurn();
  assert.equal(requests.length, 2);
  await plan('# Delivery\nBudget.\nDate');
  t.mock.timers.tick(0);
  await nextTurn();
  delayed.resolve('[[0,0]]');
  await nextTurn();
  assert.deepEqual(status(), { automatic: true, checking: false });
  assert.equal(requests.length, 4);
  assert.equal(requests[2].entries[0], 'Line 96');
  assert.equal(requests[3].entries.at(-1), 'Line 205');
  assert.equal(app.chat().agenda[0].done, false);
});

test('an older history gains unique topic IDs once and keeps them on reload', async t => {
  const { HistoryStore } = require('../src/main/history-store.cjs');
  const agenda = [
    { stage: '', text: 'Budget', done: true, source: 'ev', manual: true },
    { stage: '', text: 'Date', done: false, id: 'existing-id' },
    { stage: '', text: 'Owner', done: false, id: 'existing-id' },
  ];
  const directory = await require('./helpers/test-directory.cjs')(t, 'tracker-history');
  const legacy = { sessions: [{ messages: [], agenda, transcript: [{ id: 'ev', source: 'Computer', text: 'OK' }] }] };
  await require('node:fs/promises').writeFile(require('node:path').join(directory, 'history.json'), JSON.stringify(legacy));
  const store = new HistoryStore(directory);
  t.after(() => store.close());
  const state = await store.load({});
  const items = state.sessions[0].agenda;
  assert.ok(items[0].id);
  assert.equal(items[1].id, 'existing-id');
  assert.equal(new Set(items.map(item => item.id)).size, 3);
  assert.deepEqual(items[0], { ...agenda[0], id: items[0].id });
  await store.write(state);
  assert.deepEqual((await store.load({})).sessions[0].agenda, items);
});
