const test = require('node:test');
const assert = require('node:assert/strict');
const { fitContext } = require('../src/conversation/fit-context.cjs');

// Each repetition is one token, so tests can leave an exact amount for history.
const tokens = count => ' x'.repeat(count);
const user = (text, images = []) => ({ role: 'user', text, images });
const assistant = text => ({ role: 'assistant', text });
const turn = (prompt, context = {}) => ({ prompt, context, images: [] });

function fit({ messages = [], session = {}, provider = 'openai', prepared = turn('Hi'),
  window = 100, excerpts = [], ...options } = {}) {
  return fitContext({
    session: { messages, ...session }, provider, prepared, instructions: '',
    routeOptions: { acceptsImages: true, excerpts, codePrompt: '' },
    extra: { text: '', images: [] }, budgetFor: () => ({ window }), ...options,
  });
}

test('known, capped and unknown windows reserve the correct space even on an exact fit', () => {
  assert.deepEqual(fit().estimate, { inputTokens: 1, window: 100, reserve: 5, exceeds: false });
  const prepared = turn(tokens(95));
  assert.deepEqual(fit({ prepared, window: 200, limit: 100 }).estimate, {
    inputTokens: 95, window: 100, reserve: 5, exceeds: false, assumed: true,
  });
  for (const window of [0, -1, 0.5, null]) {
    assert.deepEqual(fit({ window, prepared: turn(tokens(7168)) }).estimate, {
      inputTokens: 7168, window: 8192, reserve: 1024, exceeds: false, assumed: true,
    });
  }
  assert.equal(fit({ window: null, prepared: turn(tokens(7169)) }).estimate.exceeds, true);
});

test('extra screen images select the vision fallback and are counted in the routed request', () => {
  const result = fit({ window: null, extra: { images: ['screen.png'], text: ' more' } });
  assert.deepEqual(result.routed.images, ['screen.png']);
  assert.equal(result.routed.text, 'Hi more');
  assert.deepEqual(result.estimate, { inputTokens: 4098, window: 16384, reserve: 2048, exceeds: false, assumed: true });
});

test('recent exchanges fit as a unit, including framing, without an orphaned answer', () => {
  const messages = [user(tokens(300)), user(tokens(30)), assistant(tokens(6))];
  const exact = fit({ messages, prepared: turn(tokens(51)) });
  assert.deepEqual(exact.routed.history.map(m => m.text), [tokens(30), tokens(6)]);
  assert.deepEqual(exact.context, { compactedMessages: 1 });
  assert.equal(exact.replayTokens, 44);
  assert.equal(exact.estimate.inputTokens, 95);
  const tight = fit({ messages, prepared: turn(tokens(60)) });
  assert.deepEqual(tight.routed.history, []);
  assert.deepEqual(tight.context, { compactedMessages: 3 });
});

test('at forty available tokens keep the two ends of an older request, below that omit it', () => {
  const text = 'opening' + tokens(300) + 'closing';
  const messages = [user(text)];
  const result = fit({ messages, prepared: turn(tokens(55)) });
  assert.deepEqual(result.routed.history, [user(text.slice(0, 30) + ' … ' + text.slice(-30))]);
  assert.deepEqual(fit({ messages, prepared: turn(tokens(56)) }).routed.history, []);
  const exact = 'a'.repeat(30) + 'Q!'.repeat(100);
  const full = fit({ messages: [user(exact)], prepared: turn(tokens(55)) });
  assert.equal(full.replayTokens, 40);
  assert.equal(full.routed.history[0].text, 'a'.repeat(30) + ' … ' + 'Q!'.repeat(15));
});

test('compaction preserves short text exactly and skips previous image-only requests', () => {
  const answer = assistant(tokens(200));
  const short = user('a'.repeat(30));
  const prepared = turn(tokens(55));
  const result = fit({ messages: [short, answer], prepared });
  const excerpt = answer.text.slice(0, 15) + ' … ' + answer.text.slice(-15);
  assert.deepEqual(result.routed.history, [short, { role: 'assistant', images: [], text: excerpt }]);
  const image = user('', [{ path: 'image.png' }]);
  const withoutImage = fit({ messages: [image, answer], prepared });
  assert.deepEqual(withoutImage.routed.history, result.routed.history.slice(1));
});

test('a chat starting with an assistant message keeps its excerpt without duplicating recent turns', () => {
  const intro = 'Welcome' + tokens(200) + 'end';
  const messages = [assistant(intro), user('Hi'), assistant('Yes')];
  const result = fit({ messages, prepared: turn(tokens(45)) });
  assert.deepEqual(result.routed.history.map(m => m.text), [
    intro.slice(0, 30) + ' … ' + intro.slice(-30), 'Hi', 'Yes',
  ]);
  assert.equal(result.context.compactedMessages, 1);
});

test('older excerpts retain the opening request and favor the seven nearest messages', () => {
  const messages = Array.from({ length: 10 }, (_, i) => user(i + 'x'.repeat(1999) + i));
  const result = fit({ window: 200, messages, prepared: turn(tokens(30)) });
  assert.deepEqual(result.routed.history.map(m => m.text[0]), ['0', '3', '4', '5', '6', '7', '8', '9']);
  assert.equal(result.context.compactedMessages, 10);
  assert.equal(result.estimate.exceeds, false);
});

