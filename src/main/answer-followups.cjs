const { performance } = require('node:perf_hooks');
const { newNotesTranscript } = require('../conversation/transcript-window.cjs');
const { analyzeTurn, repeatedQuestion, readyForIntent, warmIntent } = require('../conversation/question-intent.cjs');
const { planAutomaticReply } = require('../conversation/automatic-replies.cjs');
const { QUESTION_END } = require('../conversation/speech-content.cjs');

// Capture already waits for 900 ms of quiet before emitting speech end.
const DEFAULT_PAUSE_MS = 1100;
const QUESTION_PAUSE_MS = 850;
const MAX_PAUSE_MS = 1800;

function createAnswerFollowups(parts, ask, prepareLocal) {
  const answersState = parts.answers.state;
  const attachmentsState = parts.attachments.state;
  const lifecycleState = parts.lifecycle.state;
  const providersState = parts.providers.state;
  const recordingState = parts.recording.state;
  const sessionsState = parts.sessions.state;
  const settingsState = parts.settings.state;
  const windowsState = parts.windows.state;
  const speakingSources = new Set();
  const lastPause = new Map();
  const pauseBySource = new Map();
  let autoReplyTimer, questionTimer, pendingAutoReply, pendingNotesFor;
  let pauseElapsed = false;
  let questionElapsed = false;
  let speechRevision = 0;
  let preflightTimer, preflight, waits;
  let recentQuestions = [];

  function cancelPause() {
    clearTimeout(preflightTimer);
    preflightTimer = preflight = undefined;
    waits = undefined;
    clearTimeout(autoReplyTimer);
    clearTimeout(questionTimer);
    autoReplyTimer = questionTimer = null;
    pauseElapsed = false;
    questionElapsed = false;
  }

  function clearAutoReply() {
    cancelPause();
    pendingAutoReply = null;
  }

  function resetAutoReply() {
    clearAutoReply();
    recentQuestions = [];
    speakingSources.clear();
    lastPause.clear();
    pauseBySource.clear();
  }

  function waitForPause(source, ended = false) {
    if (autoReplyTimer || pauseElapsed || speakingSources.size) return;
    // Only a real speech-end event includes the helper's 900 ms of quiet.
    // Keep the normal deadline for voice, uncertain turns and slow speakers.
    const prefs = settingsState.preferences;
    if (ended && source === 'Computer' && !pauseBySource.has(source) &&
        !prefs.speakAnswers && prefs.questionFilter !== 'all') {
      questionTimer = setTimeout(() => {
        questionTimer = null;
        // A final transcript or intent result may still be in the queue.
        // Remember only this uninterrupted interval of silence.
        questionElapsed = true;
        waits = { since: {}, durations: {} };
        sendAutomaticReply();
      }, QUESTION_PAUSE_MS);
    }
    autoReplyTimer = setTimeout(() => {
      autoReplyTimer = null;
      pauseElapsed = true;
      waits = { since: {}, durations: {} };
      sendAutomaticReply();
    }, pauseBySource.get(source) ?? DEFAULT_PAUSE_MS);
  }

  function onSpeech(speaking, source = 'Computer') {
    const now = performance.now();
    if (speaking) {
      if (speakingSources.has(source)) return;
      const lastPauseAt = lastPause.get(source) ?? -Infinity;
      const gap = now - lastPauseAt;
      const pause = pauseBySource.get(source) ?? DEFAULT_PAUSE_MS;
      if (gap >= 0 && gap < pause) {
        const target = Math.max(DEFAULT_PAUSE_MS, Math.min(MAX_PAUSE_MS, gap * 2 + 450));
        pauseBySource.set(source, Math.round(pause * 0.55 + target * 0.45));
      } else if (pauseBySource.has(source)) {
        // Ease back only after an uninterrupted pause. A long hesitation
        // keeps the extra margin for several turns.
        const extra = Math.floor((pause - DEFAULT_PAUSE_MS) / 2);
        if (extra > 0) pauseBySource.set(source, DEFAULT_PAUSE_MS + extra);
        else pauseBySource.delete(source);
      }
      if (settingsState.preferences.autoReply && settingsState.preferences.questionFilter !== 'all') {
        void warmIntent(parts.materials.state.semanticIndex);
      }
      speakingSources.add(source);
      lastPause.delete(source);
      speechRevision++;
      cancelPause();
      if (source === 'Computer') parts.answers.stopAnswerVoice();
      // Prepare only local, question-independent input. A new turn, reset
      // or session change makes this work ineligible for delivery.
      if (prepareLocal && source === 'Computer' && settingsState.preferences.autoReply && recordingState.listening) {
        const revision = speechRevision, session = parts.sessions.active();
        preflightTimer = setTimeout(() => {
          if (revision !== speechRevision || session !== parts.sessions.active() ||
              !settingsState.preferences.autoReply || !recordingState.listening) return;
          try { preflight = prepareLocal(session); }
          catch { /* The final request still runs the normal validation. */ }
        }, 40);
      }
      return;
    }
    const ended = speakingSources.delete(source);
    if (!ended && lastPause.has(source)) return;
    lastPause.set(source, now);
    if (recordingState.listening && settingsState.preferences.autoReply) waitForPause(source, ended);
  }

  // Measure only delays beyond the applicable silence deadline. Multiple
  // gates can be closed at once, so these intervals need not add up.
  function observeWaits() {
    if (!waits) return;
    const now = performance.now();
    const { since, durations } = waits;
    function observe(key, blocked) {
      if (blocked) since[key] ??= now;
      else if (since[key] !== undefined) {
        const ms = Math.round(now - since[key]);
        if (ms > 0) durations[key] = (durations[key] || 0) + ms;
        delete since[key];
      }
    }
    observe('waitAudio', !pendingAutoReply || recordingState.audioBusy ||
      (recordingState.audio?.pendingTranscripts ?? parts.recording.pendingAudio()));
    observe('waitIntent', pendingAutoReply?.classifying);
    observe('waitAnswer', answersState.busy || answersState.requesting);
  }

  function sendAutomaticReply() {
    observeWaits();
    const early = questionElapsed && !pauseElapsed;
    if (!pendingAutoReply || answersState.busy || answersState.requesting || attachmentsState.capturing || !automaticSpeechReady(early)) return;
    const turn = pendingAutoReply;
    if (turn.classifying) return;
    const session = parts.sessions.active();
    if (session?.id !== turn.sessionId) {
      clearAutoReply();
      return;
    }
    const sent = new Set(session.sentTranscriptKeys);
    const entries = new Set([...turn.entries].filter(id => !sent.has(id)));
    const last = session.transcript.at(-1);
    if (early && (entries.size !== 1 || last?.source !== 'Computer' || !entries.has(last.id) || !QUESTION_END.test(last.text))) return;
    const plan = entries.size && planAutomaticReply(session, entries, settingsState.preferences, parts.settings.currentMode().id, turn.semantic);
    if (early && !(plan?.confidence >= 90 && plan.end === last.id && plan.question === last.text)) return;
    if (plan?.signature && recentQuestions.some(previous => repeatedQuestion(previous, plan) &&
        previous.sessionId === session.id && Math.abs(plan.at - previous.at) < 10)) {
      clearAutoReply();
      return;
    }
    if (plan?.awaitContinuation) {
      cancelPause();
      return;
    }
    if (!plan) {
      clearAutoReply();
      return;
    }
    const autoReply = { turn, early, end: plan.end, question: plan.question, confidence: plan.confidence, signature: plan.signature, clauses: plan.clauses, at: plan.at, entryCount: turn.entries.size, revision: speechRevision, preflight };
    if (waits && Object.keys(waits.durations).length) autoReply.wait = { ...waits.durations };
    void ask({ kind: 'auto-reply' }, [], { automatic: true, autoReply }).catch(error => {
      for (const id of entries) turn.entries.delete(id);
      if (pendingAutoReply === turn && !turn.entries.size) clearAutoReply();
      parts.presentation.report(error);
    });
  }

  function automaticSpeechReady(early) {
    // Only the active microphone completion can reserve this pause. A new
    // speaker clears it, and explicit Send does not use this gate.
    const prefs = settingsState.preferences;
    const audio = recordingState.audio;
    return (pauseElapsed || (early && questionElapsed && !prefs.speakAnswers && prefs.questionFilter !== 'all')) &&
      !speakingSources.size && !audio?.computerSpeaking && !audio?.microphoneSpeaking &&
      !parts.recording.speechCompletion?.holdingReply &&
      !lifecycleState.quitting && settingsState.preferences.autoReply && recordingState.listening &&
      providersState.connected && !recordingState.audioBusy &&
      !(audio?.pendingTranscripts ?? parts.recording.pendingAudio());
  }

  async function updateNotesAfterSession() {
    const session = parts.sessions.active();
    if (lifecycleState.quitting || !settingsState.preferences.autoNotes || !providersState.connected || !newNotesTranscript(session).length) return;
    if (answersState.busy || answersState.requesting) {
      pendingNotesFor = session.id;
      return;
    }
    await ask({ kind: 'notes', newNotesOnly: true }, [], { automatic: !windowsState.win.isVisible(), keepView: true });
  }

  function sendPendingNotes() {
    if (lifecycleState.quitting || !pendingNotesFor || answersState.busy || answersState.requesting) return;
    const sessionId = pendingNotesFor;
    clearPendingNotes();
    if (sessionsState.activeId === sessionId) {
      void updateNotesAfterSession().catch(error => parts.presentation.report(error));
    }
  }

  function queueTranscript(sessionId, entryId, item) {
    if (!settingsState.preferences.autoReply || !recordingState.listening || recordingState.audioBusy ||
        sessionId !== sessionsState.activeId || !['Me', 'Computer'].includes(item.source) || item.duringVoicePlayback || !item.text.trim()) return;
    if (pendingAutoReply?.sessionId !== sessionId) pendingAutoReply = { sessionId, entries: new Set() };
    const turn = pendingAutoReply;
    turn.entries.add(entryId);
    // Include late arrivals, but keep intent analysis separate from transcription.
    turn.transcriptAt = Date.now();
    turn.semantic ||= new Map();
    const index = parts.materials.state.semanticIndex;
    if (settingsState.preferences.questionFilter !== 'all' && readyForIntent(index)) {
      // The final transcript can arrive after the silence timer has fired.
      // Bound the extra wait and discard results from superseded turns.
      turn.classifying = (turn.classifying || 0) + 1;
      let settled = false;
      const finish = result => {
        if (settled || turn !== pendingAutoReply) return;
        settled = true;
        clearTimeout(deadline);
        turn.classifying--;
        if (result) turn.semantic.set(entryId, result);
        sendAutomaticReply();
      };
      const deadline = setTimeout(finish, 180);
      void analyzeTurn(index, item.text).then(finish, () => finish());
    }
    // Older capture helpers may provide a microphone transcript without activity events.
    waitForPause(item.source);
    sendAutomaticReply();
  }

  function consumeAutomaticReply({ turn, early, entryCount, revision, signature, clauses, at }) {
    if (pendingAutoReply !== turn || turn.sessionId !== sessionsState.activeId || turn.entries.size !== entryCount ||
        revision !== speechRevision || !automaticSpeechReady(early)) return false;
    if (signature) {
      recentQuestions = recentQuestions.filter(item => Math.abs(at - item.at) < 10).slice(-9);
      recentQuestions.push({ signature, clauses, at, sessionId: turn.sessionId });
    }
    clearAutoReply();
    return true;
  }

  function clearPendingNotes() { pendingNotesFor = null; }

  return {
    clearAutoReply, resetAutoReply, onSpeech, sendAutomaticReply, queueTranscript, consumeAutomaticReply,
    updateNotesAfterSession, clearPendingNotes, hasPendingNotes: () => !!pendingNotesFor, sendPendingNotes,
  };
}

module.exports = { createAnswerFollowups };
