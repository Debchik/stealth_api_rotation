const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: tick } = require('node:timers/promises');
const harness = require('./helpers/workflow-harness.cjs');
const { ScreenBuffer } = require('../src/main/screen-buffer.cjs');
const { compareFrames, highlightedLine, selectMoment } = require('../src/main/screen-analysis.cjs');
const { createScreenContext } = require('../src/main/screen-context.cjs');
const { screenReference, questionReference } = require('../src/conversation/screen-reference.cjs');
const { encodeClaudeMessage } = require('../src/providers/claude/print-request.cjs');
const { CodexClient } = require('../src/providers/codex/client.cjs');

const bytes = name => Buffer.concat([Buffer.from([255,216]), Buffer.from(name)]);
function picture(name, background = 20) {
  const width = 300, height = 180, pixels = Buffer.alloc(width*height*4, background);
  return {
    width, height, pixels,
    getSize: () => ({width,height}), isEmpty: () => false,
    resize() { return this; }, crop() { return this; },
    toBitmap: () => pixels, toJPEG: () => bytes(name),
    box(x,y,w,h,color) {
      for (let i = y; i < y+h; i++) pixels.fill(Buffer.from(color), (i*width+x)*4, (i*width+x+w)*4);
      return this;
    },
  };
}

test('speech time uses diarized word offsets or interpolates within voiced speech', () => {
  const text = 'А почему вот здесь мы получим такую ошибку?';
  const line = { id:'a', text, at:100, duration:5, speechEndedAt:104, source:'Computer' };
  const hint = screenReference(line, { offset:2, words:[{text:'здесь',start:1}, {text:'Здесь,',start:3.2}] });
  assert.equal(hint.at,101.2);
  assert.equal(hint.estimated,false);
  assert.equal(screenReference(line).at,101.75);
  assert.equal(screenReference(line).estimated,true);
  assert.equal(screenReference({...line, text:'Вот это слева'}).side, 'left');
  assert.equal(screenReference({...line, text:'Покажи предыдущий вариант'}).previous,true);
  assert.equal(screenReference({...line, text:'Тамара работает'}),undefined);
  const input = {session:{transcript:[line,{...line,id:'b',text:'Почему упало?',at:112,speechEndedAt:115}]},request:{}};
  assert.equal(questionReference(input,new Map()).at,113.5);
  assert.equal(questionReference({...input,autoReplyEnd:'a'},new Map([[line,hint]])).at,101.2);
  assert.equal(questionReference({...input,submittedAt:119,kind:'assist',request:{text:'Почему упало?'}},new Map()).at,119);
});

test('motion distinguishes an arriving visible pointer, a line selection and a scene change', () => {
  const first = picture('code').box(42,40,5,8,[240,240,240,255]);
  const next = picture('selection').box(220,66,5,8,[240,240,240,255]).box(140,90,120,7,[160,90,20,255]);
  const motion = compareFrames(first,next);
  assert.ok(motion.pointer.x > 0.7 && motion.pointer.y < 0.41);
  assert.ok(motion.selection.y > 0.49 && motion.selection.y < 0.55);
  assert.ok(highlightedLine(next).w > 0.35);
  assert.equal(compareFrames(next,picture('window',180)).scene,true);
  const size = {width:1600,height:900};
  const frames = [{at:5,...size},{at:5.25,...size,...motion},{at:5.5,...size,scene:true}];
  const match = selectMoment(frames,{at:5.48});
  assert.equal(match.frame,frames[1]);
  assert.equal(match.before,frames[0]);
  assert.ok(match.rect.x > 0 && match.rect.height < size.height);
  assert.equal(selectMoment(frames,{at:5.48,side:'left'}).rect.x,0);
  assert.equal(selectMoment(frames,{at:5.6,previous:true}).frame,frames[1]);
  assert.equal(selectMoment(frames,{at:5.6}).pointer,undefined);
  assert.equal(selectMoment(frames,{at:4.99}),undefined);
  assert.equal(selectMoment(frames,{at:7}),undefined);
});

