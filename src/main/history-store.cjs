const { Worker } = require('node:worker_threads');
const { randomUUID } = require('node:crypto');
const { storePrompts, restorePrompts, PROFILE_VERSION } = require('../conversation/prompt-profile.cjs');
const { QUICK_REPLY_PROMPTS } = require('../conversation/answer-actions.cjs');
const { finishAnswer, showAnswerSources } = require('../conversation/answer-versions.cjs');
const { restoreTranscriptLabels } = require('../conversation/transcript-window.cjs');
const { PROVIDERS } = require('../providers/catalog.cjs');
const { restorePreferences } = require('./preferences.cjs');
const { ensureAgendaIds } = require('./meeting-tracker.cjs');
const { savedCaptureSources } = require('./capture-target.cjs');
const { noteFile } = require('../conversation/note-files.cjs');

const CONVERSATION_VERSION = 2;

function upgradeConversation(session) {
  if (session.conversationVersion === CONVERSATION_VERSION) return;
  // A legacy session could have two independent threads. Only the last assistant
  // turn decides which thread gets the next message, even if a draft follows.
  if (session.transcriptThreadId) {
    for (let index = session.messages.length - 1; index >= 0; index--) {
      const message = session.messages[index];
      if (message.role !== 'assistant') continue;
      if (message.kind === 'latest') session.threadId = session.transcriptThreadId;
      break;
    }
  }
  session.conversationVersion = CONVERSATION_VERSION;
  delete session.transcriptThreadId;
}

function restoreSession(session) {
  const records = items => Array.isArray(items) && items.every(item => item && typeof item === 'object' && !Array.isArray(item));
  if (!records(session?.messages) || !records(session.transcript ?? []) || !records(session.transcriptReplies ?? [])) {
    throw new Error('Invalid saved conversation.');
  }
  session.id ??= randomUUID();
  session.transcript ??= [];
  if (session.noteFiles !== undefined) {
    if (!Array.isArray(session.noteFiles)) throw new Error('Invalid saved notes.');
    session.noteFiles = session.noteFiles.map(noteFile);
    if (session.noteFiles.includes(undefined)) throw new Error('Invalid saved notes.');
  }
  if (session.agenda && (!records(session.agenda) || session.agenda.length > 60 ||
      session.agenda.some(item => typeof item.stage !== 'string' || typeof item.text !== 'string' ||
        item.stage.length > 300 || item.text.length > 300 || typeof item.done !== 'boolean'))) {
    delete session.agenda;
  }
  if (session.agenda) ensureAgendaIds(session.agenda);
  upgradeConversation(session);
  const project = session.codexProject;
  if (project) {
    // The old voice flag was not a choice to skip confirmation for all requests.
    const folders = Array.isArray(project.folders) ? project.folders : [{ path: project.folder, identity: project.identity }];
    const valid = folders.filter(entry => typeof entry?.path === 'string' && typeof entry.identity === 'string');
    if (valid.length) session.codexProject = {
      folders: valid, withoutConfirmation: Array.isArray(project.folders) && project.withoutConfirmation === true,
    };
    else delete session.codexProject;
  }
  session.attachments ||= [];
  session.sentTranscriptKeys ||= [];
  restoreTranscriptLabels(session);
  // Restore version selection only after resolving the original thread.
  for (const messages of [session.messages, session.transcriptReplies || []]) {
    for (const [index, message] of messages.entries()) {
      if (message?.state === 'working') finishAnswer(messages, index, 'interrupted');
      else if (message?.answerVersions?.length && messages[index - 1]?.context?.knowledgeSources) {
        // Old histories retained only the newest answer's source list. Never
        // assign it to an older version that happened to be selected at exit.
        message.knowledgeSources ??= messages[index - 1].context.knowledgeSources;
        showAnswerSources(messages, index);
      }
    }
  }
}

function quickReplySlots(saved) {
  const slots = Array.isArray(saved) ? saved : [];
  return QUICK_REPLY_PROMPTS.map((_, index) => Array.isArray(slots[index]) ? slots[index] : []);
}

