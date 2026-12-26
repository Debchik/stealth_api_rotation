const assert = require('node:assert/strict');
const test = require('node:test');
const { requestUsage, usageStatistics } = require('../src/conversation/request-usage.cjs');
const { estimateTokens } = require('../src/conversation/context-budget.cjs');
const { branchMessages } = require('../src/conversation/branches.cjs');
const { usageCost, usageSummary } = require('../src/shared/i18n.js');
const scenario = require('./helpers/app-scenario.cjs');

const reported = { inputTokens: 2000, cachedInputTokens: 1000, outputTokens: 100 };

test('provider counts take precedence, cache reads are a subset, and a known zero differs from an unknown price', () => {
  const answer = { provider: 'codex', model: 'gpt-5.4' };
  const counted = requestUsage(answer, reported, assert.fail);
  assert.deepEqual(counted, { ...reported, totalTokens: 2100, costUsd: 0.00425, costEstimated: true });
  assert.equal(usageSummary('en', counted), '2,100 tokens · ≈$0.0043');
  const free = requestUsage({ provider: 'openrouter' }, { ...reported, costUsd: 0 }, assert.fail);
  assert.equal(usageCost('en', free), '$0.00');
  assert.equal(usageCost('en', { costUsd: 0.0000005 }), '<$0.0001');
  const unknown = requestUsage({ ...answer, provider: 'custom' }, reported, assert.fail);
  assert.equal(unknown.costUsd, undefined);
  assert.equal(usageSummary('en', unknown), '2,100 tokens');
  assert.deepEqual(requestUsage(answer, { totalTokens: 71 }, assert.fail), { totalTokens: 71 });
  assert.equal(usageSummary('ru', { totalTokens: 21 }), '21 токен');
  assert.equal(usageSummary('ru', { totalTokens: 22 }), '22 токена');
  assert.equal(usageSummary('ru', { totalTokens: 11 }), '11 токенов');
});

test('missing usage falls back to local input and output estimates, never the context window or reply reserve', async () => {
  const app = scenario();
  app.codex.contextBudget = () => ({ usedTokens: 312, window: 8192, instructionsIncluded: true });
  const request = await app.send('What next?');
  const text = 'Plan a pilot.';
  app.complete({ text });
  const inputTokens = 312 + estimateTokens(request.text);
  const outputTokens = estimateTokens(text);
  assert.deepEqual(app.snapshot().session.messages.at(-1).usage, {
    inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, estimated: true,
  });
  const costOnly = requestUsage({ text }, { inputTokens: -1, costUsd: 0.12 }, () => 55);
  assert.equal(costOnly.totalTokens, 55 + outputTokens);
  assert.equal(costOnly.estimated, true);
  assert.equal(costOnly.costUsd, 0.12);
});

test('history counts all completed versions once, preserves each cost on disk and ignores copied branch prefixes', async () => {
  const app = scenario();
  const sessionId = app.chat().id;
  const target = { sessionId, messageIndex: 1 };
  const finish = (usage, status = 'completed') => {
    app.codex.emit('delta', 'Private text');
    app.codex.emit('completed', { status, usage });
  };
  await app.send('First question');
  finish({ ...reported, model: 'gpt-5.4', extra: 'private' });
  await app.action('retry', target);
  finish({ totalTokens: 400, model: 'other' });
  await app.action('select-answer-version', { ...target, step: -1 });
  const first = app.snapshot().session.messages[1];
  assert.equal(first.usage.totalTokens, 2100);
  assert.equal(first.model, 'gpt-5.4');
  assert.equal(first.usage.extra, undefined);
  await app.action('retry', target);
  finish(reported, 'interrupted');
  const stats = await app.action('usage-statistics', { ids: [sessionId, sessionId] });
  assert.equal(stats.total.requests, 2);
  assert.equal(stats.total.priced, 1);
  assert.equal(stats.total.totalTokens, 2500);
  assert.equal(stats.total.costUsd, 0.00425);
  assert.equal(usageSummary('en', stats.total), '2,500 tokens');
  assert.deepEqual(stats.models.map(row => row.model), ['gpt-5.4', 'other']);
  assert.doesNotMatch(JSON.stringify(stats), /Private text|First question/);
  assert.equal((await app.action('usage-statistics', { ids: ['different'] })).total.requests, 0);
  assert.equal(await app.run('writeState()'), true);
  const restored = await app.historyStore.load();
  assert.deepEqual(usageStatistics(restored.sessions), stats);
  const branch = { id: 'copy', messages: branchMessages(app.chat().messages, 1) };
  assert.deepEqual(usageStatistics([...restored.sessions, branch]), stats);
  assert.equal((await app.ipc.get('action')({ sender: app.run('win.webContents') },
    'usage-statistics', { ids: [sessionId] })).ok, false);
});

