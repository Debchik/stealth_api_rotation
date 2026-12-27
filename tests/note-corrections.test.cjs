const test = require('node:test');
const assert = require('node:assert/strict');
const { checkNoteSpelling, wordContexts, replaceWords } = require('../src/conversation/notes-spelling.cjs');

test('spelling skips multiline code, bare URLs and link destinations but keeps visible link text', () => {
  const text = [
    '```js', 'const value = "приめто";', '```',
    '~~~text', 'Срок не तयён.', '~~~',
    'http://example.org/пла完 и https://example.org/приめто',
    '[реш完ено](docs/пор完док.md)',
  ].join('\n');
  assert.deepEqual(checkNoteSpelling(text), {
    text, words: [{ word: 'реш完ено', index: text.indexOf('реш完ено') }],
  });
});

test('transcript repair requires the immediately preceding four words, even in a long note', () => {
  const start = 'Порядок релиза пока не ';
  const text = 'Итоговый ' + start + 'утвер完ён. ' + 'Другой вопрос. '.repeat(12);
  const transcript = start + 'утверждён. Договор ещё не подписан.';
  assert.deepEqual(checkNoteSpelling(text, transcript), {
    text: text.replace('утвер完ён', 'утверждён'), words: [],
  });
});

test('partial phrases and conflicting surviving letters cannot authorize a local repair', () => {
  const text = 'Срок релиза пока не утвер完ён.';
  const flagged = { text, words: [{ word: 'утвер完ён', index: text.indexOf('утвер完ён') }] };
  assert.deepEqual(checkNoteSpelling(text, 'Подсрок релиза пока не утверждён.'), flagged);
  assert.deepEqual(checkNoteSpelling(text, 'Срок релиза пока не определён.'), flagged);
  // A missing phrase must never become the literal prefix "undefined" in a search.
  assert.deepEqual(checkNoteSpelling('утвер完ён', 'undefinedутверждён'), {
    text: 'утвер完ён', words: [{ word: 'утвер完ён', index: 0 }],
  });
});

test('spelling accepts the last allowed word and length and rejects the first excess', () => {
  const word = 'а'.repeat(63) + '完';
  const text = Array(12).fill(word).join(' ');
  assert.equal(checkNoteSpelling(text).words.length, 12);
  assert.equal(checkNoteSpelling(text + ' приめто'), undefined);
  assert.equal(checkNoteSpelling(word + 'я'), undefined);
});

test('correction context stays on the same line and within 120 characters on either side', () => {
  const word = 'приめто';
  const text = ['Закрытый раздел', 'Ещё строка', 'Было ' + word + ' вчера',
    'слева '.repeat(25) + word + ' после'.repeat(25), 'Следующий раздел'].join('\n');
  const { words } = checkNoteSpelling(text);
  assert.deepEqual(wordContexts(text, words), [
    { before: 'Было ', word, after: ' вчера' },
    { before: 'слева '.repeat(20), word, after: ' после'.repeat(20) },
  ]);
});

test('corrections accept case and е/ё variations while preserving the returned spelling', () => {
  const text = 'СЧЕ完';
  const { words } = checkNoteSpelling(text);
  assert.equal(replaceWords(text, words, '["счётчик"]'), 'счётчик');
});

test('a correction must supply exactly one plain Cyrillic string per flagged word', () => {
  const text = 'Итог реш完.';
  const { words } = checkNoteSpelling(text);
  assert.equal(replaceWords(text, words, '["решён"]'), 'Итог решён.');
  for (const output of ['["решён!"]', '[["решён"]]', '["решён","другой"]', '{"0":"решён","length":1}']) {
    assert.equal(replaceWords(text, words, output), undefined, output);
  }
});