test('the ring evicts by time and bytes and counts a repeated static JPEG only once', () => {
  const ring = new ScreenBuffer(1,2);
  const frame = picture('A');
  ring.append(1,frame);
  for (let i=1;i<=180;i++) ring.append(1+i/4);
  assert.equal(ring.frames.length,121);
  assert.equal(ring.bytes,3);
  assert.equal(ring.match({at:10},46),undefined);
  ring.limit = 4;
  ring.append(47,picture('B'));
  assert.equal(ring.frames.length,1);
  assert.equal(ring.bytes,3);
  ring.trim(78);
  assert.equal(ring.bytes,0);
  assert.equal(ring.bitmap,undefined);
});

test('two selected screens remain distinct across an ASR delay, lock, hotplug and stop', async t => {
  let at = 100, receive, starts = 0, permission = 'granted';
  const session = {transcript:[],messages:[]};
  const preferences = {contextDisplays:['11','33']};
  const parts = {
    settings:{state:{preferences}}, windows:{state:{}}, sessions:{active:()=>session},
    recording:{capturePermissions:{screenStatus:()=>permission}},
    presentation:{update(){},ui:(key,{index})=>key.replace('{index}',index)},
    lifecycle:{state:{}}, attachments:{displayKey:d=>String(d.id)},
  };
  const screens = [{id:11},{id:22},{id:33}];
  const electron = {screen:{getAllDisplays:()=>screens}, powerMonitor:new EventEmitter(),
    nativeImage:{createFromBuffer:buf=>picture(buf.subarray(2).toString())}};
  const feed = (_env,_electron,selected,_windows,send) => {
    starts++;
    receive = send;
    assert.deepEqual(selected.map(d=>d.id),screens.filter(d=>d.id!==22).map(d=>d.id));
    return () => {};
  };
  const context = createScreenContext({macOS:true}, parts, electron, feed, ()=>at);
  t.after(context.reset);
  context.initialize();
  for (const display of [11,22,33]) receive({display,at,image:picture('initial'+display)});
  at=100.25;
  receive({display:33,at,image:picture('code').box(100,50,100,6,[200,110,30,255])});
  at=100.5;
  receive({display:33,at,image:picture('other window',196)});
  at=105;
  const line = {id:'a',source:'Computer',at:100,text:'Почему здесь ошибка?',duration:1.9};
  session.transcript.push(line);
  context.record(session,line,{words:[{text:'здесь',start:0.48}]});
  const input = {session,kind:'auto-reply',request:{},autoReplyEnd:'a'};
  const moment = await context.choose(input);
  const routed = {images:[],text:'Question'};
  context.attach(moment,routed);
  assert.deepEqual(routed.images.map(buf=>buf.subarray(2).toString()),['initial33','code','initial11']);
  assert.match(routed.text,/"monitor":3/);
  assert.match(routed.text,/selectionCandidate/);
  assert.equal(context.screenSnapshot(session).spoken.images[1].at,100.25);
  assert.equal(await context.choose({...input,kind:'notes'}),undefined);
  electron.powerMonitor.emit('lock-screen');
  receive({display:11,at,image:picture('late')});
  assert.equal(context.current(moment),false);
  assert.equal(await context.choose(input),undefined);
  assert.equal(context.preview(moment.items[1].id),undefined);
  screens.pop();
  electron.powerMonitor.emit('unlock-screen');
  assert.equal(starts,2);
  permission='denied';
  context.refresh();
  assert.equal(starts,2);
  assert.equal(context.screenSnapshot(session).active,0);
});