test('a managed replay budgets for serialization and carries the thread window but not its usage', () => {
  const recent = 'recent' + tokens(20);
  const answer = 'answer' + tokens(14);
  const messages = [user('first' + tokens(300)), user(recent), assistant(answer)];
  function replay(room) {
    return fit({
      messages, provider: 'codex', session: { threadId: 'original' }, prepared: turn(tokens(285 - room)),
      budgetFor: request => request.threadId ? { window: 300, usedTokens: 999 } : { window: 0 },
    });
  }
  const exact = replay(156);
  assert.equal(exact.estimate.window, 300);
  assert.equal(exact.routed.threadId, null);
  assert.deepEqual(exact.context, { compactedMessages: 1, threadRestarted: true });
  assert.ok(exact.routed.text.includes(recent) && exact.routed.text.includes(answer));
  assert.equal(exact.replayTokens, exact.estimate.inputTokens - 129);
  const tight = replay(150);
  assert.equal(tight.context.compactedMessages, 3);
  assert.ok(!tight.routed.text.includes(answer));
  assert.equal(tight.estimate.exceeds, false);
});

test('escaped history is measured after serialization so it cannot overflow the new thread', () => {
  const messages = [user('first' + tokens(500)), user('A' + '\u0001'.repeat(50)), assistant('result')];
  const result = fit({
    messages, provider: 'codex', session: { threadId: 'old' }, prepared: turn(tokens(100)),
    budgetFor: request => request.threadId ? { window: 300, usedTokens: 999 } : {},
  });
  assert.equal(result.estimate.exceeds, false);
  assert.ok(result.routed.text.includes('first'));
  assert.ok(!result.routed.text.includes('result'));
  assert.equal(result.context.compactedMessages, 3);
});

test('restarting a managed chat replays interrupted live speech without reporting omissions', () => {
  const messages = [user('Explain'), { ...assistant('Partial answer'), live: true, state: 'interrupted' }];
  const result = fit({
    messages, provider: 'codex', session: { threadId: 'old' },
    budgetFor: request => request.threadId ? { window: 500, usedTokens: 500 } : {},
  });
  assert.ok(result.routed.text.includes('Partial answer'));
  assert.deepEqual(result.context, { threadRestarted: true });
  assert.equal(result.estimate.exceeds, false);
});

test('removing the least relevant source also removes its citation, preserving a linked thread', () => {
  const excerpts = [
    { name: 'FAQ', number: 2, text: 'Answer' },
    { name: 'Appendix', number: 3, text: tokens(900) },
  ];
  const result = fit({
    provider: 'codex', session: { codexTarget: { id: 'linked' } }, messages: [user('Private history')],
    window: 500, excerpts,
  });
  assert.equal(result.routed.threadId, 'linked');
  assert.ok(result.routed.text.includes('FAQ'));
  assert.doesNotMatch(result.routed.text, /Appendix|Private history/);
  assert.deepEqual(result.context, { knowledgeSources: [{ id: 1, name: 'FAQ', number: 2 }], omittedSources: 1 });
  assert.equal(result.replayTokens, undefined);
});

test('when the prompt alone overflows, keep the original sources for the user to review', () => {
  const excerpts = [{ name: 'FAQ', number: 2, text: 'Original reference' }];
  const result = fit({ prepared: turn(tokens(120)), excerpts });
  assert.equal(result.estimate.exceeds, true);
  assert.ok(result.routed.text.includes('Original reference'));
  assert.deepEqual(result.context, { knowledgeSources: [{ id: 1, name: 'FAQ', number: 2 }] });
});

test('speech is refitted only for multiple segments and only while the current turn overflows', () => {
  const refitSpeech = () => assert.fail('speech should be left intact');
  const prepared = turn(tokens(96), { transcriptCount: 1 });
  const oversized = fit({ prepared, refitSpeech });
  assert.equal(oversized.estimate.exceeds, true);
  assert.equal(oversized.routed.text, prepared.prompt);
  const speech = turn('Hi', { transcriptCount: 2 });
  const compacted = fit({ prepared: speech, refitSpeech, messages: [user(tokens(200))] });
  assert.equal(compacted.routed.text, 'Hi');
  assert.equal(compacted.estimate.exceeds, false);
});

test('speech refitting leaves room for framing and falls back to the shortest safe selection', () => {
  const prepared = turn(tokens(110), { transcriptCount: 3 });
  for (const expanded of [60, 100]) {
    const calls = [];
    const result = fit({ prepared, refitSpeech(room) {
      calls.push(room);
      return turn(tokens(room ? expanded : 19), { transcriptCount: room ? 2 : 1 });
    } });
    assert.deepEqual(calls, [0, 60]);
    assert.equal(result.routed.text, tokens(expanded === 60 ? 60 : 19));
    assert.equal(result.estimate.exceeds, false);
  }
  const calls = [];
  const overflow = fit({ prepared, refitSpeech(room) {
    calls.push(room);
    return turn(tokens(100));
  } });
  assert.deepEqual(calls, [0]);
  assert.equal(overflow.routed.text, prepared.prompt);
  assert.equal(overflow.estimate.exceeds, true);
});