// Older citations copied a profile memory's title, often its entire text.
// Keep only the citation number, also in chats that will never be opened again.
function redactMemoryCitations(session) {
  let changed = false;
  function redactSources(sources) {
    if (!Array.isArray(sources)) return;
    for (const [index, source] of sources.entries()) {
      if (source?.memory && Object.keys(source).some(key => key !== 'id' && key !== 'memory')) {
        sources[index] = { id: source.id, memory: true };
        changed = true;
      }
    }
  }
  function redact(item) {
    redactSources(item?.context?.knowledgeSources);
    redactSources(item?.knowledgeSources);
    for (const version of item?.answerVersions ?? []) redactSources(version?.knowledgeSources);
  }
  redact(session.lastPreparedRequest);
  for (const message of session.messages) redact(message);
  for (const reply of session.transcriptReplies ?? []) redact(reply);
  return changed;
}

class HistoryStore {
  #loadError;
  #worker;
  #memory;
  #closed = false;
  #pending = [];
  #saved = new WeakMap();
  #revision = 0;

  constructor(directory) {
    this.directory = directory;
    if (directory === ':memory:') {
      const { HistoryDatabase } = require('./history-database.cjs');
      this.#memory = new HistoryDatabase(directory);
    }
  }

  #startWorker() {
    const worker = new Worker(require.resolve('./history-worker.cjs'), { workerData: this.directory });
    worker.on('message', ({ result, error }) => {
      const { resolve, reject } = this.#pending.shift();
      if (error) reject(Object.assign(new Error(error.message), error));
      else resolve(result);
      if (!this.#pending.length) worker.unref();
    });
    const fail = error => {
      this.#closed = true;
      for (const request of this.#pending.splice(0)) request.reject(error);
    };
    worker.on('error', fail);
    worker.on('exit', () => fail(new Error('History worker stopped.')));
    return worker;
  }

  async #request(operation, value) {
    if (this.#closed) throw new Error('History is closed.');
    if (this.#memory) return this.#memory[operation](value);
    const worker = this.#worker ??= this.#startWorker();
    // postMessage snapshots mutable application records before the next edit.
    worker.postMessage({ operation, value });
    worker.ref();
    return new Promise((resolve, reject) => this.#pending.push({ resolve, reject }));
  }

  async load(options = {}) {
    // Never replace an unreadable history with the empty startup state.
    this.#loadError = new Error('History is still loading.');
    try {
      const { saved, legacy } = await this.#request('load');
      const state = this.#restore(saved, options);
      const changed = state.sessions.filter(redactMemoryCitations);
      if (legacy) for (const session of state.sessions) delete session.pendingAudio;
      // Imported JSON is never evidence that this installation was running.
      if (!legacy && saved.recovery?.version === 1) state.recovery = saved.recovery;
      // Only a complete, validated import creates the schema. The original
      // JSON stays untouched, and a committed database always takes priority.
      if (legacy) await this.#commit(state, false);
      else {
        if (changed.length) {
          const { sessions, ...settings } = saved;
          await this.#request('write', { settings, order: sessions.map(s => s.id), changed });
        }
        this.#saved = this.#remember(state.sessions);
      }
      this.#loadError = undefined;
      return state;
    } catch (error) {
      this.#loadError = error;
      throw error;
    }
  }

  #restore(saved, { applicationAudio, systemLocale = 'en' }) {
    if (!saved || typeof saved !== 'object' || Array.isArray(saved) ||
        (Object.hasOwn(saved, 'sessions') && !Array.isArray(saved.sessions))) {
      throw new Error('Invalid saved history.');
    }
    if (saved.promptProfile != null && saved.promptProfile.version !== PROFILE_VERSION) {
      throw new Error('Unsupported prompt profile version.');
    }
    const preferences = restorePreferences(saved.preferences, systemLocale);
    const modes = restorePrompts(saved, preferences);
    const contextItems = Array.isArray(saved.contextItems) ? saved.contextItems : [];
    restoreModeContext(modes, contextItems);
    const materialProfiles = Array.isArray(saved.materialProfiles) ? saved.materialProfiles : [];
    const memoryPolicies = Array.isArray(saved.memoryPolicies)
      ? saved.memoryPolicies.filter(entry => typeof entry?.profileId === 'string' && Array.isArray(entry.excluded))
      : [];
    const pendingKnowledgeRemovals = new Set(Array.isArray(saved.pendingKnowledgeRemovals)
      ? saved.pendingKnowledgeRemovals.filter(id => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id))
      : []);

    const sessions = saved.sessions || [];
    for (const session of sessions) restoreSession(session);

    return {
      sessions, modes, contextItems, materialProfiles, pendingKnowledgeRemovals, memoryPolicies,
      activeId: saved.activeId,
      modeId: saved.modeId || 'general',
      preferences,
      selectedProvider: PROVIDERS.some(({ id }) => id === saved.selectedProvider) ? saved.selectedProvider : 'codex',
      providerSelections: saved.providerSelections || {},
      selectedModel: saved.selectedModel || '',
      selectedEffort: saved.selectedEffort || 'low',
      selectedServiceTier: saved.selectedServiceTier || 'default',
      microphone: saved.microphone || '',
      audioPid: applicationAudio ? saved.audioPid || '' : '',
      quickReplyAttachments: quickReplySlots(saved.quickReplyAttachments),
    };
  }

  // Only the active chat is normally mutable. Late audio can also change an
  // archived transcript. Mode and material-profile deletions affect many chats.
  #remember(sessions) {
    return new WeakMap(sessions.map(s => [s, { id: s.id, mode: s.modeId, profile: s.materialProfileId }]));
  }

