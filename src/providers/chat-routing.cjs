const { historyMessage } = require('../conversation/answer-versions.cjs');
const { shareHistoryCount } = require('../conversation/context-budget.cjs');
const { prompt: template } = require('../prompts/registry.cjs');
const { isDirectProvider } = require('./catalog.cjs');
const { imageInput } = require('./image-attachment.cjs');

// Earlier records can have several targets. Keep the historical precedence.
const links = [
  { provider: 'codex', key: 'codexTarget', flag: 'existingCodexChat' },
  { provider: 'claude', key: 'claudeTarget', flag: 'existingClaudeChat' },
  { provider: 'antigravity', key: 'antigravityTarget', flag: 'existingAntigravityChat' },
];
const linkFor = session => session?.incognito ? undefined : links.find(link => session?.[link.key]);
const linkedChatProvider = session => linkFor(session)?.provider;

function chatProvider(session) {
  const target = linkFor(session);
  if (target) return target.provider;
  const direct = session?.apiSelection?.provider;
  if (session?.answerProvider === 'antigravity') return session.answerProvider;
  return isDirectProvider(direct) ? direct : undefined;
}

function routeState(session, provider) {
  // A temporary provider thread ends after each turn. Rebuild context from
  // the in-memory messages even if a stale thread or cursor was supplied.
  if (session.incognito) return { threadId: null, through: 0 };
  const states = session.providerState || (session.providerState = {});
  const legacy = session.threadId;
  if (legacy && !states.codex) {
    states.codex = { threadId: legacy, through: session.messages.length };
  }
  if (!states[provider]) states[provider] = { threadId: null, through: 0 };
  return states[provider];
}

function routeRequest(session, provider, prepared, { acceptsImages = true } = {}) {
  const link = linkFor(session);
  if (!link) {
    const request = isDirectProvider(provider)
      ? directRequest(session, prepared, acceptsImages)
      : managedRequest(session, provider, prepared, acceptsImages);
    if (session.incognito) Object.assign(request, { incognito: true, ephemeral: true });
    return request;
  }
  const { id, cwd } = session[link.key];
  const request = { threadId: id, [link.flag]: true };
  if (link.provider !== 'codex') request.threadCwd = cwd;
  else if (session.codexModeSelected) request.codexModeSelected = true;
  request.text = prepared.prompt;
  request.images = prepared.images.map(imageInput);
  return request;
}

function conversationHistory(session, prepared, acceptsImages, from = 0, keepPartialLive = false) {
  const history = [];
  const messages = session.messages.slice(from, prepared.historyEnd ?? session.messages.length);
  for (let i = 0; i < messages.length; i++) {
    const message = historyMessage(messages, i, { keepPartialLive });
    if (!message) continue;
    const text = message.prompt || message.text || '';
    const images = acceptsImages && message.role === 'user' ? (message.images || []).map(imageInput) : [];
    if (text || images.length) {
      const entry = { role: message.role, text, images };
      shareHistoryCount(message, entry);
      history.push(entry);
    }
  }
  return history;
}

function directRequest(session, prepared, acceptsImages) {
  return { text: prepared.prompt, images: prepared.images.map(imageInput), history: conversationHistory(session, prepared, acceptsImages) };
}

function withHistory(request, history) {
  if (request.history) return { ...request, history };
  if (!history.length) return request;
  const images = [];
  // Number only the images that survive the final selection, before the new uploads.
  const quoted = history.map(entry => {
    const turn = { role: entry.role, text: entry.text };
    if (entry.images?.length) turn.images = entry.images.map(image => images.push(image));
    return turn;
  });
  const text = [template('system/chat-history'), JSON.stringify(quoted), '', 'Current user message:', request.text].join('\n');
  return { ...request, text, images: images.concat(request.images) };
}

function managedRequest(session, provider, prepared, acceptsImages) {
  const { threadId, through } = routeState(session, provider);
  const history = conversationHistory(session, prepared, acceptsImages, through, true);
  return withHistory({ threadId, text: prepared.prompt, images: prepared.images.map(imageInput) }, history);
}

module.exports = { linkedChatProvider, chatProvider, routeState, routeRequest, conversationHistory, withHistory };