test('a silent sampling gap invalidates the spoken screenshot even without a disconnect event', async t => {
  let at = 100, receive;
  const line = { id: 'a', source: 'Computer', at, text: 'What is here?' };
  const session = { transcript: [line], messages: [] };
  const parts = {
    settings: { state: { preferences: { contextDisplays: ['1'] } } },
    windows: { state: {} }, lifecycle: { state: {} }, sessions: { active: () => session },
    presentation: { update() {}, ui: key => key }, attachments: { displayKey: d => String(d.id) },
  };
  const electron = {
    screen: { getAllDisplays: () => [{ id: 1 }] }, powerMonitor: new EventEmitter(),
    nativeImage: { createFromBuffer: buf => picture(buf.subarray(2).toString()) },
  };
  const feed = (_env, _electron, _selected, _windows, send) => { receive = send; return () => {}; };
  const reader = () => ({ close() {}, read: async () => '' });
  const context = createScreenContext({}, parts, electron, feed, () => at, reader);
  t.after(context.reset);
  context.initialize();
  receive({ display: 1, at, image: picture('before') });
  context.record(session, line);
  const input = { session, kind: 'latest', request: {}, transcriptEntry: line.id };
  const original = await context.choose(input);
  assert.ok(context.current(original));

  // No unavailable event. The sampler resumes before the two-second watchdog timeout.
  at += 1.5;
  receive({ display: 1, at, image: picture('after') });
  assert.equal(context.current(original), false);
  assert.equal(await context.choose(input), undefined);
  assert.equal(context.preview(original.items[0].id), undefined);
  const fresh = await context.choose({ session, kind: 'assist', request: { text: 'Now?' }, submittedAt: at });
  assert.deepEqual(fresh.items[0].bytes, bytes('after'));
});

test('a resumed monitor cannot revive a previous capture or its previews', async t => {
  let at = 100, receive;
  const line = {id:'a',at,source:'Computer',text:'Question?'};
  const session = {transcript:[line],messages:[]};
  const parts = {
    settings:{state:{preferences:{contextDisplays:['1','2'],screenHistorySeconds:5}}},
    sessions:{active:()=>session}, windows:{state:{}}, lifecycle:{state:{}},
    presentation:{update(){},ui:key=>key}, attachments:{displayKey:d=>String(d.id)},
  };
  const electron = {screen:{getAllDisplays:()=>[{id:1},{id:2}]}, powerMonitor:new EventEmitter(),
    nativeImage:{createFromBuffer:buf=>picture(buf.subarray(2).toString())}};
  const feed = (_env,_electron,_selected,_windows,send) => { receive=send; return () => {}; };
  const reader = () => ({read:async()=>'',close(){}});
  const context = createScreenContext({}, parts, electron, feed, ()=>at, reader);
  t.after(context.reset);
  context.initialize();
  receive({display:1,at,image:picture('first')});
  receive({display:2,at,image:picture('second')});
  context.record(session,line,{});
  const ask = () => context.choose({session,kind:'latest',request:{}});
  const original = await ask();
  context.show(original,{});
  const id = original.items[0].id;
  assert.ok(context.preview(id));
  receive({display:1,unavailable:true});
  assert.equal(context.current(original),false);
  receive({display:1,at:++at,image:picture('new')});
  assert.equal(context.current(original),false);
  assert.equal(context.current(original,{reviewed:true}),false);
  assert.equal(context.preview(id),undefined);
  assert.equal(context.screenSnapshot(session).spoken,undefined);
  assert.deepEqual((await ask()).items.map(item=>item.bytes),[bytes('second')]);

  const fresh = await context.choose({session,kind:'assist',request:{text:'Now?'},submittedAt:at});
  assert.deepEqual(fresh.items.map(item=>item.bytes),[bytes('new'),bytes('second')]);
  context.show(fresh,{});
  receive({display:2,at,unchanged:true});
  for (let i=0;i<5;i++) {
    assert.ok(context.current(fresh));
    at++;
    for (const display of [1,2]) receive({display,at,unchanged:true});
  }
  // The frame from display 2 is older than the question itself.
  assert.equal(context.screenSnapshot(session).active,2);
  assert.equal(context.current(fresh),false);
  assert.equal(context.current(fresh,{reviewed:true}),true);
  assert.equal(context.preview(fresh.items[1].id),undefined);
  assert.equal(context.screenSnapshot(session).answer,undefined);
});

