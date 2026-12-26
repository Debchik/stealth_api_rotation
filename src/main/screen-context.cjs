const { randomUUID } = require('node:crypto');
const { questionReference, screenReference } = require('../conversation/screen-reference.cjs');
const { prompt } = require('../prompts/registry.cjs');
const { selectedAnswer } = require('../conversation/answer-versions.cjs');
const { ScreenBuffer, historySeconds } = require('./screen-buffer.cjs');
const { createScreenReader } = require('./screen-reader.cjs');
const { createScreenSearch } = require('./screen-search.cjs');
const { startScreenFeed } = require('./screen-feed.cjs');
const { externalWindow, regionDisplay } = require('./capture-target.cjs');
const { createWindowContext } = require('./window-context.cjs');

const dataURL = bytes => 'data:image/jpeg;base64,' + bytes.toString('base64');
const supported = new Set(['assist', 'latest', 'auto-reply', 'reply', 'quick-reply', 'followup', 'factcheck']);

function selectedSources(displays, { contextTarget: target, contextDisplays }, displayKey) {
  if (!target) return displays.filter(d => contextDisplays.includes(displayKey(d)));
  if (target.kind === 'window') return externalWindow(target) ? [{ id:target.id, target }] : [];
  if (target.kind !== 'region') return [];
  const display = regionDisplay(target, displays, displayKey);
  return display ? [{ id:display.id, bounds:display.bounds, target }] : [];
}

function describe(match, reference, before, rect, target) {
  function coordinates(box) {
    if (!box || before) return;
    const x = (box.x * match.frame.width - rect.x) / rect.width;
    const y = (box.y * match.frame.height - rect.y) / rect.height;
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) return [Math.round(x*100), Math.round(y*100)];
  }
  const frame = before ? match.before : match.frame;
  return {
    source: target?.kind, monitor: match.monitor, monitorBounds: match.bounds, region: target?.rect,
    view: before ? 'earlier' : reference.previous ? 'previous scene' : 'at question',
    secondsBeforeReference: +(reference.at - frame.at).toFixed(2), pointerCandidate: coordinates(match.pointer),
    selectionCandidate: coordinates(match.selection), changedArea: coordinates(match.change),
  };
}

function previewName(ui, target, index, before, seconds) {
  if (!target) return seconds ? ui('Monitor {index} · {seconds} s earlier', {index, seconds})
    : ui(before ? 'Monitor {index} · before' : 'Monitor {index}', {index});
  const source = ui(target.kind === 'window' ? 'Window' : 'Screen region');
  if (seconds) return ui('{source} · {seconds} s earlier', {source, seconds});
  return before ? ui('{source} · before', {source}) : source;
}

