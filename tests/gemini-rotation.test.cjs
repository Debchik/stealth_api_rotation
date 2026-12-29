const test = require('node:test');
const assert = require('node:assert/strict');
const { GEMINI_ROTATION_CHAIN, GeminiRateTracker, pickGeminiModel } = require('../src/providers/gemini-rotation.cjs');
const { DirectClient } = require('../src/providers/direct-client.cjs');
const { findProvider } = require('../src/providers/catalog.cjs');

const available = GEMINI_ROTATION_CHAIN.map(entry => ({ model: entry.model }));

test('rotation chain starts with the cheap high-quota models and excludes zero-limit ones', () => {
  assert.equal(GEMINI_ROTATION_CHAIN[0].model, 'gemini-3.5-flash-lite');
  assert.deepEqual(
    GEMINI_ROTATION_CHAIN.map(entry => entry.model),
    ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite',
      'gemini-3.6-flash', 'gemini-helium', 'gemini-3.8-flash', 'gemini-3-flash', 'gemini-4-hydrogen'],
  );
  assert.ok(GEMINI_ROTATION_CHAIN.every(entry => entry.rpm > 0 && entry.tpm > 0 && entry.rpd > 0));
});

test('pickGeminiModel prefers the requested model, then falls through in chain order', () => {
  const tracker = new GeminiRateTracker({ now: () => 1_000_000 });
  const pick = preferred => pickGeminiModel({
    chain: GEMINI_ROTATION_CHAIN, tracker, preferred, available, estimatedTokens: 100,
  });
  assert.equal(pick('gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite');
  assert.equal(pick('gemini-helium'), 'gemini-helium');
  assert.equal(pick('gemini-3.1-pro'), 'gemini-3.1-pro', 'models outside the chain are used as-is');
  tracker.markRateLimited('gemini-3.5-flash-lite');
  assert.equal(pick('gemini-3.5-flash-lite'), 'gemini-3.1-flash-lite');
});

test('tracker enforces RPM, TPM and RPD budgets', () => {
  let now = 1_000_000;
  const tracker = new GeminiRateTracker({ now: () => now });
  const pick = preferred => pickGeminiModel({
    chain: GEMINI_ROTATION_CHAIN, tracker, preferred, available, estimatedTokens: 100,
  });
  // Fill the 15 RPM budget of the default model.
  for (let i = 0; i < 15; i++) tracker.record('gemini-3.5-flash-lite', 10);
  assert.equal(pick('gemini-3.5-flash-lite'), 'gemini-3.1-flash-lite');
  // One minute later the window slides open again.
  now += 61_000;
  assert.equal(pick('gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite');
  // TPM: a single 250K-token request exhausts the window for that model,
  // so the picker falls back to the first chain model with headroom.
  tracker.record('gemini-3.1-flash-lite', 250_000);
  assert.equal(pick('gemini-3.1-flash-lite'), 'gemini-3.5-flash-lite');
  // RPD: 20 requests a day for gemini-2.5-flash-lite. Exhaust the two
  // cheaper models first so the picker must skip the daily-capped one.
  tracker.markRateLimited('gemini-3.5-flash-lite');
  tracker.markRateLimited('gemini-3.1-flash-lite');
  for (let i = 0; i < 20; i++) tracker.record('gemini-2.5-flash-lite', 1);
  assert.equal(pick('gemini-2.5-flash-lite'), 'gemini-3.6-flash');
});

test('generate retries on the next model after a 429, before any delta', async () => {
  const seen = [];
  const client = new DirectClient(findProvider('gemini'), async (url, request) => {
    if (url.endsWith('/models')) return Response.json({ data: available.map(entry => ({ id: entry.model })) });
    const body = JSON.parse(request.body);
    seen.push(body.model);
    if (body.model === 'gemini-3.5-flash-lite') {
      return Response.json({ error: { code: 429, message: 'Resource exhausted' } }, { status: 429 });
    }
    return Response.json({
      choices: [{ message: { content: 'ok' } }],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    });
  });
  await client.connect({
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiKey: 'test-key',
  });
  // connect() replaces the model list with the mock's, so restore the chain.
  client.models = available;
  const output = await client.generateText({
    text: 'hello', model: 'gemini-3.5-flash-lite', signal: new AbortController().signal,
  });
  assert.equal(output, 'ok');
  assert.deepEqual(seen, ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
});

test('pickGeminiModel normalises the `models/` prefix from /models ids', () => {
  const tracker = new GeminiRateTracker({ now: () => 1_000_000 });
  const prefixed = available.map(entry => ({ model: `models/${entry.model}` }));
  const pick = preferred => pickGeminiModel({
    chain: GEMINI_ROTATION_CHAIN, tracker, preferred, available: prefixed, estimatedTokens: 100,
  });
  assert.equal(pick('gemini-3.5-flash-lite'), 'models/gemini-3.5-flash-lite');
  assert.equal(pick('models/gemini-3.5-flash-lite'), 'models/gemini-3.5-flash-lite');
  tracker.markRateLimited('gemini-3.5-flash-lite');
  assert.equal(pick('models/gemini-3.5-flash-lite'), 'models/gemini-3.1-flash-lite');
});
