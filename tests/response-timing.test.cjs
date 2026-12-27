const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./helpers/workflow-harness.cjs');

test('response timing includes flush, speech pause and streaming, excludes preview time', async () => {
  let ms = 0;
  const h = harness({ now: () => ms });
  h.run("Date.now=()=>100000; listening=true; preferences.previewRequests=true");
  h.audio.flush = async () => { ms = 170; };
  h.audio.emit('transcript', {sessionId:h.run('active().id'), at:96, source:'Computer', text:'How soon?', speechEndedAt:98.5, duration:3.4});
  const pending = h.run("action('ask', {text:'answer'})");
  await new Promise(resolve => setImmediate(resolve));
  ms = 5170;
  await h.run("action('resolve-request-preview',{id:requestPreview.id,send:true})");
  await pending;
  h.codex.emit('delta', ' ');
  ms = 5360;
  h.codex.emit('delta', 'Answer');
  ms = 6120;
  h.codex.emit('completed', {status:'completed'});
  assert.deepEqual({...h.run('active().messages.at(-1).responseTiming')}, {
    firstMs:360, totalMs:1120, speechFirstMs:1860, speechTotalMs:2620, reviewMs:5000, preparationMs:170,
  });
});

test('display timings include the panel round trip and cannot be overwritten by stale frames', async () => {
  let ms = 0;
  const h = harness({now:() => ms});
  await h.run("action('ask','Question')");
  ms = 180;
  h.codex.emit('delta', 'First line');
  const first = h.run('pendingPaint()');
  assert.equal(first.complete, false);
  assert.equal(h.run('pendingPaint()'), undefined);
  ms = 230;
  const ack = value => h.run("action('answer-painted'," + JSON.stringify(value) + ")");
  assert.equal(await ack({...first, id:0}), false);
  assert.equal(await ack(first), true);
  assert.equal(await ack(first), false);
  ms = 520;
  h.codex.emit('completed', {status:'completed'});
  const last = h.run('pendingPaint()');
  ms = 579;
  assert.equal(await ack(last), true);
  ms = 1234;
  assert.equal(await ack(last), false);
  assert.deepEqual({...h.run('active().messages.at(-1).responseTiming')}, {
    firstMs:180,totalMs:520,firstPaintMs:230,fullPaintMs:579,preparationMs:0,
  });
});

test('latency distributions only use measured, visible answers in the requested sessions', async () => {
  const h = harness();
  h.run(`const record = (n,kind='auto-reply') => ({
    provider:'codex', model:'fixture', role:'assistant',state:'completed',kind,
    responseTiming:{totalMs:1000, speechTotalMs:2300, firstPaintMs:n, fullPaintMs:n + 1000}
  });
  active().messages.push(record(55));
  newSession();
  for (let i=1;i<=20;i++) active().messages.push(record(i*10));
  active().messages.push(record(600,'assist'),{...record(900),state:'failed'},{...record(900),responseTiming:{totalMs:22}})`);
  const result = JSON.parse(JSON.stringify(await h.run("action('response-statistics',[active().id])")));
  assert.equal(result.length, 2);
  assert.equal(result[0].count, 20);
  assert.deepEqual(result[0].first,{median:1405,p95:1490});
  assert.deepEqual(result[0].full,{median:2405,p95:2490});
  assert.deepEqual(result[1].first,{median:600,p95:600});
});

test('outdated speech and failed turns do not contribute speech latency measurements', async () => {
  let ms = 0;
  const h = harness({now:() => ms});
  h.run("active().transcript.push({text:'old',at:10,speechEndedAt:11,source:'Me'})");
  await h.run("action('ask','Question')");
  ms = 240;
  h.codex.emit('message', {text:'Reply'});
  h.codex.emit('completed', {status:'completed'});
  assert.deepEqual({...h.run('active().messages.at(-1).responseTiming')}, {firstMs:240,totalMs:240,preparationMs:0});
  await h.run("action('ask','Second')");
  h.codex.emit('completed', {status:'failed'});
  assert.equal(h.run('active().messages.at(-1).responseTiming'), undefined);
});

