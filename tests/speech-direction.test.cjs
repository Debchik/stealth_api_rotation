const test = require('node:test');
const assert = require('node:assert/strict');
const { speechDirection, conclusionCue } = require('../src/conversation/speech-direction.cjs');

const question = 'Чем отличается стек от очереди и приведите пример?';
const comparison = 'Стек возвращает последний элемент, а очередь первый.';
const mic = (text, fields) => ({ source: 'Me', text, at: 6, duration: 2, ...fields });
const direction = (phrase, fields) => speechDirection({ phrase, closed: true, at: 10, ...fields });

test('only a supplied question can ask for its missing part, after a relevant complete clause', () => {
  assert.deepEqual(direction('Стек возвращает последний элемент.', { question }), { kind: 'contrast' });
  assert.deepEqual(direction(comparison, { question }), { kind: 'example' });
  assert.equal(direction(comparison, { question, closed: false }), undefined);
  assert.equal(direction(comparison, { recent: [mic(question, { source: 'Computer' })] }), undefined);
  assert.equal(direction('Вода кипит при ста градусах.', { question }), undefined);
  assert.equal(direction(comparison, { question: 'Сравни стек и очередь без примеров.' }), undefined);
  assert.deepEqual(direction('Потоки одного процесса используют общую память.', {
    question: 'В чём разница между процессом и потоком и какой есть пример?',
  }), { kind: 'example' });
});

test('coverage survives a breath but does not request another example or reason', () => {
  const example = 'Например, стек вызовов и очередь задач.';
  assert.equal(direction(comparison + ' ' + example, { question }), undefined);
  assert.equal(direction(example, { question, recent: [mic(comparison)] }), undefined);
  assert.equal(direction(comparison, { question, recent: [mic(example)] }), undefined);
  const reason = { question: 'Что такое кэш и зачем он нужен?' };
  assert.deepEqual(direction('Кэш хранит недавно полученные данные.', reason), { kind: 'reason' });
  assert.equal(direction('Кэш хранит данные, чтобы ускорить чтение.', reason), undefined);
  assert.equal(direction('Кэш хранит недавно полученные данные.', { question: 'Зачем нужен кэш?' }), undefined);
  const english = { question: 'Compare stacks and queues and give an example.' };
  const answer = 'Stacks use LIFO while queues use FIFO.';
  assert.deepEqual(direction(answer, english), { kind: 'example' });
  assert.equal(direction(answer + ' For instance, a stack of plates.', english), undefined);
});

test('a closing cue needs a previous thought and admits short standalone fragments', () => {
  for (const phrase of ['Итак…', 'Таким образом,', 'Из этого следует, что…', 'Подводя итог', 'To sum up…']) {
    assert.equal(conclusionCue(phrase), true, phrase);
    assert.equal(direction(phrase), undefined);
    assert.deepEqual(direction(phrase, { recent: [mic(comparison)], closed: false }),
      { kind: 'conclusion', previous: comparison });
    assert.deepEqual(direction(comparison + ' ' + phrase, { closed: false }), { kind: 'conclusion' });
  }
  assert.equal(conclusionCue('Таким образом, всё работает.'), false);
  assert.deepEqual(direction('Потоки одного процесса делят память, следовательно…', { closed: false }), { kind: 'conclusion' });
  assert.equal(direction('Устройство работает именно таким образом.'), undefined);
  assert.equal(direction('Да. Итак…'), undefined);
});

test('an implicit closing is offered once, for a developed explanation only', () => {
  const explanation = 'TCP устанавливает соединение и контролирует порядок доставки пакетов. В отличие от TCP протокол UDP отправляет отдельные пакеты.';
  assert.deepEqual(direction(explanation), { kind: 'conclusion' });
  assert.equal(direction(explanation, { closed: false }), undefined);
  assert.equal(direction(explanation + ' В итоге выбор зависит от требований к доставке.'), undefined);
  assert.equal(direction(explanation + ' Для звонков важнее скорость, а для файлов важнее надёжность.'), undefined);
  assert.equal(direction('Поиск в хеш-таблице всегда выполняется за O(1), точнее, в среднем. В худшем случае из-за коллизий — O(n).'), undefined);
  assert.equal(direction('Стек хранит несколько элементов. Но сегодня у нас будет совсем другое занятие в университете.'), undefined);
});

test('opposite assertions are candidates for verification, ahead of any requested example', () => {
  const pairs = [
    ['Потоки разделяют общую память.', 'Потоки не разделяют общую память.'],
    ['Стек работает по принципу FIFO.', 'Стек работает по принципу LIFO.'],
    ['Алгоритм всегда находит ответ.', 'Алгоритм никогда не находит ответ.'],
    ['Threads share memory.', 'Threads do not share memory.'],
    ['The cache is empty.', 'The cache is not empty.'],
  ];
  for (const [previous, claim] of pairs) {
    assert.deepEqual(direction(previous + ' ' + claim, { question }), { kind: 'contradiction', previous });
    assert.deepEqual(direction(previous, { recent: [mic(claim)] }), { kind: 'contradiction', previous: claim });
  }
});

test('no conflict on self-corrections, qualification, changed subject or reported speech', () => {
  const first = 'Потоки разделяют общую память.';
  for (const phrase of [first, 'Точнее, потоки не разделяют общую память.', 'Потоки не разделяют общую память?',
    'Потоки не разделяют общую память, вернее, разделяют.', 'Он сказал, что потоки не разделяют общую память.',
    'Если потоки не разделяют общую память', 'Процессы не разделяют общую память.', 'Потоки не разделяют только общую память.',
    'Потоки не разделяют общую память в этом случае.']) {
    assert.equal(direction(first + ' ' + phrase), undefined, phrase);
  }
  assert.equal(direction(first + ' Точнее, это зависит от контекста. Потоки не разделяют общую память.'), undefined);
});

test('neither a conflict nor a closing cue borrows another speaker, playback or stale transcript', () => {
  const claim = 'Потоки разделяют общую память.';
  for (const recent of [
    [mic(claim, { source: 'Computer' })], [mic(claim, { duringVoicePlayback: true })], [mic(claim, { superseded: true })],
    [mic(claim, { at: 1 })], [mic(claim, { at: 10 })], [mic(claim), mic(claim, { source: 'Computer', at: 8 })],
  ]) {
    assert.equal(direction('Потоки не разделяют общую память.', { recent }), undefined);
    assert.equal(direction('Итак…', { recent }), undefined);
  }
});
