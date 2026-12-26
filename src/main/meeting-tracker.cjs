const { randomUUID } = require('node:crypto');
const { prompt } = require('../prompts/registry.cjs');
const { UiError } = require('../shared/errors.cjs');
const { transcriptKey } = require('../conversation/transcript-groups.cjs');

// Topic IDs are scoped to a meeting. Upgrade older histories in place and give
// duplicate IDs separate identities without discarding marks or evidence.
function ensureAgendaIds(items) {
  const ids = new Set();
  for (const item of items) {
    if (typeof item.id !== 'string' || !/^[\w-]{1,128}$/.test(item.id) || ids.has(item.id)) item.id = randomUUID();
    ids.add(item.id);
  }
  return items;
}

function parsePlan(text, previous = [], lineIds) {
  const invalid = () => new UiError('Use up to 60 items of 300 characters each.');
  if (typeof text !== 'string' || text.length > 20000) throw invalid();
  const items = [];
  let stage = '';
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line) continue;
    if (line.length > 300) throw invalid();
    if (/^#+\s/.test(line)) { stage = line.replace(/^#+\s+/, ''); continue; }
    if (items.length >= 60) throw invalid();
    const duplicate = items.find(item => item.stage === stage && item.text === line);
    if (!duplicate) items.push({ stage, text: line, index });
    else if (lineIds?.[index] && lineIds[duplicate.index]) {
      // Do not silently merge two existing topics, each with its own evidence.
      throw new UiError('Use distinct topic titles within each stage.');
    }
  }
  if (!items.length && text.trim()) throw invalid();
  const remaining = new Set(previous);
  // Match unchanged topics before consulting line positions. A paste can move
  // several rows or entire stages at once, including rows with the same name.
  function match(test, unique = false) {
    for (const item of items) {
      if (item.original) continue;
      const candidates = [...remaining].filter(old => test(item, old));
      if (!candidates.length || (unique && candidates.length > 1)) continue;
      item.original = candidates[0];
      remaining.delete(item.original);
    }
  }
  match((a, b) => a.stage === b.stage && a.text === b.text);
  match((a, b) => a.text === b.text, true);
  const title = value => value.toLowerCase().replace(/[\s.!?…,:;。！？]+$/gu, '');
  match((a, b) => a.stage === b.stage && title(a.text) === title(b.text), true);
  match((a, b) => title(a.text) === title(b.text), true);
  if (Array.isArray(lineIds)) {
    match((a, b) => b.id && lineIds[a.index] === b.id);
  } else if (items.length === previous.length && remaining.size === 1) {
    // Text-only callers can still express an unambiguous single rename.
    match(() => true);
  }
  return ensureAgendaIds(items.map(({ original, stage, text }) =>
    original ? { ...original, stage, text } : { stage, text, done: false }));
}