test('automatic stages separate transcript, pause, preparation, provider and display', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let ms = 0;
  const h = harness({ now: () => ms, preserveTimers: true });
  h.run("Date.now=()=>101200; listening=true; sessionRunning=true; preferences.autoReply=true; preferences.questionFilter='all'");
  h.audio.emit('speech', true, 'Computer');
  h.audio.emit('speech', false, 'Computer');
  h.audio.emit('transcript', {sessionId:h.run('active().id'), at:97, source:'Computer', text:'How soon?', speechEndedAt:100, duration:3.9});
  h.run('Date.now=()=>102000');
  ms = 1100;
  t.mock.timers.tick(1100);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.calls.length, 1);
  ms += 350;
  h.codex.emit('delta', 'First');
  const paint = h.run('pendingPaint()');
  ms += 40;
  await h.run("action('answer-painted'," + JSON.stringify(paint) + ")");
  ms += 610;
  h.codex.emit('completed', {status:'completed'});
  const full = h.run('pendingPaint()');
  ms += 55;
  await h.run("action('answer-painted'," + JSON.stringify(full) + ")");
  const expected = { transcript:1200, pause:800, preparation:0, provider:350, firstDisplay:40, streaming:650, finalDisplay:55 };
  assert.deepEqual(h.snapshot().session.messages.at(-1).responseStages, expected);
  const [row] = await h.run("action('response-statistics',[active().id])");
  for (const [key, duration] of Object.entries(expected)) {
    assert.deepEqual({ ...row.stages[key] }, { count:1, median:duration, p95:duration });
  }
});

test('Codex reports selection, instructions, start and first words relative to provider dispatch', async () => {
  const { responseStages } = require('../src/conversation/response-statistics.cjs');
  let ms = 0;
  const h = harness({ now: () => ms });
  h.codex.ask = async (request, { mark }) => {
    assert.equal(request.mark, undefined);
    for (const [key, time] of Object.entries({ resumed:20, instructions:35, dispatched:37, accepted:44 })) {
      ms = time;
      mark(key);
    }
    ms = 60;
    mark('accepted');
  };
  await h.run("action('ask','Question')");
  ms = 190;
  h.codex.emit('delta', 'First line');
  ms = 250;
  h.codex.emit('completed', { status:'completed' });
  const timing = h.run('active().messages.at(-1).responseTiming');
  assert.deepEqual({ ...timing.codex }, { resumed:20, instructions:35, dispatched:37, accepted:44 });
  assert.deepEqual(responseStages(timing), {
    preparation:0, provider:190, resumed:20, instructions:15, accepted:7, generation:146, streaming:60,
  });
  assert.deepEqual(responseStages({ preparationMs:10, firstMs:200, codex:{ reused:0, dispatched:1 } }),
    { preparation:10, provider:190, reused:0 });
});

test('Codex statistics keep mode, input size, model, effort and thread phase separate', () => {
  const { responseStatistics } = require('../src/conversation/response-statistics.cjs');
  const row = (mode = 'general', inputTokens = 3999, phase = 'opened', model = 'primary', effort = 'low') => ({
    role: 'assistant', kind: 'assist', state:'completed', provider:'codex', model, usage:{inputTokens},
    responseTiming: { firstPaintMs:110, fullPaintMs:550, firstMs:100, totalMs:500, preparationMs:2,
      profile: { mode, inputTokens:99999, effort }, codex:{ [phase]:2, dispatched:3, accepted:15 },
      voice:{ queued:160, started:220 }, wait:{waitAudio:30, waitIntent:17, waitAnswer:45} },
  });
  const result = responseStatistics([{ messages:[row(), row(), row('interview'), row('general',4000),
    row('general',16000), row('general',3999,'reused'), row('general',3999,'opened','mini'),
    row('general',3999,'opened','primary','high')] }]);
  assert.equal(result.length, 7);
  assert.equal(result[0].count, 2);
  assert.equal(new Set(result.map(item => item.profile.range)).size, 3);
  assert.equal(result[0].stages.voiceSentence.median, 60);
  assert.equal(result[0].stages.voiceStart.median, 60);
  assert.equal(result[0].stages.waitAudio.p95, 30);
  assert.equal(result[0].stages.waitIntent.median, 17);
  assert.equal(result[0].stages.waitAnswer.median, 45);
  const old = row();
  delete old.responseTiming.profile;
  delete old.responseTiming.codex;
  const [legacy] = responseStatistics([{ messages:[{role:'user', context:{mode:'Team'}}, old] }]);
  assert.equal(legacy.profile.name, 'Team');
  assert.equal(legacy.profile.range, 0);
  assert.equal(legacy.profile.phase, undefined);
});