function scopedDesktop(t, contextTarget) {
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'], now:100000});
  // Even a stale monitor preference must not widen a scoped capture.
  const preferences = {contextTarget, contextDisplays:['mac:42']};
  const parts = {
    settings:{state:{preferences}}, windows:{state:{}}, lifecycle:{state:{}},
    presentation:{update(){},ui:key=>key}, attachments:{displayKey:d=>'mac:'+d.id},
  };
  const display = {id:42, size:{width:1200,height:720}, bounds:{x:-1200,y:20,width:1200,height:720}};
  const capture = {sources:[], types:[], reads:[], display, preferences};
  const electron = {
    screen:{getAllDisplays:()=>[display]}, powerMonitor:new EventEmitter(),
    nativeImage:{createFromBuffer:buf=>picture(buf.subarray(2).toString())},
    desktopCapturer:{async getSources({types}) { capture.types.push(types); return capture.sources; }},
  };
  const reader = () => ({close(){},async read(jpeg){ capture.reads.push(jpeg); return ''; }});
  const context = createScreenContext({}, parts, electron, undefined, undefined, reader);
  t.after(context.reset);
  capture.context = context;
  capture.ask = () => context.choose({session:{},kind:'assist',request:{text:'What is visible?'},submittedAt:Date.now()/1000});
  return capture;
}

test('only the selected region reaches screen history and OCR, geometry changes invalidate it', async t => {
  const region = {kind:'region',displayId:'mac:42',rotation:0,size:{width:1200,height:720},
    rect:{x:40,y:20,width:600,height:400}};
  const capture = scopedDesktop(t,region);
  const {context, display} = capture;
  let cropped;
  const whole = picture('whole');
  whole.crop = rect => { cropped = rect; return picture('inside'); };
  capture.sources = [{display_id:'42',thumbnail:whole}];
  context.initialize();
  await tick();
  assert.deepEqual(capture.types,[['screen']]);
  assert.deepEqual(cropped,{x:10,y:5,width:150,height:100});
  assert.deepEqual(capture.reads,[bytes('inside')]);
  const moment = await capture.ask();
  assert.deepEqual(moment.items.map(item => item.bytes),[bytes('inside')]);
  assert.equal(moment.items[0].name,'Screen region');
  assert.deepEqual(moment.items[0].details.region,region.rect);
  assert.deepEqual(moment.items[0].details.monitorBounds,display.bounds);
  display.rotation = 180;
  context.refresh();
  await tick();
  assert.equal(context.current(moment,{reviewed:true}),false);
  assert.equal(await capture.ask(),undefined);
  assert.equal(capture.types.length,1);
});

test('context follows the selected window only and forgets its ID after closure', async t => {
  const target = {kind:'window',id:'window:45:0',name:'Private title'};
  const capture = scopedDesktop(t,target);
  const {context} = capture;
  const selected = {id:target.id,name:'Updated title',thumbnail:picture('chosen')};
  capture.sources = [{id:'window:44:0',name:target.name,thumbnail:picture('other')}, selected];
  context.initialize();
  await tick();
  const moment = await capture.ask();
  assert.deepEqual(capture.types,[['window']]);
  assert.deepEqual(capture.reads,[bytes('chosen')]);
  assert.deepEqual(moment.items.map(item => item.bytes),[bytes('chosen')]);
  assert.equal(moment.items[0].name,'Window');
  const routed = {images:[],text:''};
  context.attach(moment,routed);
  assert.doesNotMatch(routed.text,/Private title|Updated title|window:45|"monitor":/);
  selected.thumbnail = {isEmpty:()=>true};
  t.mock.timers.tick(340);
  await tick();
  assert.equal(context.current(moment,{reviewed:true}),false);
  assert.equal(await capture.ask(),undefined);
  selected.thumbnail = picture('restored');
  t.mock.timers.tick(340);
  await tick();
  assert.deepEqual((await capture.ask()).items[0].bytes,bytes('restored'));
  capture.sources.pop();
  t.mock.timers.tick(340);
  await tick();
  assert.equal(capture.preferences.contextTarget.id,'');
  assert.equal(await capture.ask(),undefined);
  capture.sources.push(selected);
  context.refresh();
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(capture.types.length,4);
  assert.equal(await capture.ask(),undefined);
});