function createMeetingTracker(parts) {
  const providers = parts.providers.state;
  const answers = parts.answers.state;
  const active = parts.sessions.active;
  let automatic, pending, timer, added = 0;
  const seen = new Map();

  function reset() {
    clearTimeout(timer);
    timer = automatic = undefined;
    added = 0;
    seen.clear();
    pending?.abort();
    pending = undefined;
  }

  function enabled(session) {
    return !!automatic && automatic.session === session && automatic.provider === providers.selectedProvider &&
      automatic.model === parts.providers.answerSettings(session).selectedModel && !parts.settings.state.preferences.previewRequests;
  }

  function change() {
    parts.persistence.save();
    parts.presentation.update();
    return true;
  }

  const eligible = item => !item.done && !item.manual;

  function schedule(session, increment = 1) {
    if (!enabled(session) || session !== active() || !session.agenda?.some(eligible)) return;
    added += increment;
    if (pending || (timer && added < 5)) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (!enabled(session) || session !== active() || parts.lifecycle.state.quitting) return;
      if (answers.busy || answers.requesting || !providers.connected || parts.live.liveStatus()) {
        added = Math.min(added, 4);
        schedule(session, 0);
        return;
      }
      void analyze(session, true).catch(error => {
        reset();
        parts.presentation.report(error);
      });
    }, added >= 5 ? 0 : 15000);
    timer.unref?.();
  }

  function* batches(items, transcript, background) {
    // Topics checked together share one cursor. A new topic alone needs the
    // earlier transcript, while existing topics only need new speech.
    const groups = new Map();
    const fresh = new WeakSet();
    for (const item of items.filter(eligible)) {
      if (!seen.has(item.id)) seen.set(item.id, fresh);
      const history = background ? seen.get(item.id) : undefined;
      if (!groups.has(history)) groups.set(history, []);
      groups.get(history).push(item);
    }
    for (const [history, group] of groups) {
      // Late speech can sort before already-checked entries. Include nearby
      // context without treating the length of a mutable transcript as a cursor.
      const input = history ? transcript.filter((entry, index) => {
        if (!history.has(entry)) return true;
        for (let i = index + 1; i < Math.min(index + 6, transcript.length); i++) {
          if (!history.has(transcript[i])) return true;
        }
        return false;
      }) : transcript;
      for (let start = 0; start < input.length; start += 100) {
        if (!group.some(eligible)) break;
        yield { batch: input.slice(start, start + 100), questions: group.filter(eligible) };
      }
    }
  }

  async function analyze(session, background = false) {
    if (pending || !providers.connected || parts.live.liveStatus() || answers.busy || answers.requesting) return false;
    const items = session.agenda;
    if (!items?.some(eligible) || !session.transcript.length) return false;
    const controller = pending = new AbortController();
    const provider = providers.selectedProvider;
    clearTimeout(timer);
    timer = undefined;
    added = 0;
    const transcript = session.transcript.filter(row => !row.duringVoicePlayback);
    const selection = parts.providers.answerSettings(session);
    const instructions = prompt('system/tracker');
    parts.presentation.update();
    try {
      // Keep requests bounded, including a manual recheck of a long meeting.
      for (const { batch, questions } of batches(items, transcript, background)) {
        if (controller.signal.aborted || session !== active() || provider !== providers.selectedProvider) return false;
        const request = {
          instructions, model: selection.selectedModel || session.codexTarget?.model, maxOutput: 4096,
          text: JSON.stringify({ items: questions.map(({ stage, text }) => ({ stage, text })), entries: batch.map(entry => entry.text.slice(0, 1000)) }),
        };
        if (parts.settings.state.preferences.previewRequests) {
          if (background || answers.busy || answers.requesting) return false;
          answers.requesting = true;
          try { if (!await parts.answers.confirmRequest(request)) return false; }
          finally { answers.requesting = false; parts.presentation.update(); }
        }
        if (controller.signal.aborted || (background && !enabled(session))) return false;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]);
        const result = await providers.codex.generateText({ ...request, signal });
        if (controller.signal.aborted || session !== active() || items !== session.agenda || provider !== providers.selectedProvider) return false;
        if (background && !enabled(session)) return false;
        let pairs;
        try { pairs = JSON.parse(result.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')); } catch { /* handled below */ }
        if (!Array.isArray(pairs)) throw new UiError('Could not read the meeting progress. Try again.');
        for (const pair of pairs) {
          if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isSafeInteger)) continue;
          const item = questions[pair[0]], entry = batch[pair[1]];
          if (!item || !entry || item.done || item.manual || !session.transcript.includes(entry)) continue;
          item.done = true;
          item.source = transcriptKey(entry);
        }
        for (const history of new Set(questions.map(item => seen.get(item.id)))) {
          for (const row of batch) history.add(row);
        }
        change();
      }
      // After a complete pass every remaining topic has the same coverage.
      const remaining = items.filter(eligible);
      if (remaining.length > 1) {
        const history = seen.get(remaining[0].id);
        for (const item of remaining) seen.set(item.id, history);
      }
      return true;
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      return false;
    } finally {
      if (pending === controller) pending = undefined;
      if (!controller.signal.aborted && added && enabled(session)) schedule(session, 0);
      parts.presentation.update();
    }
  }

  const actions = {
    'tracker-plan': ({ sessionId, text, lineIds }) => {
      const session = active();
      if (!session || session.id !== sessionId) return false;
      const agenda = parsePlan(text, session.agenda || [], lineIds);
      const old = new Map(session.agenda?.map(item => [item.id, item]));
      if (agenda.length && agenda.length === old.size && agenda.every(item => {
        const prior = old.get(item.id);
        return prior?.text === item.text && prior.stage === item.stage;
      })) {
        // A reordering does not invalidate in-flight question/source pairs.
        session.agenda.splice(0, agenda.length, ...agenda.map(item => old.get(item.id)));
      } else {
        const resume = enabled(session) && agenda.length;
        const needsCheck = pending || agenda.some(item => !old.has(item.id));
        if (!resume) reset();
        else {
          pending?.abort();
          pending = undefined;
          const keep = new Set(agenda.map(item => item.id));
          for (const id of seen.keys()) if (!keep.has(id)) seen.delete(id);
        }
        session.agenda = agenda;
        if (resume && needsCheck && session.transcript.length) schedule(session, session.transcript.length);
      }
      return change();
    },
    'tracker-mark': ({ sessionId, id, index, done, source }) => {
      const session = active();
      const item = id !== undefined ? session?.agenda?.find(row => row.id === id)
        : Number.isInteger(index) && session?.agenda?.[index];
      if (!item || session.id !== sessionId || typeof done !== 'boolean') return false;
      if (source !== undefined) {
        if (source === null) delete item.source;
        else if (typeof source === 'string' && session.transcript.some(row =>
          !row.duringVoicePlayback && transcriptKey(row) === source)) item.source = source;
        else return false;
      }
      item.done = done;
      item.manual = true;
      return change();
    },
    'tracker-auto': ({ sessionId, enabled: value }) => {
      const session = active();
      if (!session || session.id !== sessionId) return false;
      if (value === true && enabled(session)) return true;
      reset();
      if (value === true && providers.connected && !providers.connecting && session.agenda?.length && !parts.settings.state.preferences.previewRequests) {
        automatic = { session, provider: providers.selectedProvider, model: parts.providers.answerSettings(session).selectedModel };
        if (session.transcript.length) schedule(session, session.transcript.length);
      }
      parts.presentation.update();
      return enabled(session);
    },
    'tracker-check': sessionId => !!active() && active().id === sessionId && analyze(active()),
  };
  return { actions, schedule, reset, trackerStatus: session => ({ automatic: enabled(session), checking: !!pending }) };
}

module.exports = { createMeetingTracker, parsePlan, ensureAgendaIds };
