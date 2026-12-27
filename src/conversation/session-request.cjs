const { prompt: template, manifest } = require('../prompts/registry.cjs');
const { UiError } = require('../shared/errors.cjs');
const { linkedChatProvider, routeRequest, routeState } = require('../providers/chat-routing.cjs');
const { isDirectProvider } = require('../providers/catalog.cjs');
const { ACTIONS } = require('./answer-actions.cjs');
const { historyMessage } = require('./answer-versions.cjs');
const { buildInstructions, buildRequest, instructionFileNames } = require('./prompts.cjs');
const { responseLanguage } = require('./mode-presets.cjs');
const { modeActions } = require('./mode-actions.cjs');
const { selectedAnswer } = require('./answer-versions.cjs');
const { transcriptKey } = require('./transcript-window.cjs');
const { selectTranscriptGroup } = require('./transcript-groups.cjs');

const ATTACHED_TEXT_LIMIT = 200000;
const WITHOUT_ATTACHMENTS = new Set(['latest', 'auto-reply', 'notes', 'recap', 'email']);

function sessionFiles(session, request, quickReplies) {
  if (request?.fromAnswer || WITHOUT_ATTACHMENTS.has(request?.kind)) return [];
  const index = request?.quickReplyIndex;
  const shortcutFiles = request?.kind === 'quick-reply' && Number.isInteger(index) ? quickReplies[index] || [] : [];
  return [...(session.attachments || []), ...shortcutFiles];
}

function transcriptEntryIndex(session, key) {
  const index = session.transcript.findIndex(entry => transcriptKey(entry) === key);
  if (index < 0) throw new UiError('This transcript entry is no longer available.');
  return index;
}

function selectSessionEntry(session, request) {
  const transcriptGroup = selectTranscriptGroup(session, request);
  if (transcriptGroup) return { transcriptEntry: transcriptGroup.lastKey, transcriptGroup };
  if (typeof request.transcriptEntry === 'string') {
    transcriptEntryIndex(session, request.transcriptEntry);
    return { transcriptEntry: request.transcriptEntry };
  }
  if (!Number.isInteger(request.transcriptIndex)) return {};
  const entry = session.transcript[request.transcriptIndex];
  if (!entry || request.transcriptIndex < 0) throw new UiError('This transcript entry is no longer available.');
  return { transcriptEntry: transcriptKey(entry) };
}

// Historical requests have a display label with transcript offsets instead of a separate input flag.
function hasTypedMessage({ hasUserText, transcriptLabel, label, labelKey, context }) {
  return hasUserText ?? (!labelKey && !context.screenTranscription &&
    (transcriptLabel ? transcriptLabel.offset > 0 : Boolean(label?.trim())));
}

function savedSessionRequest(message, answer) {
  if (message?.role !== 'user' || message.transcriptQuote) return;
  const { text, labelKey, transcriptLabel, images = [], knowledgeQuery } = message;
  const { knowledgeSources: _sources, ...context } = message.context || {};
  const kind = Object.hasOwn(ACTIONS, answer.kind) ? answer.kind : 'assist';
  const fallbackPrompt = labelKey ? ACTIONS[kind].prompt : text || '';
  return {
    kind, label: text, labelKey, transcriptLabel, prompt: message.prompt ?? fallbackPrompt, context, images, knowledgeQuery,
    transcriptKeys: [], transcriptEntry: answer.transcriptEntry,
  };
}

// A normal retry appends historical questions. A clarification always
// creates a version of the chosen answer, keeping the whole chat as context.
function retryForSession(session, requestedIndex, { clarification, provider } = {}) {
  const { messages, lastPreparedRequest } = session;
  const last = messages.findLastIndex(item => !item.transcriptQuote);
  const index = requestedIndex ?? last;
  const answer = messages[index];
  if (answer?.role !== 'assistant' || answer.live) return;
  const question = messages[index - 1];
  const replace = index === last;
  const saved = (replace && lastPreparedRequest) || savedSessionRequest(question, answer);
  if (!saved) return;

  const images = saved.images ?? question?.images ?? [];
  const inlineImage = images.length ? undefined : question?.image;
  if (!inlineImage && !images.length && !saved.prompt?.trim()) {
    throw new UiError('The original request is no longer available.');
  }
  if (clarification) {
    const selected = selectedAnswer(answer);
    // The provider already has the most recent completed turn. Identify an
    // earlier turn or version explicitly, including its original attachments.
    const lastDelivered = session.providerState?.[provider]?.lastAnswerIndex ?? last;
    const quote = !replace || index !== lastDelivered || selected !== answer || selected.state !== 'completed' || inlineImage;
    const prompt = quote ? [
      template('system/chat-history'),
      JSON.stringify([{ role: 'user', text: saved.prompt }, { role: 'assistant', text: selected.text }]),
      '', 'Current user message:', clarification,
    ].join('\n') : clarification;
    return {
      retry: { ...saved, prompt, images: quote ? images : [], historyEnd: messages.length, fromHistory: true },
      retryIndex: index, inlineImage,
    };
  }
  const retry = {
    ...saved, images,
    historyEnd: replace ? saved.historyEnd ?? index - 1 : messages.length,
    fromHistory: !replace || saved.fromHistory,
  };
  // Older Plain turns persisted an empty query. Recover only the original
  // question or quoted speech, never a generated action label or prompt.
  if (!retry.knowledgeQuery && !retry.labelKey) {
    const { label = '', transcriptLabel: quote } = retry;
    const typed = quote ? label.slice(0, quote.offset).trim() : label.trim();
    retry.knowledgeQuery = typed.slice(0, retry.context?.screenTranscription ? 2400 : 4000) ||
      quote?.lines?.at(-1)?.text?.trim().slice(-1600) || '';
  }
  return { retry, retryIndex: replace ? index : -1, inlineImage };
}