async function desktop(t, options) {
  const h = harness({platform:'win32', ...options});
  const displays = [41,42,43].map(id=>({id,bounds:{x:2400,y:0,width:1920,height:1080}}));
  h.electron.screen.getAllDisplays = () => displays;
  h.electron.desktopCapturer.getSources = async () => displays.map(({id})=>({display_id:String(id),thumbnail:picture('test'+id)}));
  h.electron.nativeImage.createFromBuffer = buf=>picture(buf.subarray(2).toString());
  t.after(() => h.run("action('widget-preferences',{contextDisplays:[]})"));
  assert.equal(h.snapshot().screenContext,undefined);
  await h.run("action('widget-preferences',{contextDisplays:['41','43','43','999']})");
  await tick();
  assert.equal(h.snapshot().screenContext.active,2);
  assert.equal(h.snapshot().listening,false);
  return h;
}

test('typed questions need neither microphone nor cues, preview agrees and history contains no frame', async t => {
  // Hold the capture clock steady while the tokenizer initializes. A real
  // sampling gap intentionally invalidates the frame in the next tests.
  const now = Date.now();
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'], now});
  const h = await desktop(t, {preserveTimers:true});
  h.run(`Date.now=()=>${now}; preferences.previewRequests=true; preferences.screenUse=true`);
  const pending = h.run("action('ask',{text:'Explain the bug'})");
  await tick();
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(requestPreview.images.map(i=>i.name))')),['Monitor 1','Monitor 3']);
  await h.run("action('resolve-request-preview',{id:requestPreview.id,send:true})");
  await pending;
  assert.equal(h.calls[0].images.length,2);
  assert.ok(h.calls[0].images.every(Buffer.isBuffer));
  assert.equal(h.snapshot().screenContext.answerIndex,1);
  assert.doesNotMatch(h.run('JSON.stringify(active())'), /data:image|temporary views|test41|test43|"type":"Buffer"/);
  h.codex.emit('completed',{status:'completed'});
  h.run('preferences.previewRequests=false');
  await h.run("action('ask',{retry:true})");
  assert.equal(h.calls[1].images.length,0);
});

for (const interrupted of [false, true]) {
  test(interrupted ? 'a capture interruption invalidates a pending approval even after reconnection'
    : 'a long review sends exactly the displayed images after normal eviction', async t => {
    const now = Date.now();
    t.mock.timers.enable({apis:['Date','setTimeout','setInterval'], now});
    const h = await desktop(t, {preserveTimers:true});
    h.run(`Date.now=()=>${now}; preferences.previewRequests=true`);
    await h.run("action('widget-preferences',{screenHistorySeconds:5})");
    const pending = h.run("action('ask',{text:'Explain the bug'})");
    await tick();
    const {id, images} = h.run('requestPreview');
    assert.equal(images.length,2);
    let sample = 0;
    h.electron.desktopCapturer.getSources = async () => interrupted && ++sample === 2 ? [] :
      [41,43].map(display => ({display_id:String(display),thumbnail:picture('changed')}));
    for (let i=0;i<18;i++) {
      t.mock.timers.tick(340);
      await tick();
    }
    assert.equal(h.snapshot().screenContext.active,2);
    await h.run(`action('resolve-request-preview',{id:'${id}',send:true})`);
    await pending;
    if (interrupted) assert.equal(h.calls.length,0);
    else assert.deepEqual(h.calls[0].images,images.map(image=>Buffer.from(image.preview.split(',')[1],'base64')));
    assert.equal(h.snapshot().screenContext.answer,undefined);
  });
}

