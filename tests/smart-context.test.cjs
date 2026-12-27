const test = require('node:test');
const assert = require('node:assert/strict');
const scenario = require('./helpers/app-scenario.cjs');
const { estimateContext } = require('../src/conversation/context-budget.cjs');
const { conversationHistory } = require('../src/providers/chat-routing.cjs');

test('unchanged history is tokenized once across requests, edits and selected versions are counted separately', t => {
  const tokenizer = require('gpt-tokenizer/encoding/o200k_base');
  const count = t.mock.method(tokenizer, 'countTokens');
  const user = { role: 'user', text: 'Label', prompt: 'Hello', images: [{ path: 'image.png' }] };
  const answer = { role: 'assistant', state: 'completed', text: 'Hi', answerVersions: [
    { role: 'assistant', state: 'completed', text: 'One two three' },
  ] };
  const session = { messages: [user, answer] };
  const measure = acceptsImages => {
    const history = conversationHistory(session, {}, acceptsImages);
    return estimateContext({ history, window: 8192 }).inputTokens;
  };
  assert.equal(measure(false), 10);
  assert.equal(measure(true), 4106);
  assert.equal(count.mock.callCount(), 2);
  user.prompt = 'One two';
  answer.selectedAnswerVersion = 0;
  assert.equal(measure(false), 13);
  delete answer.selectedAnswerVersion;
  assert.equal(measure(false), 11);
  assert.equal(count.mock.callCount(), 4);
  assert.deepEqual(conversationHistory(session, {}, true), [
    { role: 'user', text: 'One two', images: ['image.png'] }, { role: 'assistant', text: 'Hi', images: [] },
  ]);
});

function longChat(provider, window) {
  const app = scenario();
  app.run(`selectedProvider='${provider}';active().messages=[
    {role:'user',text:'Project Indigo starts on Monday.'},
    {role:'assistant',state:'completed',text:'Old answer. '.repeat(4500)+'See Appendix B.'},
    {role:'user',text:'Which team?'},
    {role:'assistant',state:'completed',text:'The blue team.'}
  ]`);
  app.codex.contextBudget = () => ({ window });
  app.electron.dialog.showMessageBox = async (_, options) => assert.fail(options.detail);
  return app;
}

for (const window of [4096, undefined]) {
  test('direct API fits older history locally and keeps recent turns and original chat, window ' + window, async () => {
    const app = longChat('ollama', window);
    await app.run("ask({text:'Next question?'}, [], {automatic:true})");
    const [request] = app.calls;
    assert.equal(estimateContext({ ...request, window:window || 8192 }).exceeds, false);
    assert.deepEqual(Array.from(request.history.slice(-2), item => item.text), ['Which team?', 'The blue team.']);
    assert.match(JSON.stringify(request), /Project Indigo/);
    assert.match(JSON.stringify(request), /See Appendix B/);
    assert.ok(request.text.endsWith('Next question?'));
    assert.equal(app.chat().messages[1].text, 'Old answer. '.repeat(4500)+'See Appendix B.');
    assert.equal(app.chat().messages.at(-2).prompt, 'Next question?');
    assert.equal(app.chat().messages.at(-2).context.compactedMessages, 2);
    app.complete({text:'Done.'});
    app.codex.contextBudget = () => ({ window: 100000 });
    const full = await app.send('Continue');
    assert.equal(full.history[1].text, app.chat().messages[1].text);
  });
}

test('managed overflow continues with a bounded local replay and a fresh provider thread', async () => {
  const app = longChat('codex', 4096);
  app.chat().threadId = 'old';
  app.codex.contextBudget = ({threadId}) => ({ window:4096, usedTokens:threadId ? 4100 : undefined });
  const next = await app.send('Go ahead.');
  assert.ok(!next.threadId);
  assert.match(next.text, /Project Indigo.*Which team.*The blue team.*Go ahead/s);
  assert.equal(estimateContext({ ...next, window:4096 }).exceeds, false);
  app.complete({ thread:'new', text:'Result.' });
  app.codex.contextBudget = () => ({window:4096, usedTokens:1200});
  assert.equal((await app.send('Again.')).threadId, 'new');
});

test('linked chats never silently switch threads under pressure', async () => {
  const app = longChat('codex', 4096);
  app.chat().codexTarget = { id:'linked' };
  app.codex.contextBudget = () => ({ window:4096, usedTokens:4050 });
  await assert.rejects(app.run("ask({text:'Go on.'}, [], {automatic:true})"), /exceed the model/);
  assert.equal(app.calls.length, 0);
});