test('usage periods use local completion dates across midnight, not chat creation dates', () => {
  const today = new Date(2026, 9, 29, 13);
  function message(day, seconds = 0) {
    return { role: 'assistant', state: 'completed', provider: 'openrouter', model: 'shared',
      completedAt: new Date(2026, 9, day, 0, 0, seconds).getTime() / 1000,
      usage: { totalTokens: 25, costUsd: 0.00001 } };
  }
  const session = { id: 'chat', createdAt: 1, messages: [message(29), message(29, -1), message(23), message(23, -1),
    message(29, -30 * 86400), { ...message(29), provider: 'custom' }, { ...message(29), live: true },
    { ...message(29), role: 'user' }, { ...message(29), state: 'failed' }, { role: 'assistant', state: 'completed' }] };
  const stats = days => usageStatistics([session], days, today);
  assert.equal(stats(1).total.requests, 2);
  assert.equal(stats(7).total.requests, 4);
  assert.equal(stats(30).total.requests, 5);
  assert.equal(stats(0).total.requests, 6);
  assert.equal(stats(0).models.length, 2);
  assert.equal(stats(7).chats[0].totalTokens, 100);
  assert.equal(stats(7).total.costUsd, 0.00004);
});

test('replaced notes and transcript explanations retain only usage measurements in addition to the current text', async () => {
  const app = scenario();
  app.speak('Ship on Friday.', { id: 'plan' });
  const sessionId = app.chat().id;
  for (const text of ['Draft', 'Final']) {
    await app.send({ kind: 'notes' });
    app.codex.emit('delta', text);
    app.codex.emit('completed', { status: 'completed', usage: reported });
    await app.action('explain-transcript', { sessionId, transcriptEntries: ['plan'] });
    app.codex.emit('delta', text);
    app.codex.emit('completed', { status: 'completed', usage: reported });
  }
  assert.equal(app.chat().messages.length, 0);
  assert.doesNotMatch(JSON.stringify(app.chat().additionalUsage), /Draft|Final|Ship/);
  assert.equal(app.snapshot().session.additionalUsage, undefined);
  assert.equal(app.snapshot().session.additionalUsageCount, 4);
  const { total } = await app.action('usage-statistics', { ids: [sessionId] });
  assert.equal(total.requests, 4);
  assert.equal(total.totalTokens, 8400);
});

test('screen transcription counts separately from the answer that uses its text', async () => {
  const app = scenario();
  app.run('preferences.transcribeMode = true');
  app.chat().attachments.push({ id: 'queued', path: '/queued.png' });
  const ask = app.codex.ask;
  app.codex.ask = async request => {
    await ask(request);
    if (app.calls.length === 1) {
      app.codex.emit('delta', 'Extracted text');
      app.codex.emit('completed', { status: 'completed', usage: { totalTokens: 700 } });
    }
  };
  await app.action('ask', { text: 'Explain it' });
  assert.equal(app.calls.length, 2);
  app.codex.emit('delta', 'Explanation');
  app.codex.emit('completed', { status: 'completed', usage: reported });
  assert.equal(app.chat().messages.at(-1).usage.totalTokens, 2100);
  assert.equal(app.chat().additionalUsage[0].usage.totalTokens, 700);
  const { total } = await app.action('usage-statistics', { ids: [app.chat().id] });
  assert.equal(total.requests, 2);
  assert.equal(total.totalTokens, 2800);
});

test('incognito usage is visible on the reply but never in history totals', async () => {
  const app = scenario();
  const saved = app.chat().id;
  await app.action('start', { incognito: true });
  await app.send('Private question');
  app.codex.emit('delta', 'Private answer');
  app.codex.emit('completed', { status: 'completed', usage: reported });
  assert.equal(app.snapshot().session.messages.at(-1).usage.totalTokens, 2100);
  const stats = await app.action('usage-statistics', { ids: [saved, app.chat().id] });
  assert.equal(stats.total.requests, 0);
  assert.deepEqual(stats.chats, []);
});