test('deleting the active chat clears its screen previews before opening a new chat', async t => {
  const h = await desktop(t);
  await h.run("action('ask',{text:'What is visible?'})");
  h.codex.emit('completed',{status:'completed'});
  const { session, screenContext } = h.snapshot();
  const id = screenContext.answer.images[0].id;
  const preview = () => h.run(`action('image-preview', ${JSON.stringify(id)})`);
  assert.ok(await preview());
  h.electron.dialog.showMessageBox = async () => ({response:1});
  await h.run("action('delete-history', [activeId])");
  assert.notEqual(h.snapshot().session.id, session.id);
  assert.equal(await preview(), null);
  assert.equal(h.snapshot().screenContext.answer, undefined);
});

test('a question in a replacement chat cannot send screen frames recorded before deletion', async t => {
  const h = await desktop(t);
  h.run("active().title='Old chat'");
  h.electron.dialog.showMessageBox = async () => ({response:1});
  // Hold back the next sample so no new frames can mask a stale buffer.
  const sample = Promise.withResolvers();
  h.electron.desktopCapturer.getSources = () => sample.promise;
  t.after(() => sample.resolve([]));
  await h.run("action('delete-history', [activeId])");
  await h.run("action('ask', {text:'Question in a new chat'})");
  assert.equal(h.calls[0].images.length, 0);
});

test('rolling back a failed deletion discards frames captured in the temporary chat', async t => {
  const h = await desktop(t);
  const original = h.run("active().title='Saved chat'; activeId");
  await h.run('flush()');
  h.electron.dialog.showMessageBox = async () => ({response:1});
  const sample = Promise.withResolvers();
  t.after(() => sample.resolve([]));
  h.electron.desktopCapturer.getSources = async () => {
    if (h.run('activeId') === original) return sample.promise;
    return [{display_id:'41', thumbnail:picture('temporary')}];
  };
  t.mock.method(h.historyStore, 'write', async () => { throw new Error('disk full'); });
  await assert.rejects(h.run("action('delete-history', [activeId])"), /Could not delete chats/);
  assert.equal(h.run('activeId'), original);
  await h.run("action('ask', {text:'Question after rollback'})");
  assert.equal(h.calls[0].images.length, 0);
});

test('removing a monitor during review invalidates the outgoing context, text-only answers still work', async t => {
  const h = await desktop(t);
  h.run('preferences.previewRequests=true');
  const pending = h.run("action('ask',{text:'Explain the bug'})");
  await tick();
  const id = h.run('requestPreview.id');
  await h.run("action('widget-preferences',{contextDisplays:['43']})");
  await h.run("action('resolve-request-preview',{id:'"+id+"',send:true})");
  await pending;
  assert.equal(h.calls.length,0);
  h.run("preferences.previewRequests=false; models[0].inputModalities=['text']");
  await h.run("action('ask',{text:'Another question'})");
  assert.equal(h.calls[0].images.length,0);
});

test('in-memory frames are encoded inline for Codex and Claude, alongside regular paths', async () => {
  const image = bytes('frame');
  const client = new CodexClient('/tmp');
  client.rpc = new EventEmitter();
  let turn;
  client.rpc.request = async (method,params) => {
    if (method === 'thread/start') return { thread:{id:'test'} };
    turn = params;
    return {turn:{id:'turn'}};
  };
  await client.ask({text:'question',images:['manual.png',image]});
  assert.deepEqual(turn.input.slice(1),[
    {type:'localImage',path:'manual.png'},{type:'image',url:'data:image/jpeg;base64,'+image.toString('base64')},
  ]);
  const claude = JSON.parse(await encodeClaudeMessage({text:'question',images:[image],sessionId:'test'}));
  assert.equal(claude.message.content[1].source.data,image.toString('base64'));
});

