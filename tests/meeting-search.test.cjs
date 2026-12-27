const test = require('node:test');
const assert = require('node:assert/strict');
const { searchMeetings, fields, excerpt, visibleNotes, visibleAnswer } = require('../src/conversation/meeting-search.cjs');
const { translator } = require('../src/shared/i18n.js');

const ui = translator('en');

test('search strips transcript references and only interprets choice markup in assistant replies', () => {
  assert.equal(visibleNotes('a[[T12]]b \t [[T3]]!'), 'ab!');
  const text = '<choices><choice>When?</choice></choices>';
  const session = { messages: [{ role: 'user', text }, { role: 'assistant', text }], title: 'Calendar' };
  assert.deepEqual([...fields(session, ui)], [['chat', text], ['chat', 'When?'], ['title', 'Calendar']]);
  assert.equal(visibleAnswer({ suggestions: ['Later'] }, undefined), 'Later');
  const pending = 'Hello <choices><choice>Later';
  assert.equal(visibleAnswer({ state: 'working' }, pending), 'Hello');
  assert.equal(visibleAnswer({ state: 'completed' }, pending), pending);
});

test('each distinct search word must occur, even across fields, regardless of spacing', () => {
  const match = { id: 'hit', messages: [{ text: 'June' }], title: 'Report' };
  const partial = { id: 'miss', messages: [{ text: 'July' }], title: 'Report' };
  const query = '  report   \t June report  ';
  assert.deepEqual(searchMeetings([partial, match], query, ui), [{ id: 'hit', source: 'chat', snippet: 'June' }]);
  assert.deepEqual(searchMeetings([{ messages: [{}] }], 'missing', ui), []);
  const long = { id: 'long', messages: [{ text: 'Intro '.repeat(40) + '\n\nJune report' }] };
  assert.equal(searchMeetings([long], query, ui)[0].snippet, '…June report');
});

test('a full transcript hit needs no lookup of a later translated title', () => {
  const session = { id: 'full', transcript: [{ id: 'line', text: 'June report' }], messages: [], titleKey: 'Title' };
  const results = searchMeetings([session], 'June report', () => assert.fail('unnecessary translation'));
  assert.deepEqual(results, [{ id: 'full', snippet: 'June report', source: 'speech', transcriptEntry: 'line' }]);
});

test('snippets start at a paragraph or word boundary and collapse whitespace', () => {
  assert.equal(excerpt('  April  \t  May \n', 2), 'April May');
  const paragraph = '\n\n' + 'a'.repeat(52) + 'needle';
  assert.equal(excerpt(paragraph, 54), '…' + paragraph.trim());
  const line = 'discard ' + 'x'.repeat(49) + ' needle';
  assert.equal(excerpt(line, line.indexOf('needle')), '…' + line.slice(8));
});

test('a snippet ending exactly at 168 characters keeps its final word, a clipped word is dropped', () => {
  const line = 'x'.repeat(163) + ' word';
  assert.equal(excerpt(line, 0), line);
  assert.equal(excerpt(line + 'ing', 0), 'x'.repeat(163) + '…');
  assert.equal(excerpt(line + ' next', 0), line + '…');
});
