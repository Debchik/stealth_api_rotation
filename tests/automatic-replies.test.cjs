const test = require('node:test');
const assert = require('node:assert/strict');
const { detectQuestion, planAutomaticReply, questionWords } = require('../src/conversation/automatic-replies.cjs');

const questions = { questionFilter: 'questions' };
const line = (id, text, at, fields) => ({ id, text, at, source: 'Computer', ...fields });

function plan(transcript, { messages = [], modeId, pending, preferences, semantic } = {}) {
  const keys = new Set(pending ?? transcript.map(row => row.id));
  return planAutomaticReply({ messages, modeId, transcript }, keys, preferences, modeId, semantic);
}

test('only the final spoken sentence can invite a short reply', () => {
  for (const [text, words] of [
    ['All done.  How are you?  \n…', 'how are you'],
    ['Finished\n\n  Can you', 'can you'],
    ['Why', 'why'], ['Как', 'как'], ['Redis?', 'redis'], ['Redis？  ', 'redis'],
    ['Why? Done.', ''], ['I think can you', ''], ['Can youth vote', ''],
    ['Yes?', ''], ['Да?', ''], ['…', ''], ['What happens if?', ''],
  ]) assert.equal(questionWords(text), words, text);
});

test('one-word commands and questions trigger replies, fillers and substrings do not', () => {
  for (const text of ['покажи', 'объясни', 'поясни', 'уточни', 'повтори', 'продолжай', 'помоги', 'help', 'SQL?', 'How']) {
    assert.deepEqual(plan([line('a', text, 1)]), { end: 'a' }, text);
  }
  for (const text of ['selfhelp', 'helpful', 'um Redis', 'Redis', 'uh']) {
    assert.equal(plan([line('a', text, 1)]), undefined, text);
  }
});

test('only closed questions accept a bare confirmation, acknowledgments never answer them', () => {
  function reply(question, text) {
    return plan([line('q', question, 1), line('a', text, 4, { source: 'Me' })], { pending: ['a'] });
  }
  const confirmations = ['да', 'нет', 'ок', 'окей', 'ага', 'угу', 'согласен', 'согласна',
    'yes', 'no', 'ok', 'okay', 'sure', 'yep', 'nope', 'Yes, thanks'];
  for (const text of confirmations) {
    assert.deepEqual(reply('Ready?', text), { end: 'a' }, text);
    assert.equal(reply('Why now?', text), undefined, text);
  }
  for (const text of ['спасибо', 'понял', 'поняла', 'понятно', 'ясно', 'хорошо', 'ладно', 'thanks', 'right', 'understood']) {
    assert.equal(reply('Ready?', text), undefined, text);
  }
  for (const question of ['Today or tomorrow?', 'Or later?', 'Soon or?', 'Сегодня или завтра?']) {
    assert.equal(reply(question, 'yes'), undefined, question);
    assert.deepEqual(reply(question, 'Tomorrow'), { end: 'a' }, question);
  }
});

test('a microphone answer can refer to a completed assistant question within the capture window', () => {
  const assistant = { role: 'assistant', state: 'completed', completedAt: 10, text: 'Which database?' };
  function answer(at, message = assistant, previous = [], source = 'Me') {
    return plan([...previous, line('a', 'Redis', at, { source })], {
      pending: ['a'], messages: [message, { transcriptQuote: true, role: 'user' }],
    });
  }
  for (const at of [9.75, 30]) assert.deepEqual(answer(at), { end: 'a' });
  for (const at of [9.74, 30.01]) assert.equal(answer(at), undefined);
  for (const kind of ['notes', 'recap', 'email']) assert.equal(answer(11, { ...assistant, kind }), undefined);
  assert.equal(answer(11, { ...assistant, state: 'working' }), undefined);
  assert.equal(answer(11, assistant, [], 'Computer'), undefined);
  assert.deepEqual(answer(12, assistant, [line('prior', 'Done.', 10)]), { end: 'a' });
  assert.equal(answer(12, assistant, [line('prior', 'Done.', 11)]), undefined);
});

test('short replies need a different speaker and at most twenty seconds since the question ended', () => {
  const question = line('q', 'Which database?', 1, { duration: 10, speaker: 1 });
  function answer(at, speaker, source = 'Computer') {
    return plan([question, line('a', 'Redis', at, { speaker, source })], { pending: ['a'] });
  }
  assert.equal(answer(15, 1), undefined);
  assert.deepEqual(answer(15, 1, 'Me'), { end: 'a' });
  assert.deepEqual(answer(31, 2), { end: 'a' });
  assert.equal(answer(31.01, 2), undefined);
  const playback = line('voice', 'Goodbye.', 12, { duringVoicePlayback: true });
  assert.deepEqual(plan([question, playback, line('a', 'Redis', 13, { source: 'Me' })], { pending: ['a'] }), { end: 'a' });
});

test('short replies use a complete split question only when it immediately precedes the answer', () => {
  const split = [line('q1', 'What', 1), line('q2', 'database', 2), line('q3', 'today', 3)];
  const answer = line('a', 'Redis', 5, { source: 'Me' });
  assert.deepEqual(plan([...split, answer]), { end: 'a' });
  const reply = [line('q', 'Ready?', 1), line('skip', 'Why now?', 3), { ...answer, text: 'yes' }];
  assert.deepEqual(plan(reply, { pending: ['q', 'a'] }), { end: 'q' });
});

