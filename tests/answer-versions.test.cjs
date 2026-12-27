const test = require('node:test');
const assert = require('node:assert/strict');
const {
  carryAnswerVersions, finishAnswer, historyMessage, selectedAnswerIndex, showAnswerSources,
} = require('../src/conversation/answer-versions.cjs');

test('only usable turns enter history, including both sides of an opted-in partial live reply', () => {
  const question = { role: 'user', text: 'Describe this', images: ['screen.png'] };
  const interrupted = [question, { role: 'assistant', state: 'interrupted', live: true, text: 'A diagram' }];
  assert.equal(historyMessage(interrupted, 0), undefined);
  assert.equal(historyMessage(interrupted, 1), undefined);
  for (const [state, live, keepPartialLive, included] of [
    ['working', true, true, false],
    ['failed', false, false, false],
    ['interrupted', true, false, false],
    ['interrupted', false, true, false],
    ['interrupted', true, true, true],
    ['completed', false, false, true],
  ]) {
    const messages = [question, { role: 'assistant', state, live, text: 'A diagram' }];
    for (const [i, message] of messages.entries()) {
      assert.deepEqual(historyMessage(messages, i, { keepPartialLive }), included ? message : undefined, state);
    }
  }
  assert.equal(historyMessage([{ role: 'system', text: 'internal' }], 0), undefined);
  assert.equal(historyMessage([{ role: 'assistant', text: '' }], 0), undefined);
  assert.equal(selectedAnswerIndex({ state: 'completed' }), 0);
});

test('retry skips blank drafts but keeps partial text and completed answers without citations', () => {
  for (const text of [undefined, '  \n']) {
    const retry = {};
    carryAnswerVersions({ state: 'failed', text }, retry, { role: 'user' }, {});
    assert.deepEqual(retry, {});
  }
  for (const previous of [{ state: 'interrupted', text: 'Partial' }, { state: 'completed', text: '' }]) {
    const retry = {};
    carryAnswerVersions(previous, retry, { role: 'user' }, {});
    assert.deepEqual(retry.answerVersions, [{ ...previous, knowledgeSources: [] }]);
    assert.deepEqual(retry.knowledgeSources, []);
  }
});

test('switching answers replaces citations without editing the shared request context', () => {
  const context = { prompt: 'Question', knowledgeSources: ['old.pdf'] };
  const question = { role: 'user', context };
  const retry = { state: 'completed', text: 'New' };
  carryAnswerVersions({ state: 'completed', text: 'Old' }, retry, question, { knowledgeSources: ['new.pdf'] });
  const messages = [question, retry];
  showAnswerSources(messages, 1);
  assert.deepEqual(question.context, { prompt: 'Question', knowledgeSources: ['new.pdf'] });
  assert.deepEqual(context.knowledgeSources, ['old.pdf']);
  retry.selectedAnswerVersion = 0;
  showAnswerSources(messages, 1);
  assert.deepEqual(question.context, context);
  for (const knowledgeSources of [[], undefined]) {
    showAnswerSources([question, { knowledgeSources }], 1);
    assert.deepEqual(question.context, { prompt: 'Question' });
  }
});

test('failed retry restores the selected version and its sources, retaining the error on the attempt', () => {
  const question = { role: 'user', context: { knowledgeSources: ['new'] } };
  const first = { state: 'completed', text: 'First', knowledgeSources: ['first'] };
  const previous = {
    state: 'completed', text: 'Second', knowledgeSources: ['second'],
    selectedAnswerVersion: 0, answerVersions: [first],
  };
  const attempt = { state: 'working' };
  carryAnswerVersions(previous, attempt, question, { knowledgeSources: ['new'] });
  const messages = [question, attempt];
  const failed = finishAnswer(messages, 1, 'failed', 'offline');
  assert.equal(failed.error, 'offline');
  assert.equal(failed.state, 'failed');
  assert.deepEqual(messages[1], previous);
  assert.deepEqual(question.context.knowledgeSources, ['first']);
  assert.equal(finishAnswer(messages, 1, 'completed'), undefined);
  assert.equal(finishAnswer(messages, 2, 'completed'), undefined);
  assert.deepEqual(messages[1], previous);
});
