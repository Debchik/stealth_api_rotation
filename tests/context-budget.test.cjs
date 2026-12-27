const test = require('node:test');
const assert = require('node:assert/strict');
const {
  estimateContext, estimateInputTokens, estimateTokens, isContextOverflow, scheduleTokenizerWarmup,
} = require('../src/conversation/context-budget.cjs');

test('special-token markers in user content are counted as ordinary text', () => {
  assert.equal(estimateTokens('<|endoftext|>'), 7);
  assert.equal(estimateTokens(''), 0);
});

test('warmup releases a Node timer and also accepts a numeric timer handle', t => {
  const unref = t.mock.fn();
  const timer = t.mock.method(globalThis, 'setTimeout', () => ({ unref }));
  scheduleTokenizerWarmup(() => true);
  assert.equal(unref.mock.callCount(), 1);
  timer.mock.mockImplementation(() => 1);
  scheduleTokenizerWarmup(() => true);
  assert.equal(timer.mock.callCount(), 2);
});

test('input cost includes replay, message framing, the sent prompt and images from both turns', () => {
  const history = [{ prompt: 'Hello', text: 'Not the prompt', images: ['a', 'b'] }, { text: 'Hi' }];
  const request = { history, replayTokens: 10, instructions: 'Answer', text: 'Hello', images: ['c'] };
  // Two messages with four framing tokens each, four text tokens and three images.
  assert.equal(estimateInputTokens(request), 10 + 8 + 4 + 3 * 4096);
  assert.equal(estimateInputTokens({ ...request, usedTokens: 0, instructionsIncluded: true }), 4097);
  assert.equal(estimateInputTokens({ text: 'Hello' }), 1);
  assert.equal(estimateInputTokens({ history: [{ images: ['a'] }] }), 4 + 4096);
});

test('a rounded reply reserve can exactly fill the window and is capped for large models', () => {
  for (const window of [0, -1, 0.1, NaN, Infinity, undefined]) assert.equal(estimateContext({ window }), undefined);
  assert.deepEqual(estimateContext({ window: 101, usedTokens: 95 }), {
    inputTokens: 95, window: 101, reserve: 6, exceeds: false,
  });
  assert.equal(estimateContext({ window: 101, usedTokens: 96 }).exceeds, true);
  assert.equal(estimateContext({ window: 200_000 }).reserve, 4096);
});

test('context overflow accepts provider messages as strings and error payloads', () => {
  for (const message of ['Prompt too long', 'prompt is too long', 'Exceed context limit',
    "exceeds the model's context window", 'exceeded model’s context limit', 'Maximum context length']) {
    assert.equal(isContextOverflow(message), true, message);
    assert.equal(isContextOverflow({ message }), true, message);
  }
  assert.equal(isContextOverflow({ message: 'Rate limit exceeded' }), false);
  assert.equal(isContextOverflow(), false);
});
