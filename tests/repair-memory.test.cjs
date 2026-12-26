const test = require('node:test');
const assert = require('node:assert/strict');
const { rememberedRepair } = require('../src/conversation/repair-memory.cjs');
const { recentSpeech } = require('../src/conversation/speech-context.cjs');
const { repairClaim } = require('../src/conversation/speech-repair.cjs');

const claim = 'Столица Австралии — Сидней';
const correction = 'Точнее, Канберра.';
const mic = (text, at = 1, props = {}) => ({ source: 'Me', text, at, ...props });
const recall = (entries, phrase = claim) => rememberedRepair(entries, repairClaim(phrase));

test('only an exact statement can reuse its own explicit correction in this chat', () => {
  const entries = [mic(claim + ', точнее, Канберра.')];
  assert.equal(recall(entries, 'столица Австралии Сидней.'), correction);
  for (const phrase of ['Сидней', 'Столица Австралии', 'Столица Австралии — Сидней?', 'Столица Австралии — не Сидней',
    'Раньше ' + claim, claim + ', точнее, Канберра', 'Столица Австрии — Сидней']) {
    assert.equal(recall(entries, phrase), undefined, phrase);
  }
  assert.equal(recall(recentSpeech(entries, 601)), correction);
  assert.equal(recall(recentSpeech(entries, 602)), undefined);
  assert.equal(recall(recentSpeech(entries, 1)), undefined);
  assert.equal(recall([]), undefined);
  assert.equal(recall([mic('The capital of Australia is Sydney. More precisely, Canberra.')],
    'The capital of Australia is Sydney'), 'More precisely, Canberra.');
});

test('joining a correction across a breath requires adjacent microphone speech from the same speaker', () => {
  const first = mic(claim + '.', 10, { duration: 3, speaker: 2 });
  const second = mic(correction, 14, { speaker: 2 });
  assert.equal(recall([first, second]), correction);
  for (const fields of [{ at: 9 }, { at: 16 }, { speaker: 3 }, { source: 'Computer' }, { duringVoicePlayback: true }]) {
    assert.equal(recall([first, { ...second, ...fields }]), undefined);
  }
  assert.equal(recall([{ ...first, speechEndedAt: 11 }, second]), undefined);
  assert.equal(recall([first, mic('Продолжай', 13, { source: 'Computer' }), second]), undefined);
  assert.equal(recall([first, mic('Канберра', 14, { speaker: 2 })]), undefined);
});

test('conflicts, quotes, suggestions, questions and incomplete revisions cannot become shortcuts', () => {
  const good = mic(claim + '. ' + correction);
  assert.equal(recall([good, mic(claim + ', вернее, Мельбурн.', 7)]), undefined);
  assert.equal(recall([good, mic('Вернее, Мельбурн.', 2)]), undefined);
  for (const fields of [{ source: 'Computer' }, { source: 'assistant' }, { duringVoicePlayback: true }, { superseded: true }]) {
    assert.equal(recall([{ ...good, ...fields }]), undefined);
  }
  for (const text of ['«' + good.text + '»', 'Он сказал ' + good.text, claim + '? ' + correction, claim + ', точнее, Сидней.',
    claim + ' точнее', claim + ' точнее Канберра или Мельбурн', claim + ' точнее Канберра вернее Мельбурн',
    claim + ' точнее Канберра?', claim + ' точнее Канберра и', claim + ' точнее ' + 'слово '.repeat(15)]) {
    assert.equal(recall([mic(text)]), undefined, text);
  }
});

test('memory excludes links, numbers, dates and private details in either half', () => {
  for (const detail of ['2020', 'в январе', 'пять тысяч рублей', 'example.org', 'https://example.org',
    'моя почта', 'мой пароль', 'пароль', 'паспорт', 'a@example.com', 'phone number', 'my password']) {
    assert.equal(recall([mic(claim + ' точнее ' + detail)]), undefined, detail);
    assert.equal(recall([mic(claim + ' ' + detail + ' точнее Канберра')], claim + ' ' + detail), undefined, detail);
  }
});