test('history duration survives restore, clamps invalid settings and retains static frames beyond 30 seconds', async t => {
  const { restorePreferences } = require('../src/main/preferences.cjs');
  assert.equal(restorePreferences().screenHistorySeconds, 30);
  assert.equal(restorePreferences({screenHistorySeconds:120}).screenHistorySeconds, 120);
  assert.equal(restorePreferences({screenHistorySeconds:999}).screenHistorySeconds, 180);
  assert.equal(restorePreferences({screenHistorySeconds:NaN}).screenHistorySeconds, 30);
  const buffer = new ScreenBuffer(1,1,120);
  buffer.append(10, picture('static'));
  for (let i=1;i<=480;i++) buffer.append(10+i/4);
  assert.equal(buffer.match({at:10},130).frame.at, 10);
  assert.equal(buffer.match({at:10},131), undefined);
  const h = await desktop(t);
  await h.run("action('widget-preferences',{screenHistorySeconds:105})");
  assert.equal(h.snapshot().preferences.screenHistorySeconds,105);
  await h.run("action('widget-preferences',{screenHistorySeconds:0})");
  assert.equal(h.snapshot().preferences.screenHistorySeconds,5);
  assert.equal(h.snapshot().screenContext.active,2);
});

test('semantic ranking finds paraphrases, ignores uncertain and future matches and recognizes diagnostic text offline', () => {
  const { bestFrame, documentFor } = require('../src/main/screen-search.cjs');
  const frame = (at, text, similarity) => ({at, search:{doc:{...documentFor(text), vector:[similarity]}}});
  const old = frame(3, 'Доставка заказа запланирована на 25 мая', 0.852);
  const repeated = {...old, at:5};
  const failure = frame(6, 'Uncaught TypeError: Cannot read properties of undefined', 0.752);
  const future = frame(23, 'посылку привезут', 0.96);
  const buffers = [{frames:[old,repeated,failure,frame(19,'January calendar',0.71),future]},
    {frames:[frame(20,'Meeting notes',0.78)]}];
  const query = 'Когда привезут посылку?';
  assert.equal(bestFrame(buffers,20,query,[1]).frame,repeated);
  assert.equal(bestFrame(buffers,20,query,[0.95]),undefined);
  assert.equal(bestFrame(buffers,20,query),undefined);
  assert.equal(bestFrame(buffers,20,'Почему упало?').frame,failure);
  assert.equal(bestFrame(buffers,20,'Что за TypeError?').frame,failure);
  assert.equal(bestFrame(buffers,20,'Как дела?'),undefined);
  assert.equal(bestFrame(buffers,20,'Почему?',[1]),undefined);
});

