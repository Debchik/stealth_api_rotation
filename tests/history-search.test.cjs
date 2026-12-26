const test = require('node:test');
const assert = require('node:assert/strict');
const { HistoryDatabase } = require('../src/main/history-database.cjs');
const { searchTerm } = require('../src/main/history-search.cjs');
const { restoreTranscriptLabels } = require('../src/conversation/transcript-window.cjs');
const { searchMeetings } = require('../src/conversation/meeting-search.cjs');
const { translator } = require('../src/shared/i18n.js');

function fixture(t, ...sessions) {
  const db = new HistoryDatabase(':memory:');
  t.after(() => db.close());
  const save = (...changed) => db.write({ settings: {}, order: changed.map(chat => chat.id), changed });
  save(...sessions);
  return { db, save };
}

test('FTS candidates preserve substrings, unicode, literal punctuation and words in separate fields', t => {
  const chat = {
    id: 'hit', transcript: [{ text: 'Обсуждение бюджета' }, { text: 'Прогноз' }],
    messages: [{ text: 'ПЕРЕСЧЁТ 🔍🌍✨ a"b*c' }, { text: 'İx' }], notes: 'mid [[T5]]way',
  };
  const { db } = fixture(t, chat, { id: 'miss', messages: [{ text: 'something else' }] });
  assert.equal(searchTerm('🌍✨ БЮДЖЕТ пересчёт'), 'пересчет');
  for (const query of ['бюджет пересчет', 'чёт', '🌍✨ a"b*c', '🔍🌍✨', 'İx', 'прогноз midway', '[[T5]]']) {
    assert.deepEqual(db.candidates(query), ['hit'], query);
  }
  for (const query of ['a б', '🌍✨', 'a\0b', 'abc\ud800']) assert.equal(db.candidates(query), null);
  assert.deepEqual(db.candidates('"OR"'), []);
});

test('FTS indexes only searchable fields and follows version selection and interrupted answers', t => {
  const message = {
    text: 'newest', role: 'assistant', answerVersions: [{ text: 'earliest' }, { text: 'middle' }],
    selectedAnswerVersion: 0,
  };
  const chat = {
    id: 'versioned', messages: [message, { text: 'typed', prompt: 'private' }],
    transcriptReplies: [{ text: 'aside' }], attachments: [{ text: 'document' }],
  };
  const { db, save } = fixture(t, chat);
  for (const query of ['private', 'aside', 'document', 'newest', 'middle']) assert.deepEqual(db.candidates(query), []);
  assert.deepEqual(db.candidates('earliest'), ['versioned']);
  message.state = 'working';
  save(chat);
  assert.deepEqual(db.candidates('earliest'), ['versioned']);
  assert.deepEqual(db.candidates('newest'), ['versioned']);
  assert.equal(message.state, 'working');
  message.state = 'completed';
  message.selectedAnswerVersion = 1;
  save(chat);
  assert.deepEqual(db.candidates('middle'), ['versioned']);
  assert.deepEqual(db.candidates('newest'), []);
  assert.deepEqual(db.candidates('earliest'), []);
});

test('restored transcript labels and translated actions stay searchable across UI locales', t => {
  const text = 'Speaker 2 (Computer): discussion';
  const chat = {
    id: 'labels', transcript: [{ source: 'Computer', speaker: 2, text: 'discussion' }],
    messages: [
      { role: 'user', text, context: { transcriptCount: 1 }, prompt: 'Transcript:\n' + text },
      { role: 'user', labelKey: 'Ask about this line' },
    ],
  };
  restoreTranscriptLabels(chat);
  const { db } = fixture(t, chat);
  for (const locale of ['en', 'ru', 'de']) {
    const ui = translator(locale);
    for (const query of [ui('Computer'), ui('Speaker {number}', { number: 2 }), ui('Ask about this line')]) {
      assert.equal(searchMeetings([chat], query, ui).length, 1);
      assert.deepEqual(db.candidates(query), ['labels'], query);
    }
  }
});

test('FTS changes commit with entries, including truncation and cascading chat deletion', t => {
  const chat = { id: 'first', messages: [{ text: 'original' }, { text: 'truncated' }] };
  const { db, save } = fixture(t, chat);
  chat.messages = [{ text: 'replacement' }];
  const invalid = { id: 'second', messages: [{ text: 'invalid', value: 1n }] };
  assert.throws(() => save(chat, invalid), /BigInt/);
  assert.deepEqual(db.candidates('replacement'), []);
  assert.deepEqual(db.candidates('original'), ['first']);
  assert.deepEqual(db.candidates('truncated'), ['first']);
  save(chat);
  assert.deepEqual(db.candidates('truncated'), []);
  assert.deepEqual(db.candidates('original'), []);
  assert.deepEqual(db.candidates('replacement'), ['first']);
  save({ id: 'second', messages: [{ text: 'unrelated' }] });
  assert.deepEqual(db.candidates('replacement'), []);
  assert.deepEqual(db.candidates('unrelated'), ['second']);
});

test('a change in bundled translations refreshes labels before using the index again', t => {
  const chat = { id: 'translated', messages: [{ labelKey: 'Ask about this line' }] };
  const { db, save } = fixture(t, chat);
  const query = translator('ru')('Ask about this line');
  db.db.exec("UPDATE search_catalog SET digest = 'previous'; DELETE FROM history_fts WHERE rowid IN (SELECT id FROM entries)");
  assert.equal(db.candidates(query), null);
  save(chat);
  assert.deepEqual(db.candidates(query), ['translated']);
});

test('SQLite history finds follow-ups and displays only the selected version without markup', t => {
  const answer = { role: 'assistant', text: 'Done', suggestions: ['Explain caching?'],
    answerVersions: [{ role: 'assistant', text: 'First <choices><choice>Explain replication?</choice></choices>' }] };
  const chat = { id: 'followups', messages: [answer] };
  const { db, save } = fixture(t, chat);
  assert.deepEqual(db.candidates('caching'), [chat.id]);
  assert.deepEqual(db.candidates('replication'), []);
  answer.selectedAnswerVersion = 0;
  save(chat);
  assert.deepEqual(db.candidates('replication'), [chat.id]);
  assert.deepEqual(db.candidates('caching'), []);
  const [hit] = searchMeetings([chat], 'replication', translator('en'));
  assert.match(hit.snippet, /Explain replication/);
  assert.doesNotMatch(hit.snippet, /<choice/);
});
