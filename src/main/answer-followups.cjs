const { performance } = require('node:perf_hooks');
const { newNotesTranscript } = require('../conversation/transcript-window.cjs');
const { analyzeTurn, repeatedQuestion, readyForIntent, warmIntent } = require('../conversation/question-intent.cjs');
const { planAutomaticReply } = require('../conversation/automatic-replies.cjs');

// Capture already waits for 900 ms of quiet before emitting speech end.
const DEFAULT_PAUSE_MS = 1100;
const MIN_PAUSE_MS = 850;
const MAX_PAUSE_MS = 1800;

function createAnswerFollowups(parts, ask) {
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
  let autoReplyTimer, pendingAutoReply, pendingNotesFor;
  let pauseElapsed = false;
  let speechRevision = 0;
  let recentQuestions = [];

  function cancelPause() {
    clearTimeout(autoReplyTimer);
    autoReplyTimer = null;
    pauseElapsed = false;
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

  function waitForPause(source) {
    if (autoReplyTimer || pauseElapsed || speakingSources.size) return;
    autoReplyTimer = setTimeout(() => {
      autoReplyTimer = null;
      pauseElapsed = true;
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
        const target = Math.max(MIN_PAUSE_MS, Math.min(MAX_PAUSE_MS, gap * 2 + 450));
        pauseBySource.set(source, Math.round(pause * 0.55 + target * 0.45));
      }
      if (settingsState.preferences.autoReply && settingsState.preferences.questionFilter !== 'all') {
        void warmIntent(parts.materials.state.semanticIndex);
      }
      speakingSources.add(source);
      lastPause.delete(source);
      speechRevision++;
      cancelPause();
      if (source === 'Computer') parts.answers.stopAnswerVoice();
      return;
    }
    if (!speakingSources.delete(source) && lastPause.has(source)) return;
    lastPause.set(source, now);
    if (recordingState.listening && settingsState.preferences.autoReply) waitForPause(source);
  }

  function sendAutomaticReply() {
    if (!pendingAutoReply || answersState.busy || answersState.requesting || attachmentsState.capturing || !automaticSpeechReady()) return;
    const turn = pendingAutoReply;
    if (turn.classifying) return;
    const session = parts.sessions.active();
    if (session?.id !== turn.sessionId) {
      clearAutoReply();
      return;
    }
    const sent = new Set(session.sentTranscriptKeys);
    const entries = new Set([...turn.entries].filter(id => !sent.has(id)));
    const plan = entries.size && planAutomaticReply(session, entries, settingsState.preferences, parts.settings.currentMode().id, turn.semantic);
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
    const autoReply = { turn, end: plan.end, question: plan.question, confidence: plan.confidence, signature: plan.signature, clauses: plan.clauses, at: plan.at, entryCount: turn.entries.size, revision: speechRevision };
    void ask({ kind: 'auto-reply' }, [], { automatic: true, autoReply }).catch(error => {
      for (const id of entries) turn.entries.delete(id);
      if (pendingAutoReply === turn && !turn.entries.size) clearAutoReply();
      parts.presentation.report(error);
    });
  }

  function automaticSpeechReady() {
    // Only the active microphone completion can reserve this pause. A new
    // speaker clears it, and explicit Send does not use this gate.
    return pauseElapsed && !speakingSources.size && !parts.recording.speechCompletion?.holdingReply &&
      !lifecycleState.quitting && settingsState.preferences.autoReply && recordingState.listening &&
      providersState.connected && !recordingState.audioBusy && !parts.recording.pendingAudio();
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

  function consumeAutomaticReply({ turn, entryCount, revision, signature, clauses, at }) {
    if (pendingAutoReply !== turn || turn.sessionId !== sessionsState.activeId || turn.entries.size !== entryCount ||
        revision !== speechRevision || !automaticSpeechReady()) return false;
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