test('a late typed or spoken question retrieves a past monitor after a switch, with no OCR in outgoing text', async t => {
  const { setTimeout: wait } = require('node:timers/promises');
  let at = 100, receive, closed = false, calls = 0;
  const session = {transcript:[],messages:[]};
  const preferences = {contextDisplays:['1','2'],screenHistorySeconds:60};
  const parts = {
    settings:{state:{preferences}}, windows:{state:{}}, sessions:{active:()=>session},
    presentation:{update(){},ui:(key,{index,seconds})=>key.replace('{index}',index).replace('{seconds}',seconds)},
    lifecycle:{state:{}}, attachments:{displayKey:d=>String(d.id)},
    materials:{state:{semanticIndex:{embed:async ([text],query) => {
      if (query) return [1];
      return [text.includes('доставка') ? 0.89 : 0.73];
    }}}},
  };
  const electron = {screen:{getAllDisplays:()=>[{id:1},{id:2}]}, powerMonitor:new EventEmitter(),
    nativeImage:{createFromBuffer:buf=>picture(buf.subarray(2).toString())}};
  const feed = (_env,_electron,_selected,_windows,send) => { receive=send; return () => {}; };
  const reader = () => ({close(){closed=true;},async read(jpeg){
    calls++;
    return jpeg.equals(bytes('past')) ? 'доставка заказа запланирована на 25 мая. PRIVATE_OCR' : 'Today calendar';
  }});
  const context = createScreenContext({}, parts, electron, feed, ()=>at, reader);
  t.after(context.reset);
  context.initialize();
  receive({display:2,at,image:picture('past')});
  receive({display:1,at,image:picture('other')});
  for (at=101;at<=115;at++) {
    if (at===101) receive({display:2,at,image:picture('new',200)});
    else receive({display:2,at,unchanged:true});
    receive({display:1,at,unchanged:true});
  }
  at=115;
  for (let i=0;i<100;i++) {
    if (calls>=3) break;
    await wait(20);
  }
  assert.equal(calls,3);
  const text = 'Когда привезут посылку?';
  const ask = () => context.choose({session,kind:'assist',request:{text},submittedAt:at});
  const moment = await ask();
  const routed = {images:[],text};
  context.attach(moment,routed);
  assert.deepEqual(routed.images.map(buf=>buf.subarray(2).toString()),['past','new','other']);
  assert.match(routed.text,/possible match from screen history/);
  assert.match(routed.text,/"secondsBeforeReference":15/);
  assert.doesNotMatch(routed.text,/PRIVATE_OCR|запланирована/);
  assert.equal(moment.items[0].name,'Monitor 2 · 15 s earlier');
  session.transcript.push({source:'Computer',id:'line',at:113,duration:2,text});
  const spoken = await context.choose({session,kind:'latest',request:{}});
  assert.equal(spoken.items[0].at,100);
  context.show(moment,{});
  assert.ok(context.preview(moment.items[0].id));
  preferences.screenHistorySeconds = 10;
  context.resize(10);
  assert.equal(context.preview(moment.items[0].id),undefined);
  assert.equal(context.current(moment),false);
  assert.equal((await ask()).history,false);
  preferences.screenHistorySeconds = 100;
  context.resize(100);
  at=116;
  receive({display:2,at,image:picture('latest',90)});
  assert.equal((await ask()).items.find(i=>i.details.monitor===2).at,116);
  assert.equal((await ask()).history,false);
  electron.powerMonitor.emit('suspend');
  assert.ok(closed);
  assert.equal(await ask(),undefined);
});

test('byte pressure thins older samples, keeps a recognized error and respects the time limit', () => {
  const ring = new ScreenBuffer(1,1,60);
  ring.limit = 12 * 8;
  const image = picture('frame');
  for (let second=0;second<=60;second++) {
    ring.append(second,image,Buffer.alloc(8,second));
    if (second===20) ring.frames.at(-1).search.doc={diagnostic:true};
    assert.ok(ring.bytes<=ring.limit);
    assert.equal(ring.bytes,ring.frames.length*8);
  }
  assert.equal(ring.match({at:20},60)?.frame.at,20);
  assert.deepEqual(ring.frames.slice(-3).map(f=>f.at),[58,59,60]);
  ring.trim(81);
  assert.equal(ring.match({at:20},81),undefined);
});

test('an OCR result that arrives after eviction or shutdown cannot be searched', async () => {
  const {createScreenSearch} = require('../src/main/screen-search.cjs');
  const ring = new ScreenBuffer(1,1,5);
  ring.append(1,picture('error'));
  let resolve;
  const reader = { read:()=>new Promise(done=>{resolve=done;}), close(){} };
  const search = createScreenSearch([ring],reader,null,()=>{});
  search.schedule();
  ring.trim(8);
  ring.append(8,picture('new'));
  resolve('Exception: secret error');
  await tick();
  assert.equal(await search.find('Почему упало?',8),undefined);
  search.close();
  assert.equal(await search.find('Exception',8),undefined);
});