function needsScreen(kind, request, session, enabled, capable) {
  if (kind === 'screen' || kind === 'screen-transcript') {
    if (capable) return true;
    throw new Error('Choose a model that accepts images or send the question without the image.');
  }
  if (kind !== 'assist' || request.fromAnswer || !enabled || !capable || request.screenText) return false;
  return Boolean((request.text || '').trim() && !session.attachments?.length);
}

function prepareSessionRequest({
  session, request, kind, mode, modeDefaultName, preferences, context, linkedProvider, retry,
  transcriptEntry, transcriptGroup, quickReplies, transcribedImages, autoReplyEnd, leadInTokens,
}) {
  if (retry) {
    if (linkedProvider && linkedProvider !== 'codex' && retry.instructions !== undefined) return retry;
    return {
      ...retry,
      instructions: buildInstructions(mode, preferences, context),
      context: {
        ...retry.context, mode: mode.name, modeDefaultName, smart: !!preferences.smart,
        files: instructionFileNames(mode, context),
      },
    };
  }

  const files = sessionFiles(session, request, quickReplies);
  const images = request.screenText ? [] : files.filter(item => item.kind !== 'document');
  const documents = files.filter(item => item.kind === 'document' || (!request.screenText && item.text));
  if (documents.reduce((total, file) => total + file.text.length, 0) > ATTACHED_TEXT_LIMIT) {
    throw new Error('Documents in one message are limited to 200,000 characters.');
  }

  const firstKey = transcriptGroup?.firstKey ?? transcriptEntry;
  const transcriptIndex = firstKey === undefined ? undefined : transcriptEntryIndex(session, firstKey);
  const built = buildRequest({ ...request, kind, session, mode, preferences, context, documents, transcriptIndex,
    transcriptGroup, autoReplyEnd, leadInTokens, hasImage: images.length > 0 });
  const defaultQuestions = kind === 'quick-reply' && manifest.quickReplies[request.quickReplyIndex] === 'actions/followup' &&
    modeActions(mode, preferences)[request.quickReplyIndex]?.choices;
  if (kind === 'followup' || defaultQuestions) built.prompt += '\n\n' + template('system/choices');
  if (!built.prompt.trim() && !images.length) {
    throw new Error('Type a message, attach files or use Listen to add new speech.');
  }
  const language = responseLanguage(preferences);
  const prompt = linkedProvider && mode.id === 'plain' && language !== 'Auto'
    ? [built.prompt, template('system/response-language', 'en', { language })].filter(Boolean).join('\n\n')
    : built.prompt;
  return {
    ...built, kind, prompt, hasUserText: Boolean(String(request.text ?? '').trim()), context: { ...built.context, modeDefaultName },
    images: images.map(({ text, ...image }) => ({ ...image, ...(text && { hasOcrText: true }) })),
    documentIds: documents.filter(item => item.kind === 'document').map(item => item.id),
    transcribedImages, historyEnd: session.messages.length,
    ...(transcriptEntry === undefined ? {} : { transcriptEntry }),
  };
}

function retainedHistory(session, provider) {
  const { through, replay } = routeState(session, provider);
  const history = [];
  // The delivery cursor can advance past failed sends on the next successful turn.
  for (let i = replay?.through ?? 0; i < through && i < session.messages.length; i++) {
    const message = historyMessage(session.messages, i, { keepPartialLive: true });
    if (message) history.push(message);
  }
  return { history, replayTokens: replay?.tokens };
}

function routeSessionRequest(session, provider, prepared, { acceptsImages, excerpts, codePrompt }) {
  const knowledgeSources = excerpts.map(({ name, number, memory }, index) => memory
    ? { id: index + 1, memory: true }
    : { id: index + 1, name, number });
  const knowledgePrompt = excerpts.length
    ? template('system/knowledge') + '\n'
      + JSON.stringify(excerpts.map(({ name, text }, index) => ({ sourceId: index + 1, name, text })))
      + '\n\nCurrent user message:\n'
    : '';
  const routed = routeRequest(session, provider, {
    ...prepared, images: acceptsImages ? prepared.images : [], prompt: codePrompt + knowledgePrompt + prepared.prompt,
  }, { acceptsImages });
  const retained = isDirectProvider(provider) ? { history:routed.history }
    : routed.threadId && !linkedChatProvider(session)
      ? retainedHistory(session, provider)
      : { history:[] };
  const context = excerpts.length ? { ...prepared.context, knowledgeSources } : prepared.context;
  return { routed, ...retained, context };
}

module.exports = { ATTACHED_TEXT_LIMIT, retryForSession, needsScreen, prepareSessionRequest, routeSessionRequest, savedSessionRequest, selectSessionEntry, sessionFiles, hasTypedMessage };
