const test = require('node:test');
const assert = require('node:assert/strict');
const { speechPrefix, remainingContinuation, cleanContinuation, spokenAdvance } = require('../src/conversation/speech-completion.cjs');
const { remainingRepair, readRepair, repairClaim } = require('../src/conversation/speech-repair.cjs');
const scenario = require('./helpers/app-scenario.cjs');

const start = speechPrefix('Мы получили значение');
const latest = (said, partial = false) => ({ ...speechPrefix(start.text + ' ' + said), partial });
const follow = (hint, said, partial) => remainingContinuation(start, latest(said, partial), hint);

test('a complete paraphrase consumes just the corresponding words, including inside the suggestion', () => {
  const hint = 'Это означает, что в среднем поиск быстрый.';
  assert.equal(follow(hint, 'это значит'), 'что в среднем поиск быстрый.');
  assert.equal(follow(hint, 'это значит что в типичном случае'), 'поиск быстрый.');
  assert.equal(follow(hint, 'это значит что в типичном случае поиск быстрый'), '');
  assert.equal(follow('В типичном случае поиск быстрый.', 'в среднем'), 'поиск быстрый.');
  assert.equal(follow('For instance, on average this works.', 'for example in a typical case'), 'this works.');
  assert.equal(follow('In the average case this works.', 'in the typical case'), 'this works.');
  assert.equal(follow('Так как корпус нагревается.', 'поскольку корпус'), 'нагревается.');
});

test('partial paraphrases hold the current clause until recognized and yield on divergence', () => {
  const hint = 'Точнее, в среднем. В худшем случае возможны коллизии.';
  for (const tail of ['в тип', 'в типичном', 'в типичном слу']) {
    assert.equal(remainingRepair(start, latest('вернее ' + tail, true), hint), hint.slice(8));
  }
  assert.equal(remainingRepair(start, latest('в типичном случае'), hint), 'В худшем случае возможны коллизии.');
  assert.equal(remainingRepair(start, latest('вернее, в типичной задаче', true), hint), undefined);
  assert.equal(remainingRepair(start, latest('вернее, в типичном'), hint), undefined);
  assert.equal(remainingRepair(start, latest('I mean in a typical case'), 'More precisely, on average. Collisions are possible.'), 'Collisions are possible.');
});

test('a similar ending cannot skip a condition, a negation, a number or a different case', () => {
  const hint = 'в среднем поиск занимает 10 мс.';
  for (const tail of ['в лучшем случае', 'в худшем случае', 'не в среднем', 'в типичном случае не',
    'в типичном случае если', 'в типичном случае поиск занимает 20', 'иногда поиск занимает']) {
    assert.equal(follow(hint, tail), undefined, tail);
  }
  assert.equal(follow('в среднем 10 мс.', 'в типичном случае'), undefined);
  assert.equal(follow('не превышает норму.', 'не не'), undefined);
  assert.equal(follow('10 или меньше.', '10 10'), undefined);
  assert.equal(follow('on average it takes time.', 'on average it does not'), undefined);
});

test('the display consumes a complete signed decimal and unit as one item', () => {
  const hint = 'примерно −9,81 м/с² по вертикали.';
  for (const tail of ['примерно', 'примерно ми', 'примерно минус', 'примерно минус 9',
    'примерно -9.81', 'примерно минус 9,81 м']) {
    assert.equal(follow(hint, tail, true), '−9,81 м/с² по вертикали.', tail);
  }
  assert.equal(follow(hint, 'примерно минус 9.81 м/с²'), 'по вертикали.');
  assert.equal(follow(hint, 'примерно −9,81 м/с²'), 'по вертикали.');
  for (const tail of ['примерно 9,81 м/с²', 'примерно +9,81 м/с²', 'примерно −9,82 м/с²', 'примерно −9,81 кг']) {
    assert.equal(follow(hint, tail), undefined, tail);
  }
  assert.equal(follow('около +18 °C.', 'около плюс 18°', true), '+18 °C.');
  assert.equal(follow('около +18 °C.', 'около плюс 18 °C'), '');
  assert.equal(follow('около +18 °C.', 'около плюс 18 °F'), undefined);
  assert.equal(follow('about −18 °C.', 'about minus 18°C'), '');
  assert.equal(follow('примерно 35 % от общей суммы.', 'примерно 35'), '35 % от общей суммы.');
  assert.equal(follow('примерно 35 % от общей суммы.', 'примерно 35%'), 'от общей суммы.');
  assert.equal(spokenAdvance(latest('−18 °C'), latest('18 °C')), undefined);
  assert.equal(spokenAdvance(latest('9.81'), latest('9 81')), undefined);
  assert.equal(spokenAdvance(latest('123', true), latest('1234')), undefined);
});

test('sign changes are real corrections, never duplicates or incomplete fractional numbers', () => {
  const claim = repairClaim('Температура сейчас 18 °C');
  assert.equal(readRepair(claim, 'FIX: Точнее, −18 °C.'), 'Точнее, −18 °C.');
  assert.equal(readRepair(claim, 'FIX: Точнее, 18 °C.'), '');
  assert.equal(cleanContinuation(start, 'около 9.', true), 'около');
  assert.equal(cleanContinuation(start, 'около 9.81', true), 'около');
  assert.equal(cleanContinuation(start, 'около 9.81 м/с².', true), 'около 9.81 м/с².');
  assert.equal(cleanContinuation(start, '9.', true), '');
  assert.equal(cleanContinuation(start, '9.'), '9.');
});

test('local hash-table repair survives a spoken paraphrase without requesting a replacement', async t => {
  const app = scenario();
  app.run('listening = true');
  t.after(() => app.run('speechCompletion.clear()'));
  await app.action('widget-preferences', { speechCompletion: true });
  let calls = 0;
  app.codex.generateText = () => { calls++; return 'NONE'; };
  const emit = text => app.audio.emit('speech-preview', { sessionId: app.chat().id, at: 20, source: 'Me', text });
  const claim = 'Поиск в хеш-таблице всегда выполняется за O(1)';
  emit(claim);
  emit(claim + ', вернее, в типичном');
  assert.equal(app.snapshot().speechCompletion, 'в среднем. В худшем случае из-за коллизий — O(n).');
  emit(claim + ', вернее, в типичном случае');
  assert.equal(app.snapshot().speechCompletion, 'В худшем случае из-за коллизий — O(n).');
  assert.equal(calls, 0);
  assert.equal(app.chat().transcript.length, 0);
});

test('inline complexity notation survives a half-spoken argument even after a paraphrase', () => {
  const hint = 'например, O(n) в худшем случае.';
  for (const tail of ['к примеру о', 'к примеру о от']) {
    assert.equal(follow(hint, tail), 'O(n) в худшем случае.');
  }
  assert.equal(follow(hint, 'к примеру о от эн'), 'в худшем случае.');
  assert.equal(follow(hint, 'к примеру о от единицы'), undefined);
  assert.equal(follow('около - 18 °C.', 'около'), '- 18 °C.');
  assert.equal(follow('необходимо проверить данные.', 'не', true), undefined);
});