test('a late overflow restores only undelivered speech and attachments for the next turn', async () => {
  const app = scenario();
  app.speak('First line.', {id:'a'});
  await app.send('What was said?');
  app.complete({text:'First line.', thread:'previous'});
  app.speak('Отпуск на месяц согласован.', {id:'b'});
  await app.action('screen');
  const [image] = app.chat().attachments;
  assert.match((await app.send('Итог?')).text, /Отпуск на месяц/);
  const added = { kind:'document', name:'extra', text:'extra text', id:'extra' };
  app.chat().attachments.push(added);
  app.codex.emit('completed', { status:'failed', error:{codexErrorInfo:'contextWindowExceeded'} });
  assert.deepEqual(Array.from(app.chat().sentTranscriptKeys), ['a']);
  assert.deepEqual(Array.from(app.chat().attachments, file => file.id), [image.id, 'extra']);
  const next = await app.send('Что решено?');
  assert.match(next.text, /Отпуск на месяц/);
  assert.doesNotMatch(next.text, /Итог/);
  assert.equal(next.images.length, 1);
  assert.ok(!next.threadId);
});

test('automatic transcript selection scales down to whole recent utterances while keeping the typed question', async () => {
  const app = scenario();
  app.codex.contextBudget = () => ({window:2200});
  for (let i=0; i<100; i++) app.speak('Item ' + i + ': ' + 'Слово. '.repeat(25), {id:String(i), at:i*15});
  await app.run("ask({text:'Current question?'}, [], {automatic:true})");
  const [request] = app.calls;
  assert.equal(estimateContext({ ...request, window:2200 }).exceeds, false);
  assert.match(request.text, /Item 99: .*Current question\?/s);
  assert.doesNotMatch(request.text, /Item 0:/);
  const { context } = app.chat().messages[0];
  assert.ok(context.transcriptCount > 0 && context.omittedTranscriptSegments > 0);
  assert.equal(context.transcriptCount + context.omittedTranscriptSegments, 100);
});

test('cancelled preview leaves a full thread intact and an accepted replay uses the same payload', async () => {
  const app = longChat('codex', 4096);
  app.chat().threadId = 'original';
  app.run('preferences.previewRequests = true');
  const ask = async send => {
    const pending = app.action('ask', {text:'Proceed.'});
    await new Promise(resolve => setImmediate(resolve));
    const preview = app.run('requestPreview');
    assert.equal(preview.thread, false);
    assert.equal(preview.adjustments.threadRestarted, true);
    assert.equal(preview.adjustments.compactedMessages, 2);
    assert.equal(app.chat().threadId, 'original');
    await app.action('resolve-request-preview',{id:preview.id, send});
    await pending;
    return preview;
  };
  await ask(false);
  assert.equal(app.calls.length, 0);
  assert.equal(app.chat().messages.length, 4);
  const preview = await ask(true);
  assert.equal(app.calls[0].text, preview.text);
  app.complete({thread:'new', text:'Result.'});
  app.run('preferences.previewRequests=false');
  // With no provider usage report, only the bounded replay should be counted.
  assert.equal((await app.send('Continue.')).threadId, 'new');
});

test('a provider rejection lowers the next replay budget without repeating or losing the question', async () => {
  const app = longChat('ollama', 20000);
  const first = await app.send('Keep this question.');
  const original = first.history[1].text;
  app.codex.emit('completed', {status:'failed', error:{code:'context_length_exceeded'}});
  assert.equal(app.calls.length, 1);
  await app.action('retry');
  const retried = app.calls.at(-1);
  assert.equal(retried.text, 'Keep this question.');
  assert.ok(retried.history[1].text.length < original.length);
  assert.equal(app.chat().messages[1].text, original);
  assert.equal(app.chat().messages.length, 6);
});

