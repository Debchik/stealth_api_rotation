const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sessionFiles, needsScreen, selectSessionEntry, retryForSession, prepareSessionRequest, hasTypedMessage,
} = require('../src/conversation/session-request.cjs');
const {
  restoreTranscriptLabels, coveredNotesKeys, newNotesTranscript, selectTranscript,
  SELECTED_TRANSCRIPT_HEADING, SELECTED_TRANSCRIPT_PROMPT,
} = require('../src/conversation/transcript-window.cjs');

test('only explicit requests include pending files, shortcut files or a fresh screenshot', () => {
  const attachment = { id: 'local' }, shortcut = { id: 'shortcut' };
  const session = { attachments: [attachment] };
  const files = request => sessionFiles(session, request, [[shortcut]]);
  for (const kind of ['latest', 'auto-reply', 'notes', 'recap', 'email']) assert.deepEqual(files({ kind }), []);
  assert.deepEqual(files({ kind: 'assist', fromAnswer: true }), []);
  assert.deepEqual(files({ kind: 'quick-reply', quickReplyIndex: 0 }), [attachment, shortcut]);
  for (const quickReplyIndex of ['0', -1, 1]) {
    assert.deepEqual(files({ kind: 'quick-reply', quickReplyIndex }), [attachment]);
  }
  assert.deepEqual(sessionFiles({}, {}, []), []);
  const screen = (request, chat = {}) => needsScreen('assist', request, chat, true, true);
  assert.equal(screen({ text: 'question' }), true);
  assert.equal(screen({ text: 'question' }, session), false);
  assert.equal(screen({ text: 'question', fromAnswer: true }), false);
  assert.equal(screen({ text: 'question', screenText: 'OCR' }), false);
  assert.equal(screen({}), false);
  assert.equal(screen({ text: '  ' }), false);
  assert.throws(() => needsScreen('screen', {}, {}, true, false), /accepts images/);
});

test('attachment text is limited across the pending selection and shortcut together', () => {
  const document = n => ({ kind: 'document', text: 'x'.repeat(n) });
  assert.throws(() => prepareSessionRequest({
    session: { attachments: [document(120000)] }, request: { kind: 'quick-reply', quickReplyIndex: 0 },
    kind: 'quick-reply', quickReplies: [[document(80001)]],
  }), /200,000/);
});

test('selected transcript entries must still belong to this session in their original order', () => {
  const transcript = ['first', 'second'].map(id => ({ id, text: id, source: 'Computer' }));
  const select = request => selectSessionEntry({ id: 'here', transcript }, request);
  assert.deepEqual(select({ transcriptIndex: 0 }), { transcriptEntry: 'first' });
  assert.deepEqual(select({ transcriptEntry: 'second' }), { transcriptEntry: 'second' });
  for (const request of [
    { transcriptIndex: -1 }, { transcriptIndex: 2 }, { transcriptEntry: 'removed' },
    { sessionId: 'other', transcriptEntries: ['first'] },
    { sessionId: 'here', transcriptEntries: ['second', 'first'] },
    { sessionId: 'here', transcriptEntries: ['first', 'first'] },
  ]) assert.throws(() => select(request), /no longer available/);
});

test('retry recovers the user question without reusing generated labels, citations or screenshot text', () => {
  const retry = question => retryForSession({ messages: [
    { role: 'user', prompt: 'internal instructions', ...question },
    { role: 'assistant', kind: 'assist' },
  ] }).retry;
  const context = { knowledgeSources: [{ id: 1, name: 'Private' }], screenTranscription: true };
  const transcriptLabel = { offset: 7, lines: [{ text: ' quoted question ' }] };
  const request = retry({ text: 'Why? \n\nComputer: secret', transcriptLabel, context });
  assert.equal(request.knowledgeQuery, 'Why?');
  assert.deepEqual(request.context, { screenTranscription: true });
  assert.equal(retry({ text: 'Computer: secret', transcriptLabel: { ...transcriptLabel, offset: 0 } }).knowledgeQuery, 'quoted question');
  assert.equal(retry({ text: 'x'.repeat(4100), context }).knowledgeQuery, 'x'.repeat(2400));
  assert.equal(retry({ text: 'x'.repeat(4100) }).knowledgeQuery, 'x'.repeat(4000));
  assert.equal(retry({ text: 'Generated label', labelKey: 'Action' }).knowledgeQuery, undefined);
  assert.equal(retry({ text: '   previous query   ' }).knowledgeQuery, 'previous query');
  assert.equal(retry({ text: '', transcriptLabel: { offset: 0, lines: [] } }).knowledgeQuery, '');
  assert.equal(hasTypedMessage({ context, label: 'OCR' }), false);
  assert.equal(hasTypedMessage({ context: {}, transcriptLabel }), true);
  assert.equal(hasTypedMessage({ context: {}, transcriptLabel: { offset: 0 } }), false);
});