function createScreenContext(environment, parts, electron, startFeed = startScreenFeed, now = () => Date.now()/1000, makeReader = createScreenReader) {
  const { screen, nativeImage, powerMonitor } = electron;
  const timings = new WeakMap();
  const buffers = new Map();
  const paused = new Set();
  let stopFeed, watchdog, search, generation = 0, recent, spoken;
  const settings = () => parts.settings.state.preferences;
  const enabled = () => !environment.wayland && (!!settings().contextTarget || settings().contextDisplays.length > 0);
  const active = () => Array.from(buffers.values()).filter(buffer => buffer.frames.length).length;

  function reset() {
    generation++;
    parts.answers?.cancelScreenPreview?.();
    stopFeed?.();
    stopFeed = undefined;
    clearInterval(watchdog);
    search?.close();
    search = undefined;
    for (const buffer of buffers.values()) buffer.clear();
    buffers.clear();
    recent = spoken = undefined;
    parts.presentation.update();
  }

  function refresh() {
    reset();
    if (!enabled() || paused.size || parts.lifecycle.state.quitting || environment.uiFixture) return;
    if (environment.macOS && ['denied','restricted'].includes(parts.recording.capturePermissions.screenStatus())) return;
    const all = screen.getAllDisplays();
    const selected = selectedSources(all, settings(), parts.attachments.displayKey);
    if (!selected.length) return;
    for (const display of selected) {
      const index = all.findIndex(d => d.id === display.id) + 1 || undefined;
      const buffer = new ScreenBuffer(index, selected.length, settings().screenHistorySeconds);
      buffer.bounds = display.bounds;
      buffers.set(String(display.id), buffer);
    }
    const index = parts.materials?.state?.semanticIndex;
    const feedSearch = createScreenSearch(buffers, makeReader(environment), index, () => parts.presentation.update());
    search = feedSearch;
    function receive({ display, unavailable, windowClosed, at, jpeg, image, unchanged }) {
      if (search !== feedSearch) return;
      const buffer = buffers.get(String(display));
      if (!buffer) return;
      // The OS can reuse a closed window's ID. A later refresh must not
      // silently pick up its replacement after a chat switch or unlock.
      const target = settings().contextTarget;
      if (windowClosed && target?.kind === 'window' && target.id === display) {
        target.id = '';
        reset();
        return;
      }
      const previous = active();
      try {
        if (unavailable || !Number.isFinite(at) || Math.abs(now()-at) > 2) buffer.clear();
        else if (unchanged) buffer.append(at);
        else {
          const bytes = jpeg && Buffer.from(jpeg,'base64');
          const picture = image || nativeImage.createFromBuffer(bytes);
          if (picture.isEmpty()) buffer.clear();
          else buffer.append(at, picture, bytes);
        }
      } catch { buffer.clear(); }
      if (expire(now()) || active() !== previous) parts.presentation.update();
      if (buffer.frames.length) feedSearch.schedule();
    }
    stopFeed = startFeed(environment, electron, selected, parts.windows.state, receive);
    watchdog = setInterval(() => {
      const time = now();
      const previous = active();
      for (const buffer of buffers.values()) {
        const last = buffer.frames.at(-1);
        if (last && Math.abs(time-last.at) > 2) buffer.clear();
        else buffer.trim(time);
      }
      if (expire(time) || previous !== active()) parts.presentation.update();
    }, 500).unref();
  }

  function available(moment, time, reviewed = false) {
    const sources = [...buffers.values()];
    return moment.at <= time + 0.1 && moment.items.every(item => {
      const buffer = sources.find(source => source.capture === item.capture);
      if (!buffer?.frames.length) return false;
      // An approved preview owns a copy of the exact image shown during review.
      // It can outlast normal eviction, but never a break in capture.
      return reviewed || (time - item.at <= buffer.seconds && buffer.frames.some(frame => frame.at === item.at));
    });
  }

  function expire(time) {
    const dropRecent = recent && !available(recent, time);
    const dropSpoken = spoken && !available(spoken, time);
    if (dropRecent) recent = undefined;
    if (dropSpoken) spoken = undefined;
    return dropRecent || dropSpoken;
  }

  function resize(seconds) {
    const time = now();
    if ([...buffers.values()].some(buffer => seconds < buffer.seconds)) {
      generation++;
      parts.answers?.cancelScreenPreview?.();
    }
    for (const buffer of buffers.values()) {
      buffer.seconds = seconds;
      buffer.trim(time);
    }
    expire(time);
    if (recent) recent = {...recent, generation};
    if (spoken) spoken = {...spoken, generation};
  }

  function initialize() {
    for (const [stop, start] of [['lock-screen','unlock-screen'], ['suspend','resume']]) {
      powerMonitor.on(stop, () => { paused.add(stop); reset(); });
      powerMonitor.on(start, () => { paused.delete(stop); refresh(); });
    }
    refresh();
  }

  function createMoment(reference, found) {
    if (!reference || !enabled() || !buffers.size) return;
    const time = now();
    const matches = Array.from(buffers.values(), buffer => buffer.match(reference,time)).filter(Boolean)
      .sort((a,b) => b.score - a.score);
    if (!matches.length) return;
    const primary = found && found.buffer.frames.includes(found.frame) && matches.find(m => m.monitor === found.buffer.index);
    let history;
    if (primary) {
      matches.splice(matches.indexOf(primary), 1);
      matches.unshift(primary);
      if (found.frame.at < primary.frame.at && !primary.frame.jpeg.equals(found.frame.jpeg)) {
        history = found.buffer.match({at:found.frame.at}, time);
      }
    }
    const items = [];
    function add(match, before, historical = false) {
      const frame = before ? match.before : match.frame;
      const original = nativeImage.createFromBuffer(frame.jpeg);
      // A general question may refer to another part of the screen. Keep the
      // wider view for the model and show the likely detail in the panel.
      const narrow = !historical && reference.cue && !reference.previous;
      const rect = narrow ? match.rect : { x:0, y:0, width:frame.width, height:frame.height };
      const crop = original.crop(match.rect);
      const bytes = narrow ? crop.toJPEG(90) : frame.jpeg;
      const target = settings().contextTarget;
      const name = previewName(parts.presentation.ui, target, match.monitor, before,
        historical && Math.max(1,Math.round(reference.at-frame.at)));
      const thumbnail = historical ? original : crop;
      const preview = dataURL(thumbnail.resize({width:Math.min(460,historical ? frame.width : match.rect.width)}).toJPEG(86));
      const point = describe(match, reference, before, historical ? rect : match.rect);
      const details = describe(match, reference, before, rect, target);
      if (historical) details.view = 'possible match from screen history';
      items.push({ id: randomUUID(), bytes, preview, name, at: frame.at, details, capture: match.capture,
        pointer: point.pointerCandidate, selection: point.selectionCandidate });
    }
    try {
      // Spend the single comparison slot on the most relevant earlier view.
      if (history) add(history, false, true);
      for (const match of matches) {
        if (!history && match === matches[0] && match.before && !match.before.jpeg.equals(match.frame.jpeg)) add(match, true);
        add(match, false);
      }
    } catch { return; }
    return { generation, at:reference.at, reference, history:!!history, items };
  }

  function record(session, line, item) {
    if (!enabled() || session !== parts.sessions.active() || line.duringVoicePlayback) return;
    const cue = screenReference(line, item);
    if (cue) timings.set(line, cue);
    const reference = questionReference({ session, request:{}, transcriptEntry:line.id, kind:'latest' }, timings);
    if (!spoken || spoken.at <= reference?.at) spoken = createMoment(reference);
  }

  async function choose(input) {
    if (!enabled() || !supported.has(input.kind) || input.request.screenText || settings().transcribeMode) return;
    const reference = questionReference(input, timings);
    if (!reference || now()-reference.at > historySeconds(settings().screenHistorySeconds)) return;
    const token = generation;
    if (search) for (const buffer of buffers.values()) buffer.trim(now());
    const found = !reference.previous && await search?.find(reference.query, reference.at);
    if (token !== generation) return;
    if (!found && reference.entry && reference.entry === spoken?.reference.entry && spoken.at === reference.at &&
        current(spoken)) return spoken;
    return createMoment(reference, found);
  }

  function attach(moment, routed, forcePreview = false) {
    const { reference, items } = moment;
    const details = JSON.stringify({
      timing: reference.typed ? 'submission' : reference.estimated ? 'estimated speech time' : 'word timestamp',
      cue: reference.cue, side: reference.side, images: items.map(item => item.details),
    });
    routed.text += '\n\n' + prompt('system/screen-context', 'en', { count: items.length, details });
    routed.images.push(...items.map(item => item.bytes));
    return settings().previewRequests || forcePreview
      ? items.map(({ bytes, name }) => ({ path:bytes, name, preview:dataURL(bytes) })) : [];
  }

  function current(moment, { reviewed = false } = {}) {
    return moment.generation === generation && enabled() && !parts.lifecycle.state.quitting && available(moment, now(), reviewed);
  }

  function show(moment, answer) {
    if (!current(moment)) return;
    if (moment.reference.entry && moment.reference.entry === spoken?.reference.entry) spoken = moment;
    recent = { ...moment, answer };
  }

  function screenSnapshot(session) {
    if (!enabled()) return;
    function summary(moment) {
      if (!moment) return;
      return {
        entry: moment.reference.entry, estimated: moment.reference.estimated, cue: moment.reference.cue,
        previous: moment.reference.previous, history:moment.history,
        images: moment.items.map(({id,name,preview,at,pointer,selection}) => ({id,name,preview,at,pointer,selection})),
      };
    }
    const answerIndex = recent ? session.messages.findLastIndex(message => selectedAnswer(message) === recent.answer) : -1;
    return { active: active(), search:search?.status(), spoken: summary(spoken), answer: summary(recent), answerIndex };
  }

  function preview(id) {
    for (const moment of [recent, spoken]) {
      const image = moment?.items.find(item => item.id === id);
      if (image) return dataURL(image.bytes);
    }
  }

  const windowContext = createWindowContext(environment, parts, electron, () => paused.size ? null : generation);
  return { initialize, enabled, reset, refresh, resize, record, choose, attach, current, show, screenSnapshot, preview, ...windowContext };
}

module.exports = { createScreenContext };