test('automatic preparation is local, rechecks instructions and keeps the full pause for voice', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  require('../src/conversation/context-budget.cjs').estimateTokens('warm');
  const { prompt } = require('../src/prompts/registry.cjs');
  for (const change of [false, true]) {
    let ms = 0, onStarted;
    const h = harness({ now: () => ms, preserveTimers: true });
    const calls = [];
    h.codex.ask = async (request, {mark}) => {
      mark('opened');
      mark('dispatched');
      calls.push(request);
    };
    h.audio.enqueueVoice = (text, device, language, started) => { onStarted = started; };
    h.run("listening=sessionRunning=preferences.autoReply=preferences.speakAnswers=true;preferences.replyPace='auto'");
    h.audio.emit('speech', true, 'Computer');
    t.mock.timers.tick(1300);
    assert.equal(calls.length, 0);
    if (change) h.run("preferences.baseInstructions='New role for today'");
    h.audio.emit('speech', false, 'Computer');
    h.audio.emit('transcript', {sessionId:h.run('active().id'), at:10, source:'Computer', text:'Что такое Redis?', duration:3.4});
    t.mock.timers.tick(1099);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 0);
    t.mock.timers.tick(1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 1);
    assert.ok(calls[0].instructions.includes(prompt('system/spoken-opening')));
    if (change) assert.match(calls[0].instructions, /New role for today/);
    ms = 200;
    h.codex.emit('delta', 'Данные хранятся в памяти!');
    assert.equal(typeof onStarted, 'function');
    ms = 250;
    h.codex.emit('completed', { status:'completed' });
    ms = 300;
    onStarted();
    const timing = h.run('active().messages.at(-1).responseTiming');
    assert.equal(timing.profile.warmed, !change);
    assert.deepEqual({ ...timing.voice }, {queued:200, started:300});
  }
});

test('automatic wait measurements begin after silence and reset on resumed speech', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let ms = 0;
  const h = harness({ now: () => ms, preserveTimers: true });
  h.run("listening=sessionRunning=preferences.autoReply=true; preferences.questionFilter='all'");
  const speech = speaking => h.audio.emit('speech', speaking, 'Computer');
  speech(true);
  speech(false);
  t.mock.timers.tick(1200);
  ms = 60;
  speech(true);
  h.audio.emit('transcript', {sessionId:h.run('active().id'), at:10, source:'Computer', text:'Что такое Redis?', duration:3.4});
  t.mock.timers.tick(2000);
  assert.equal(h.calls.length, 0);
  h.audio.pendingTranscripts = 1;
  h.application.answers.state.busy = true;
  speech(false);
  ms = 2000;
  t.mock.timers.tick(1801);
  ms = 2034;
  h.audio.pendingTranscripts = 0;
  h.application.answers.sendAutomaticReply();
  assert.equal(h.calls.length, 0);
  ms = 2090;
  h.application.answers.state.busy = false;
  h.application.answers.sendAutomaticReply();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.calls.length, 1);
  h.codex.emit('completed', {status:'completed'});
  assert.deepEqual({...h.run('active().messages.at(-1).responseTiming.wait')}, {waitAudio:34, waitAnswer:90});
});

test('late transcript and intent timeout are measured independently without sending early', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  let ms = 0;
  const h = harness({ now: () => ms, preserveTimers: true });
  h.run("listening=sessionRunning=preferences.autoReply=true; preferences.questionFilter='questions'");
  h.run("semanticIndex={status:'ready',worker:true,embed:()=>new Promise(()=>{})}");
  h.audio.emit('speech', true, 'Computer');
  h.audio.emit('speech', false, 'Computer');
  t.mock.timers.tick(1100);
  ms = 74;
  h.audio.emit('transcript', {sessionId:h.run('active().id'), at:10, source:'Computer',
    text:'How do you speed up queries?', duration:3.4});
  t.mock.timers.tick(179);
  assert.equal(h.calls.length, 0);
  ms += 180;
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.calls.length, 1);
  h.codex.emit('completed', {status:'completed'});
  assert.deepEqual({...h.run('active().messages.at(-1).responseTiming.wait')}, {waitAudio:74, waitIntent:180});
});