test('interview and assessment modes filter statements, ordinary meetings allow them', () => {
  const preferences = { questionFilter: 'mode' };
  const rows = [line('a', 'We finished the migration.', 1)];
  for (const modeId of ['interview', 'recruiter', 'behavioral', 'coding', 'case', 'system-design',
    'exam', 'exam-practice', 'assessment', 'project-defense']) {
    assert.equal(plan(rows, { modeId, preferences }), undefined, modeId);
  }
  assert.deepEqual(plan(rows, { modeId: 'meeting', preferences }), { end: 'a' });
});

test('question filtering waits for a complete request and skips background and disabled microphone turns', () => {
  const unfinished = line('first', 'Could you implement', 1);
  assert.deepEqual(plan([unfinished], { preferences: questions }), { awaitContinuation: true });
  const rows = [unfinished, line('last', 'a cache', 8)];
  const result = plan(rows, { preferences: questions });
  assert.equal(result.question, 'Could you implement a cache');
  assert.equal(result.end, 'last');
  const mic = line('mic', 'What next?', 10, { source: 'Me' });
  assert.equal(plan([mic], { preferences: questions }), undefined);
  assert.equal(plan([mic], { preferences: { ...questions, micQuestions: true } }).end, 'mic');
  assert.equal(plan([line('q', 'Why now?', 1), line('b', 'Thanks', 6), mic], { preferences: questions }).end, 'q');
});

test('pending questions preserve semantic clause order and stop at an intervening statement', () => {
  const first = line('a', 'I would appreciate details.', 1);
  const last = line('b', 'How does it work?', 9);
  const semantic = new Map([
    ['a', [{ text: first.text, prediction: { intent: 'request', confidence: 91 }, vector: [1, 0] }]],
    ['b', [{ text: last.text, vector: [0, 1] }]],
  ]);
  const result = plan([first, last], { preferences: questions, semantic });
  assert.equal(result.question, first.text + ' ' + last.text);
  assert.deepEqual(result.clauses.map(c => c.vector), [[1, 0], [0, 1]]);
  const rows = [first, line('pause', 'We finished yesterday.', 5), last];
  assert.equal(plan(rows, { preferences: questions, semantic }).question, last.text);
  const fragment = line('lead', 'I need help with', 1);
  assert.equal(plan([fragment, last], { preferences: questions }).question, 'I need help with How does it work?');
});

test('the question planner distinguishes an unlabeled line from a microphone turn', () => {
  const unlabeled = line('q', 'When is the deadline?', 1, { source: '' });
  const mic = line('mic', 'What time?', 4, { source: 'Me' });
  const result = plan([unlabeled, mic], { preferences: { ...questions, micQuestions: false } });
  assert.equal(result.end, unlabeled.id);
  assert.equal(result.question, unlabeled.text);
});

test('question planning falls back to the spoken words when predictions have no lookup method', () => {
  const question = line('q', 'How does the cache work?', 1);
  const result = plan([question], { preferences: questions, semantic: {} });
  assert.equal(result.question, question.text);
  assert.equal(result.end, question.id);
  assert.deepEqual(result, plan([question], { preferences: questions }));
});

test('a topic needs prior context, and only statements complete an unfinished question', () => {
  assert.equal(detectQuestion('Cost'), undefined);
  assert.equal(detectQuestion('Cost', {}, 'We are migrating Redis.').confidence, 72);
  const strict = { questionSensitivity: 0 };
  assert.equal(detectQuestion('What happens if? The cache fails.', strict).question, 'What happens if? The cache fails.');
  assert.equal(detectQuestion('What happens if? Another issue?', strict).question, 'What happens if?');
});

test('requests and indirect cues must start the sentence, including after polite openers', () => {
  for (const text of ['Please so explain indexes', 'Tell me', 'Explain']) {
    assert.equal(detectQuestion(text)?.confidence, 94, text);
  }
  assert.equal(detectQuestion('Есть ли')?.confidence, 87);
  for (const text of ['We explain indexes', 'I wonder is there time', 'Redis']) {
    assert.equal(detectQuestion(text), undefined, text);
  }
});

test('logistics filtering only suppresses whole meeting checks', () => {
  for (const text of ['Can you see presentation?', 'Can everyone see slides?', 'Давайте подождём?',
    'Давайте пока подождём Сергея?', 'Работает ли камера?', 'Take a break?', 'Is audio working?',
    'А теперь слышно меня сейчас?', 'Can we start?']) {
    assert.equal(detectQuestion(text), undefined, text);
    assert.equal(detectQuestion(text, { ignoreLogistics: false })?.question, text, text);
  }
  for (const text of ['Why can you hear me?', 'Can you hear me in the recording?',
    'Why can we start?', 'Can we start a transaction?', 'Можно сейчас начать?', 'Can we start теперь запись?']) {
    assert.equal(detectQuestion(text)?.question, text, text);
  }
});

test('classification respects the exact sensitivity cutoff and optional logistics override', () => {
  const request = { intent: 'request', confidence: 66 };
  const text = 'More details please.';
  assert.equal(detectQuestion(text, {}, '', request)?.confidence, 66);
  assert.equal(detectQuestion(text, { questionSensitivity: 49 }, '', request), undefined);
  assert.equal(detectQuestion(text, { ignoreLogistics: false }, '', request)?.question, text);
  const logistics = { intent: 'logistics', confidence: 99 };
  assert.equal(detectQuestion('У вас работает звук?', { ignoreLogistics: false }, '', logistics)?.confidence, 76);
  assert.equal(detectQuestion('У вас работает звук?', {}, '', logistics), undefined);
});