test('a retry with no original content fails, but a legacy image can still be clarified', () => {
  const session = { messages: [{ role: 'user' }, { role: 'assistant', text: 'old', state: 'completed' }] };
  assert.throws(() => retryForSession(session), /original request is no longer available/);
  session.messages[0].image = 'thumbnail';
  const { retry, inlineImage } = retryForSession(session, 1, { clarification: 'Why?' });
  assert.equal(inlineImage, 'thumbnail');
  assert.match(retry.prompt, /"text":"old"/);
  assert.ok(retry.prompt.endsWith('Why?'));
  session.lastPreparedRequest = { prompt: 'Stored prompt' };
  const restored = retryForSession(session).retry;
  assert.deepEqual(restored.images, []);
  assert.equal(restored.knowledgeQuery, '');
});

test('legacy notes cover the exact timestamp boundary and keep reference numbers after late speech', () => {
  assert.deepEqual(coveredNotesKeys({ notes: 'old' }), []);
  assert.deepEqual(newNotesTranscript({ notes: 'old' }), []);
  const transcript = [9, 10, 11].map(at => ({ id: String(at), at, text: 'Line ' + at, source: 'Computer' }));
  const session = { transcript, notes: 'old', notesAt: 10 };
  assert.deepEqual(coveredNotesKeys(session), ['9', '10']);
  assert.deepEqual(newNotesTranscript(session), [transcript[2]]);
  session.notesTranscriptKeys = ['10', '10', '11'];
  const selected = selectTranscript(session, 'notes', undefined, true);
  assert.equal(selected.text, '[[T3]] Computer: Line 9');
  assert.deepEqual(selected.includedKeys, ['9']);
});

test('legacy labels must match recorded speech unambiguously, including multiline and OCR boundaries', () => {
  const line = 'Computer: Answer\ncontinued';
  const transcript = ['Answer', 'Answer\ncontinued'].map(text => ({ source: 'Computer', text }));
  const recover = (text, context, prompt = 'Transcript:\n' + line) => {
    const message = { role: 'user', text, context: { transcriptCount: 1, ...context }, prompt };
    const session = { messages: [message], transcript, title: text.slice(0, 65) };
    restoreTranscriptLabels(session);
    return session;
  };
  const typed = 'Question\n\n';
  const screen = { screen: true }, ocr = { screenTranscription: true };
  assert.equal(recover(line + '\n\nOCR', ocr).messages[0].transcriptLabel.offset, 0);
  assert.equal(recover(line, {}, 'Transcript:\n' + line + '\nextra').messages[0].transcriptLabel, undefined);
  assert.equal(recover(line, {}, 'Transcript:\n' + line + '\n\nQuestion').messages[0].transcriptLabel.offset, 0);
  for (const [label, context] of [[typed + line, screen], [typed + line + '\n\nOCR', ocr]]) {
    const result = recover(label, context);
    const restored = result.messages[0].transcriptLabel;
    assert.equal(restored.offset, typed.length);
    assert.equal(restored.length, line.length);
    assert.equal(restored.lines[0].text, transcript[1].text);
    assert.equal(result.titleFromTranscript, true);
  }
  for (const [text, context] of [
    ['typed' + line, screen], [line + ' extra', screen], ['OCR', ocr], [line + '\n\n' + line + '\n\nOCR', ocr],
    [line + ' OCR', ocr], [line, { transcriptCount: 2 }],
  ]) assert.equal(recover(text, context).messages[0].transcriptLabel, undefined);
  const selected = recover(SELECTED_TRANSCRIPT_PROMPT, {}, SELECTED_TRANSCRIPT_HEADING + ':\n' + line);
  assert.equal(selected.titleKey, 'Ask about this line');
  assert.equal(selected.messages[0].labelKey, selected.titleKey);
});
