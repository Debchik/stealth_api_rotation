const test = require('node:test');
const assert = require('node:assert/strict');
const scenario = require('./helpers/app-scenario.cjs');

const question = 'Orion launch checklist';

function chat() {
  const app = scenario();
  app.run("knowledgeBase.indexDocument('a', 'alpha.txt', 'Orion launch checklist includes a backup.', 'global')");
  return app;
}

test('revoking search or refinement while waiting for embeddings applies to the submitted turn', { timeout: 5000 }, async () => {
  for (const option of ['knowledgeSearch', 'knowledgeAgent']) {
    const app = chat();
    const started = Promise.withResolvers(), delayed = Promise.withResolvers();
    app.application.materials.state.semanticIndex = {
      search() { started.resolve(); return delayed.promise; },
    };
    const refine = test.mock.fn(async () => '[]');
    app.codex.refineKnowledgeQuery = refine;
    await app.action('widget-preferences', { knowledgeAgent: true });
    const pending = app.send(question);
    await started.promise;
    await app.action('widget-preferences', { [option]: false });
    await app.action('widget-preferences', { [option]: true });
    delayed.resolve([]);
    const request = await pending;
    assert.equal(refine.mock.callCount(), 0);
    assert.equal(request.text.includes('backup'), option === 'knowledgeAgent');
    assert.equal(app.calls.length, 1);
  }
});

test('disabling a running provider refinement aborts it and ignores late suggestions', { timeout: 5000 }, async () => {
  const app = chat();
  const started = Promise.withResolvers(), delayed = Promise.withResolvers();
  app.codex.refineKnowledgeQuery = ({ signal }) => { started.resolve(signal); return delayed.promise; };
  await app.action('widget-preferences', { knowledgeAgent: true });
  const pending = app.send('When does the deployment start?');
  const signal = await started.promise;
  await app.action('widget-preferences', { knowledgeAgent: false });
  assert.equal(signal.aborted, true);
  delayed.resolve(JSON.stringify([question]));
  assert.doesNotMatch((await pending).text, /backup/);
});

test('a background update invalidates an already displayed source before preview approval', async () => {
  const app = chat();
  await app.action('preferences', { previewRequests: true });
  const pending = app.action('ask', { text: question });
  await new Promise(resolve => setImmediate(resolve));
  const preview = app.run('requestPreview');
  assert.match(preview.text, /backup/);
  app.run("knowledgeBase.documents.delete('a')");
  await app.action('resolve-request-preview', { id: preview.id, send: true });
  assert.equal(await pending, false);
  assert.equal(app.calls.length, 0);
  assert.equal(app.chat().messages.length, 0);
});

test('revoking access during a Codex writer conflict prevents a deferred retry or fork', async () => {
  const app = chat();
  app.run("active().codexTarget = { id:'linked' }; active().codexModeSelected = true");
  app.electron.dialog.showMessageBox = async () => {
    await app.action('widget-preferences', {knowledgeSearch:false});
    return { response:1 };
  };
  app.codex.ask = async request => {
    assert.match(request.text, /backup/);
    assert.equal(await request.onThreadConflict(), undefined);
  };
  await app.send(question);
});

test('local image OCR is the last fallback after typed text, speech and screen transcription', async () => {
  for (const input of ['image', 'speech', 'typed', 'transcribed', 'document']) {
    const app = chat();
    const image = input !== 'document';
    app.chat().attachments.push({
      id:'attachment', name:image ? 'shot.png' : 'regular.txt', kind:image ? 'image' : 'document',
      path:image ? '/synthetic/shot.png' : undefined, text:question,
    });
    if (input === 'speech') app.speak('Explain railway planning.');
    const request = await app.send({
      text: input === 'typed' ? 'Explain railway planning.' : '',
      screenText: input === 'transcribed' ? 'Explain railway planning.' : '',
    });
    assert.equal(request.text.includes('backup'), input === 'image', input);
    if (input === 'image') {
      assert.equal(app.chat().messages[0].knowledgeQuery, question);
      assert.equal(app.chat().messages[0].context.screenTranscription, false);
    }
  }
});

test('a retry uses the current mode, including older Plain questions with an empty saved query', async () => {
  for (const old of [false, true]) {
    const app = chat();
    await app.action('mode', 'plain');
    assert.doesNotMatch((await app.send(question)).text, /backup/);
    app.complete({text:'Unknown'});
    if (old) app.run("active().messages[0].knowledgeQuery = active().lastPreparedRequest.knowledgeQuery = ''");
    await app.action('mode', 'general');
    await app.action('retry');
    assert.match(app.calls.at(-1).text, /backup/);
    app.complete({text:'Available [1]'});
    await app.action('mode', 'plain');
    await app.action('retry');
    assert.doesNotMatch(app.calls.at(-1).text, /backup/);
  }
});

test('versioned citations survive profile changes, a failed retry and SQLite recovery without storing excerpts', async () => {
  const app = chat();
  app.run(`
    materialProfiles = [{id:'beta', name:'Beta'}];
    knowledgeBase.indexDocument('b', 'beta.txt', 'Orion launch checklist requires a signoff.', 'beta');
  `);
  const choose = step => app.action('select-answer-version', { sessionId:app.chat().id, messageIndex:1, step });
  const source = () => app.snapshot().session.messages[0].context.knowledgeSources?.[0].name;
  await app.send(question);
  app.complete({text:'First [1]'});
  await app.action('material-profile', 'beta');
  await app.action('retry');
  app.complete({text:'Second [1]'});
  assert.equal(source(), 'beta.txt');
  await choose(-1);
  assert.equal(source(), 'alpha.txt');
  await app.action('widget-preferences', {knowledgeSearch:false});
  await app.action('retry');
  assert.equal(source(), undefined);
  app.complete({status:'failed'});
  assert.equal(source(), 'alpha.txt');
  await app.action('retry');
  app.complete({text:'No sources'});
  assert.equal(source(), undefined);
  await app.run('flush()');
  await app.run('restoreHistory({})');
  await choose(-1);
  assert.equal(source(), 'beta.txt');
  await choose(-1);
  assert.equal(source(), 'alpha.txt');
  await app.action('retry');
  await app.run('flush()');
  const saved = (await app.historyStore.load()).sessions[0];
  assert.equal(saved.messages[0].context.knowledgeSources[0].name, 'alpha.txt');
  assert.equal(saved.messages[1].selectedAnswerVersion, 0);
  assert.doesNotMatch(JSON.stringify(saved), /backup|signoff/);
});

test('legacy history assigns its single source list only to the newest version and redacts memory labels', async () => {
  const app = chat();
  const target = {sessionId:app.chat().id, messageIndex:1};
  app.chat().messages = [
    { role:'user', text:question, context:{knowledgeSources:[{id:1, name:'private label', memory:true}]} },
    { role:'assistant', text:'Latest', state:'completed', selectedAnswerVersion:0,
      answerVersions:[{ role:'assistant', text:'Old', state:'completed' }] },
  ];
  await app.run('flush()');
  await app.run('restoreHistory({})');
  assert.equal(app.snapshot().session.messages[0].context.knowledgeSources, undefined);
  assert.doesNotMatch(JSON.stringify(app.chat()), /private label/);
  await app.action('select-answer-version', { ...target, step:1 });
  assert.deepEqual(app.snapshot().session.messages[0].context.knowledgeSources, [{id:1, memory:true}]);
});
