const { speechPrefix, spokenAdvance, remainingContinuation } = require('../conversation/speech-completion.cjs');
const { isPersonalSpeech, recentSpeech, recentQuestion, familiarContinuation, familiarTerm } = require('../conversation/speech-context.cjs');
const { beforeRepairCue, repairClaim, finishedStatement, localRepair, remainingRepair } = require('../conversation/speech-repair.cjs');
const { rememberedRepair } = require('../conversation/repair-memory.cjs');
const { speechPacing } = require('../conversation/speech-pacing.cjs');
const { speechInstructions, speechInput, readGuidance } = require('../conversation/speech-guidance.cjs');
const { speechDirection, conclusionCue } = require('../conversation/speech-direction.cjs');
const { termDescription, standaloneTermCue } = require('../conversation/speech-term.cjs');
const { QUESTION_END, speechWords } = require('../conversation/speech-content.cjs');
const { linkedChatProvider } = require('../providers/chat-routing.cjs');
const { briefEffort } = require('./provider-models.cjs');

const MIN_INTERVAL = 600;
const PENDING_LIMIT = 5000;
const READING_TIME = 6000;
const MAX_OUTPUT = 180;

function createSpeechCompletion(parts) {
  const recording = parts.recording.state;
  const providers = parts.providers.state;
  const answers = parts.answers.state;
  let phrase, request, scheduled, expiry, scope, prepared, suggestion;
  let nextRequest = 0;
  let retryAfter = 0;
  let text = '';

  function context() {
    const { speechCompletion, previewRequests, speechCompletionQuestion, speechCompletionRepair } = parts.settings.state.preferences;
    if (!speechCompletion || previewRequests || !recording.listening || recording.audioBusy ||
        recording.audio?.voiceActive || recording.audio?.computerSpeaking || parts.lifecycle.state.quitting ||
        answers.busy || answers.requesting || !providers.connected || providers.connecting) return;
    const session = parts.sessions.active();
    if (!session) return;
    const provider = providers.selectedProvider;
    const linked = linkedChatProvider(session);
    const home = parts.providers.connectedProfileHome();
    const pinned = parts.providers.pinnedProfileHome(provider, session);
    if (linked && (linked !== provider || (home && pinned && pinned !== home))) return;
    const { selectedModel, selectedEffort } = parts.providers.answerSettings(session);
    const model = selectedModel || session.codexTarget?.model || undefined;
    const includeQuestion = speechCompletionQuestion === true;
    const repair = speechCompletionRepair !== false;
    const key = JSON.stringify([session.id, provider, home, model, parts.materials.activeMaterialProfileId(session), includeQuestion, repair]);
    return { session, key, model, selectedEffort, includeQuestion, repair };
  }

  function cancelRequest() {
    request?.controller.abort();
    request = undefined;
  }

  function clear() {
    clearTimeout(scheduled);
    clearTimeout(expiry);
    cancelRequest();
    prepared?.discard();
    prepared = undefined;
    scheduled = phrase = suggestion = undefined;
    text = '';
  }

  // Called on state changes, including preview mode, foreground work and provider changes.
  function sync() {
    const current = context();
    if (scope !== current?.key) {
      clear();
      if (scope) recording.audio?.setSpeechPreviews?.(false);
      scope = current?.key;
      if (scope) recording.audio?.setSpeechPreviews?.(true);
    }
    return current;
  }

  function reset() {
    const active = text || request || scheduled;
    clear();
    if (active) parts.presentation.update();
  }

  function refreshExpiry() {
    clearTimeout(expiry);
    // The model's time to first word must never come out of reading time.
    const delay = text ? Math.max(READING_TIME, text.split(/\s+/u).length * 650) : reservesPause() ? READING_TIME : PENDING_LIMIT;
    expiry = setTimeout(() => {
      reset();
      parts.answers.sendAutomaticReply();
    }, delay);
    expiry.unref();
  }

  function reservesPause() {
    return phrase?.cue || phrase?.term || (phrase?.pace.stuck && !phrase.closed) ||
      (phrase?.direction?.kind === 'conclusion' && conclusionCue(phrase.pace.content));
  }

  function plan(current, prefix) {
    const { session, includeQuestion, repair } = current;
    if (prefix.term) return {};
    const recent = recentSpeech(session.transcript, prefix.startedAt, { keepBoundaries: true });
    const question = includeQuestion ? recentQuestion(recent, prefix.startedAt) : undefined;
    if (prefix.cue) return { question };
    const direction = speechDirection({
      phrase: prefix.pace.content, recent, question, at: prefix.startedAt, closed: prefix.complete,
    });
    if (!repair && direction?.kind === 'contradiction') return { question };
    return { question, direction };
  }

  function showLocal(full, repair = false) {
    clearTimeout(scheduled);
    scheduled = undefined;
    cancelRequest();
    prepared?.discard();
    prepared = undefined;
    suggestion = { prefix: phrase, full, repair };
    text = repair ? remainingRepair(phrase, phrase, full) : full;
    refreshExpiry();
    parts.presentation.update();
  }

  function onSpeech(active, source) {
    // Resuming after a breath can start a new capture segment in the middle
    // of the suggested sentence. Keep the line until we know the next words.
    if (active && source !== 'Me') reset();
    const current = sync();
    if (active && source === 'Me' && current) {
      if (phrase?.partial && !phrase.claim && !text && !request && !scheduled && !reservesPause()) reset();
      if (text) refreshExpiry();
      else if (!prepared && !request) prepared = providers.codex.prepareText?.(speechInstructions(current));
    }
  }

  function receive(item, final = false) {
    if (final && item.source === 'Computer' && phrase && item.sessionId === parts.sessions.active()?.id) {
      if (!item.superseded && item.at >= phrase.at) return reset();
      // The speaker's last words can finish recognition after our mic starts.
      // Refresh an outstanding request without disturbing a line already being read.
      const current = sync();
      if (current?.includeQuestion && phrase && !text && !phrase.term && item.at < phrase.startedAt) {
        const updated = plan(current, phrase);
        if (updated.question !== phrase.question) {
          phrase = { ...phrase, ...updated };
          cancelRequest();
          schedule();
        }
      }
      return;
    }
    if (item.source !== 'Me' || item.duringVoicePlayback || item.superseded) return;
    const current = sync();
    if (!current || item.sessionId !== current.session.id || !Number.isFinite(item.at) || (phrase && item.at < phrase.at)) return;
    const corrected = final ? item.text : parts.materials.correctSpeech(current.session, item.text.trim());
    const newSegment = phrase && item.at !== phrase.at;
    if (newSegment && !isPersonalSpeech({ source: 'Me', text: phrase.text })) reset();
    if (newSegment && phrase && !text && !request && !scheduled) {
      // NONE can arrive between the assertion and a separate “I mean…”.
      // Only carry an idle phrase over a short breath for an explicit cue.
      const adjacent = current.repair && !phrase.partial && item.at - phrase.endedAt <= 3;
      const recall = adjacent && standaloneTermCue(corrected);
      const correction = adjacent && phrase.claim && beforeRepairCue(corrected) === '';
      if (!recall && !correction) {
        if (adjacent && !final && !speechPrefix(corrected) && !conclusionCue(corrected)) return;
        reset();
      }
    }
    const prior = newSegment && phrase ? phrase.text.slice(-600) + ' ' : phrase?.prior || '';
    const heard = prior + corrected;
    const pace = speechPacing(heard, item, phrase);
    const term = current.repair ? termDescription(pace.content) : undefined;
    if (term === '') return reset();
    const cue = current.repair && !term ? beforeRepairCue(heard) : undefined;
    const claim = current.repair && !term ? repairClaim(cue ?? heard) : undefined;
    const immediate = localRepair(claim);
    const startedAt = phrase?.startedAt ?? item.at;
    let prefix = speechPrefix(heard, !!immediate || pace.stuck);
    const punctuated = !!prefix && finishedStatement(heard, prefix.spoken);
    // Some recognizers omit sentence punctuation even at a confirmed stop.
    // Only use this inference for checking coverage, never to block a continuation.
    const complete = punctuated || (final && !pace.stuck && prefix?.spoken.length >= 5 &&
      /[\p{L}\p{N}]$/u.test(heard) && finishedStatement(heard + '.', prefix.spoken));
    const closed = current.repair && punctuated;
    const { question, direction } = plan(current, { startedAt, term, cue, complete, pace });
    if (!prefix && direction?.kind === 'conclusion' && conclusionCue(corrected)) {
      prefix = { text: heard, spoken: speechWords(heard) };
    }
    if (!prefix) {
      if (phrase || final) reset();
      return;
    }
    // A final question mark can turn an identical word sequence into a
    // question. Withdraw the line before comparing the recognized words.
    if (current.repair && !term && QUESTION_END.test(prefix.text.trim())) return reset();
    if (cue !== undefined && !claim) return reset();
    const endedAt = item.speechEndedAt ?? item.at + (item.duration || 0);
    const sameWords = phrase?.spoken.join(' ') === prefix.spoken.join(' ');
    const differentTask = phrase?.direction?.kind !== direction?.kind || phrase?.term !== term;
    const stalled = pace.stuck && !phrase?.pace.stuck && !text && !closed && !term && !cue && !direction;
    const reinterpreted = sameWords && (!!phrase.claim !== !!claim || differentTask || (stalled && request?.prefix !== phrase));
    const sameTarget = cue && request?.prefix.claim === claim;
    if (sameWords && !reinterpreted && !(final && phrase.partial && suggestion)) {
      phrase.closed = closed;
      phrase.complete = complete;
      phrase.pace = pace;
      if (final && request && !text && request.prefix !== phrase && !sameTarget) {
        cancelRequest();
        schedule();
      }
      if (final) {
        phrase.partial = false;
        phrase.endedAt = endedAt;
        refreshExpiry();
      }
      return;
    }

    phrase = { ...prefix, term, claim, cue, closed, complete, pace, question, direction, partial: !final, at: item.at, endedAt, prior, startedAt };
    if (term) {
      const known = familiarTerm(recentSpeech(current.session.transcript, startedAt), term);
      if (known) return showLocal(known);
    }
    const repair = immediate || (claim && rememberedRepair(
      recentSpeech(current.session.transcript, phrase.startedAt, { keepBoundaries: true }), claim));
    if (repair) return showLocal(repair, true);
    refreshExpiry();
    const urgent = term || cue || direction || stalled;
    if (request && (reinterpreted || (differentTask && (term || direction)) || (stalled && !sameWords) ||
        (!sameTarget && (cue || (final && !text))) || !spokenAdvance(request.prefix, phrase))) {
      // When a pause confirms the latest words, don't queue them behind an older guess.
      cancelRequest();
    }
    if (suggestion) {
      const follow = suggestion.repair ? remainingRepair : remainingContinuation;
      const discard = reinterpreted || (differentTask && (term || direction)) ||
        ((cue || closed) && !suggestion.repair && !suggestion.prefix.term && !suggestion.prefix.direction);
      const remaining = discard ? undefined : follow(suggestion.prefix, phrase, suggestion.full);
      if (remaining === undefined) cancelRequest();
      text = remaining ?? '';
      if (!text) suggestion = undefined;
      parts.presentation.update();
      // Keep a matching suggestion steady instead of generating variants of it.
      if (text) return;
      if (remaining === '' && !request) return;
    }
    if (!term && !cue && !direction && !closed && phrase.spoken.length >= 4) {
      const recent = recentSpeech(current.session.transcript, phrase.startedAt);
      const familiar = !question && familiarContinuation(recent, phrase);
      if (familiar) return showLocal(familiar);
    }
    schedule(urgent);
  }

  function schedule(urgent = false) {
    if (!phrase || request || (scheduled && !urgent)) return;
    clearTimeout(scheduled);
    // Let an explicit recall or a stumble jump ahead of ordinary revisions
    // without bypassing a failed provider's backoff or starting parallel work.
    const earliest = urgent ? nextRequest - MIN_INTERVAL + 200 : nextRequest;
    const delay = Math.max(earliest, retryAfter) - Date.now();
    if (delay <= 0) return void generate();
    scheduled = setTimeout(generate, delay);
    scheduled.unref();
  }

  async function generate() {
    scheduled = undefined;
    const current = sync();
    if (!current || !phrase) return;
    const { session, model, selectedEffort } = current;
    const prefix = phrase;
    const controller = new AbortController();
    request = { prefix, controller };
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4200)]);
    nextRequest = Date.now() + MIN_INTERVAL;
    let output = '';
    function show(value, streaming = false) {
      if (signal.aborted || controller !== request?.controller || sync()?.key !== current.key) return;
      const { full, repair } = readGuidance(prefix, phrase, value, streaming);
      if (!full && streaming) return;
      const follow = repair ? remainingRepair : remainingContinuation;
      const continuation = follow(prefix, phrase, full);
      if (continuation === undefined) {
        cancelRequest();
        schedule();
        return;
      }
      if (text !== continuation) {
        suggestion = continuation ? { prefix, full, repair: !!repair } : undefined;
        text = continuation;
        if (text) refreshExpiry();
        parts.presentation.update();
      }
    }
    try {
      const warmup = prepared;
      prepared = undefined;
      const result = await providers.codex.generateText({
        ...speechInstructions(current, prefix), prepared: warmup, incognito: session.incognito,
        text: JSON.stringify(speechInput(session.transcript, prefix)),
        effort: briefEffort(parts.providers.reasoningEfforts(model), selectedEffort) || undefined,
        maxOutput: prefix.term ? 70 : MAX_OUTPUT, signal, speculative: true,
        onDelta(delta) {
          if (signal.aborted || output.length >= MAX_OUTPUT) return;
          output = (output + delta).slice(0, MAX_OUTPUT);
          // Tokens can end in the middle of a word. Reveal only complete words.
          const complete = /[.!?。！？]$/u.test(output) ? output : output.replace(/\S+$/u, '').trimEnd();
          if (complete) show(complete, true);
        },
      });
      show(result);
    } catch {
      // Avoid hammering a disconnected or rate-limited provider during a long turn.
      if (!signal.aborted) retryAfter = Date.now() + 3000;
    } finally {
      if (controller === request?.controller) {
        request = undefined;
        // A slow provider gets only the newest revision, never a queue of stale requests.
        if (phrase !== prefix && !text && !(phrase?.cue && phrase.claim === prefix.claim)) schedule();
        else if (!text) parts.answers.sendAutomaticReply();
      }
    }
  }

  return {
    sync, receive, onSpeech, clear,
    get text() { return text; },
    get startsRepair() { return !!suggestion && (suggestion.repair || !!suggestion.prefix.term || !!suggestion.prefix.direction) && suggestion.full === text; },
    get holdingReply() { return !!(scheduled || request || text || reservesPause()); },
  };
}

module.exports = { createSpeechCompletion };