test('managed replay renumbers only kept images and never sends failed or deselected answers', async () => {
  const app = longChat('claude', 6400);
  const { messages } = app.chat();
  messages[0].images = [{path:'/old.png'}];
  messages[2].images = [{path:'/new.png'}];
  messages[3].answerVersions = [{role:'assistant',state:'completed',text:'Approved version.'}];
  messages[3].selectedAnswerVersion = 0;
  messages.push({role:'user',text:'Hidden question',images:[{path:'/hidden.png'}]},
    {role:'assistant',state:'failed',text:'Hidden failure'});
  const request = await app.send('Final?');
  assert.deepEqual(Array.from(request.images), ['/new.png']);
  assert.match(request.text, /Which team\?","images":\[1\].*Approved version/);
  assert.doesNotMatch(request.text, /Hidden|The blue team/);
  assert.equal(estimateContext({...request, window:6400}).exceeds, false);
});

test('unknown limits warn before sending oversized mandatory data and keep the draft intact', async () => {
  const app = scenario();
  app.chat().draft = 'This question must stay.';
  app.chat().attachments.push({kind:'document', name:'required.txt', id:'required', text:'Required. '.repeat(6000)});
  let shown;
  app.electron.dialog.showMessageBox = async (_, options) => { shown = options; return {response:0}; };
  await assert.rejects(app.send(app.chat().draft), /exceed the model/);
  assert.match(shown.detail, /actual limit may differ/i);
  assert.equal(app.calls.length, 0);
  assert.equal(app.chat().attachments.length, 1);
  assert.equal(app.chat().draft, 'This question must stay.');
});

test('the fresh thread honors the known window of the active model even if metadata only exists on the original thread', async () => {
  const app = longChat('codex', 4096);
  app.chat().threadId = 'old';
  app.chat().messages[1].text = 'Reply. '.repeat(2300);
  app.codex.contextBudget = ({threadId}) => threadId ? {window:4096, usedTokens:4090} : {};
  const request = await app.send('Proceed.');
  assert.equal(estimateContext({...request, window:4096}).exceeds, false);
});

test('the serialized API request matches the approved window text, memory and compacted history', async t => {
  const directory = require('./helpers/test-directory.cjs');
  const { DirectClient } = require('../src/providers/direct-client.cjs');
  const { findProvider } = require('../src/providers/catalog.cjs');
  const app = scenario({dataDir:await directory(t, 'reviewed-context')});
  const sent = [];
  const client = new DirectClient(findProvider('custom'), async (url, request) => {
    if (url.endsWith('/models')) return Response.json({data:[{id:'fixture', input_modalities:['text'], context_length:4096}]});
    assert.ok(url.endsWith('/chat/completions'));
    sent.push(JSON.parse(request.body));
    return Response.json({choices:[{message:{content:'Reviewed.'}}]});
  });
  const { models } = await client.connect({baseURL:'http://localhost:8000/v1'});
  app.run("selectedProvider='custom'; selectedModel='fixture'; active().messages=[{role:'user',text:'First?'},{role:'assistant',state:'completed',text:'Old text. '.repeat(4000)}]");
  app.application.providers.state.models = models;
  app.codex.contextBudget = request => client.contextBudget(request);
  app.codex.ask = request => client.ask(request);
  for (const event of ['delta', 'completed']) client.on(event, value => app.codex.emit(event, value));
  const memory = 'Velvet subscriptions cost 42 credits.';
  const { createdMemoryId } = await app.action('save-memory', {profileId:'global', text:memory});
  const id = 'window:812:0';
  app.application.settings.state.preferences.contextTarget = {kind:'window', id};
  app.application.attachments.readWindowText = async () => ({selection:'Lavender selection', document:'Blue document'});
  await app.action('window-text', {id, field:'selection', enabled:true});
  await app.action('window-text', {id, field:'document', enabled:true});
  const question = 'What do Velvet subscriptions cost?';
  const ask = app.action('ask', {text:question});
  for (let i=0; i<100 && !app.run('requestPreview'); i++) await new Promise(resolve=>setTimeout(resolve, 3));
  const preview = app.run('requestPreview');
  assert.equal(sent.length, 0);
  assert.match(preview.text, /42 credits.*Lavender selection.*Blue document/s);
  assert.equal(preview.adjustments.compactedMessages, 2);
  await app.action('resolve-request-preview',{id:preview.id, send:true});
  await ask;
  const [body] = sent;
  assert.equal(body.messages.at(-1).content, preview.text);
  assert.equal(body.messages[0].content, preview.instructions);
  assert.deepEqual(body.messages.slice(1,-1), Array.from(preview.history, item=>({role:item.role,content:item.text})));
  assert.equal(app.chat().messages.at(-1).text, 'Reviewed.');
  assert.doesNotMatch(JSON.stringify(app.chat()), /42 credits|Lavender selection|Blue document/);
  await app.action('remove-knowledge-document', createdMemoryId);
  await app.action('retry');
  assert.equal(sent.length, 2);
  assert.doesNotMatch(JSON.stringify(sent[1]), /42 credits|Lavender selection|Blue document/);
});

test('the tokenizer warms after launch and skips the warmup while the app is busy', t => {
  // Earlier requests cache the token counter. Simulate a fresh launch for this test.
  const budget = require.resolve('../src/conversation/context-budget.cjs');
  const previous = require.cache[budget];
  delete require.cache[budget];
  t.after(() => { require.cache[budget] = previous; });
  const { scheduleTokenizerWarmup, tokenizerReady } = require(budget);
  const tokenizer = require('gpt-tokenizer/encoding/o200k_base');
  const count = t.mock.method(tokenizer, 'countTokens');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let idle = true;
  scheduleTokenizerWarmup(() => idle);
  assert.equal(count.mock.callCount(), 0);
  idle = false;
  t.mock.timers.tick(1000);
  assert.equal(tokenizerReady(), false);
  assert.equal(count.mock.callCount(), 0);
  idle = true;
  scheduleTokenizerWarmup(() => idle);
  t.mock.timers.tick(999);
  assert.equal(tokenizerReady(), false);
  t.mock.timers.tick(1);
  assert.equal(tokenizerReady(), true);
  assert.equal(count.mock.callCount(), 1);
});
