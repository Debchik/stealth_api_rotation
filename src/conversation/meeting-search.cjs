const { transcriptKey } = require('./transcript-groups.cjs');
const { selectedAnswer } = require('./answer-versions.cjs');
const { sessionTitle, chatMessageText } = require('../shared/i18n.js');
const { answerParts, validSuggestions } = require('../shared/answer-voice.js');

const fold = text => text.toLowerCase().replace(/ё/g, 'е');

function excerpt(text, offset) {
  // Prefer a complete paragraph or word without pushing the match out of view.
  let start = Math.max(0, offset - 54);
  const before = text.slice(start, offset);
  const paragraph = before.lastIndexOf('\n\n');
  if (paragraph >= 0) start += paragraph + 2;
  else if (start && !/\s/u.test(text[start - 1])) start += before.match(/^\S*\s+/u)?.[0].length || 0;
  const end = start + 168;
  let snippet = text.slice(start, end);
  if (text.length > end && !/\s/u.test(text[end])) snippet = snippet.replace(/\s\S{1,24}$/u, '');
  return (start ? '…' : '') + snippet.trim().replace(/\s+/gu, ' ') + (text.length > end ? '…' : '');
}

function* fields(session, ui) {
  for (const entry of session.transcript || []) yield ['speech', entry.text, entry];
  if (session.notes) yield ['notes', session.notes.replace(/[ \t]*\[\[T\d+\]\]/g, '')];
  for (const message of session.messages) {
    const selected = selectedAnswer(message);
    const value = chatMessageText(ui, selected);
    if (message.role !== 'assistant') {
      yield ['chat', value];
      continue;
    }
    // Parse before truncating so a snippet never cuts through a choice tag.
    const { text, choices } = answerParts(value || '', selected.state === 'working');
    const suggestions = validSuggestions(selected.suggestions) ? selected.suggestions : choices;
    yield ['chat', [text, ...suggestions].filter(Boolean).join(' · ')];
  }
  yield ['title', sessionTitle(ui, session)];
}

// A match can span several speakers, or a decision and its follow-up in the notes.
function searchMeetings(sessions, query, ui) {
  const words = [...new Set(fold(query.trim()).split(/\s+/u))];
  const result = [];
  for (const session of sessions) {
    const found = new Set();
    let best = 0, hit;
    for (const [source, text, entry] of fields(session, ui)) {
      if (!text) continue;
      const line = fold(text);
      let count = 0, offset = Infinity;
      for (const word of words) {
        const pos = line.indexOf(word);
        if (pos < 0) continue;
        offset = Math.min(pos, offset);
        found.add(word);
        count++;
      }
      if (count > best) {
        hit = { id: session.id, source, snippet: excerpt(text, offset) };
        if (entry) hit.transcriptEntry = transcriptKey(entry);
        best = count;
        if (best === words.length) break;
      }
    }
    if (hit && found.size === words.length) result.push(hit);
  }
  return result;
}

module.exports = { searchMeetings };