  isSaved(session) {
    const saved = this.#saved.get(session);
    return saved && saved.id === session.id && saved.mode === session.modeId && saved.profile === session.materialProfileId;
  }

  markChanged(session) {
    this.#saved.delete(session);
    this.#revision++;
  }

  async write(state, { incremental = false } = {}) {
    if (this.#loadError) throw this.#loadError;
    return this.#commit(state, incremental);
  }

  async #commit(state, incremental) {
    const { sessions: chats = [], ...settings } = storePrompts(state);
    // Keep temporary records out of the worker and the search index even if
    // a caller accidentally includes the open incognito chat in a snapshot.
    const sessions = chats.filter(chat => !chat.incognito);
    if (sessions.length !== chats.length) {
      if (!sessions.some(chat => chat.id === settings.activeId)) settings.activeId = sessions[0]?.id;
      if (!sessions.some(chat => chat.id === settings.recovery?.sessionId)) delete settings.recovery;
    }
    if (settings.preferences) {
      const prefs = settings.preferences;
      Object.assign(prefs, savedCaptureSources(prefs));
      if (prefs.contextTarget) prefs.contextDisplays = [];
    }
    if (settings.pendingKnowledgeRemovals) settings.pendingKnowledgeRemovals = [...settings.pendingKnowledgeRemovals];
    const changed = sessions.filter(s => !incremental || s.id === state.activeId || !this.isSaved(s));
    const order = sessions.map(session => {
      session.id ??= randomUUID();
      return session.id;
    });
    const revision = ++this.#revision;
    const saved = this.#remember(sessions);
    // A concurrent save must stand on its own if this transaction rolls back.
    this.#saved = new WeakMap();
    const modified = await this.#request('write', { settings, order, changed });
    if (revision === this.#revision) this.#saved = saved;
    return modified;
  }

  prepareVectors(id, digests) {
    return this.#request('prepareVectors', { id, digests });
  }

  saveVectors(id, digests, vectors) {
    return this.#request('saveVectors', { id, digests, vectors });
  }

  nearestVectors(ids, vector) {
    return this.#request('nearestVectors', { ids, vector });
  }

  async candidates(query) {
    if (this.#loadError || (!this.#worker && !this.#memory)) return null;
    const ids = await this.#request('candidates', query);
    return ids && new Set(ids);
  }

  async close() {
    if (this.#closed) return;
    const closing = (this.#memory || this.#worker) && this.#request('close');
    this.#closed = true;
    await closing;
  }
}

function restoreModeContext(modes, contextItems) {
  // Earlier builds saved background and files inside each mode.
  function add(name, text, id = randomUUID()) {
    contextItems.push({ id, name, text, kind: 'text', chars: text.length, updatedAt: Date.now(), enabled: false });
  }
  for (const mode of modes) {
    const background = mode.context?.trim();
    if (background) add(`${mode.name} background`, background);
    for (const file of mode.files || []) add(file.name, file.text, file.id || undefined);
    mode.context = '';
    mode.files = [];
  }
}

module.exports = { HistoryStore };
