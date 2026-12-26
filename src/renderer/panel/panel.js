const $ = id => document.getElementById(id);
const { resolveLocale, renderMessage, translator, localizeDocument, modeName, transcriptSpeaker, transcriptLine, renderModelDownload, formatShortcut, reasoningEffortLabel } = ArtemioI18n;
let locale = 'en', t = translator(locale);
const { bindActions, escapeHtml, labelButton, setOptions, setPressed } = window.ArtemioControls;
const applyAppearance = window.createArtemioAppearance();
const question = $('question');
const panelText = text => text || '';
const escape = value => escapeHtml(panelText(value));
const updateOptions = (select, entries, value) => setOptions(select, entries, value, panelText);
let state, currentView = 'chat', transcriptKey = '', importingFiles = false;
let currentTranscriptEntry;
const expandedTranscriptReplies = new Set();
const explanationDialog = $('transcript-explanation');
let explanationEntry, pendingExplanation;

function saveDraft() {
  const session = state?.session;
  window.artemio.saveDraft?.(session?.id ? { sessionId: session.id, text: question.value } : question.value);
}

function markdown(text, working = false) {
  let codeIndex = 0;
  return DOMPurify.sanitize(marked.parse(text || '', {
    diagramLocale: locale, diagramWorking: working,
    walkTokens(token) { if (token.type === 'code') token.artemioCodeIndex = codeIndex++; },
  }), { FORBID_TAGS: ['img', 'iframe', 'style', 'form', 'input'] });
}
// Freeze complete blocks and only reparse the open suffix. Final state always
// runs the full renderer to resolve cross-block references, lists and controls.
const streamBlocks = new WeakMap();
function renderStream(body, text, identity) {
  let live = streamBlocks.get(body);
  if (!live || live.identity !== identity || live.locale !== locale || live.offset > text.length || live.tail.parentNode !== body) {
    const tail = document.createElement('div');
    tail.className = 'stream-tail';
    body.replaceChildren(tail);
    live = { identity, locale, tail, offset: 0 };
    streamBlocks.set(body, live);
  }
  let rest = text.slice(live.offset);
  let split = 0;
  // A blank line can be part of a list, a quote, or an unfinished fence.
  // Freeze only complete top-level tokens followed by another real block.
  // Raw token lengths need to agree with the stream before advancing offset.
  if (/\n[ \t]*\n/.test(rest) && !rest.includes('\r') && !/^ {0,3}\$\$/m.test(rest)) {
    const tokens = marked.lexer(rest);
    const open = tokens.findLastIndex(token => token.type !== 'space');
    for (let i = 0; i < open; i++) {
      if (!rest.startsWith(tokens[i].raw, split)) break;
      split += tokens[i].raw.length;
    }
  }
  const { tail } = live;
  if (split) {
    const stable = document.createElement('div');
    stable.innerHTML = markdown(rest.slice(0, split), true);
    window.renderArtemioMath?.(stable);
    tail.before(...stable.childNodes);
    live.offset += split;
    rest = rest.slice(split);
  }
  tail.innerHTML = rest ? markdown(rest, true) : '';
}

async function act(name, value) {
  if (name === 'dismiss-error') renderProblem('');
  try { return await window.artemio.action(name, value); }
  catch {
    const error = 'Could not reach Artёmio. Try again.';
    renderProblem(t(error));
    return { ok: false, error: t(error) };
  }
}

const chatSearch = window.createArtemioChatSearch({ $, t: (key, values) => t(key, values) });
const connectionInfo = window.createArtemioConnectionInfo({
  $, act, t: (key, values) => t(key, values), providerName, openSettings: () => act('open-dashboard', 'account'),
});
const teleprompter = window.createArtemioTeleprompter({ $, act, t: (key, values) => t(key, values), getState: () => state });
const imagePreview = window.createArtemioImagePreview({ $, act, imageName, isCompact: () => !!state?.compact });
const quickSettings = window.createArtemioQuickSettings({ $, act, t: (key, values) => t(key, values), updateOptions, getState: () => state });
const meetingTracker = window.createArtemioMeetingTracker({ $, act, t: key => t(key), showEntry: showTranscriptEntry });
const audioCheck = window.createArtemioAudioCheckView({ $, act, t: (key, values) => t(key, values), getState: () => state });
const recordingView = window.createArtemioRecordingView({
  $, t: (key, values) => t(key, values), getLocale: () => locale, getState: () => state,
});
const assistantWave = window.createArtemioWave({ $ });
const liveView = window.createArtemioLive({
  $, act, t: key => t(key), getState: () => state, onLevel: assistantWave.onLevel, report: renderProblem,
  onStart(resuming) { quickSettings.close(false); closeFileMentions(); if (!resuming) showChat(); },
});
const chatVisible = () => currentView === 'chat' || currentView === 'split';
const chatViewport = window.createArtemioChatViewport({
  $, isCompact: () => !!state?.compact, isCurrentView: chatVisible,
  hasSession: () => !!state, ensureChatView: showChat, expand: expandPanel,
});

function renderProblem(value) {
  $('error').hidden = !value;
  $('error').querySelector('span').textContent = value || '';
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch { renderProblem(t('Could not copy to the clipboard. Try again.')); return false; }
}
function providerName(id) {
  return t(state?.providers?.find(provider => provider.id === id)?.name || ({ codex: 'Codex', claude: 'Claude Code' })[id] || id || 'Codex');
}
function showChat() {
  if (!chatVisible()) showView('chat');
}

let restoringWorkspace = false;
let workspaceTimer;
function saveWorkspace() {
  if (!state?.session || state.session.incognito || restoringWorkspace || currentView === 'tracker') return;
  window.artemio.saveWorkspace?.({
    page: currentView, top: $('content').scrollTop, transcriptTop: $('transcript').scrollTop,
    zen: document.body.classList.contains('zen'), notes: $('transcript').classList.contains('notes-expanded'),
    restoreSplit, script: teleprompter.readingPosition(),
  });
}
function saveReadingPosition() {
  if (!window.artemio.saveWorkspace || workspaceTimer) return;
  workspaceTimer = setTimeout(() => { workspaceTimer = undefined; saveWorkspace(); }, 100);
}
for (const id of ['content', 'transcript', 'prompter-text', 'prompter-input']) $(id).addEventListener('scroll', saveReadingPosition);
$('teleprompter').addEventListener('click', saveReadingPosition);
$('prompter-speed').addEventListener('input', saveReadingPosition);

function restoreWorkspace(view) {
  if (!state?.session || !['chat', 'transcript', 'split'].includes(view.page)) return;
  restoringWorkspace = true;
  try {
    restoreSplit = !!view.restoreSplit;
    showView(view.page);
    setNotesExpanded(!!view.notes);
    setFocusMode(!state.mini && !state.compact && !!view.zen);
    // The initial message render normally moves to the newest answer.
    chatViewport.cancelFollow();
    $('content').scrollTop = view.top;
    $('transcript').scrollTop = view.transcriptTop;
    teleprompter.restorePosition(view.script);
    chatViewport.updateMessageScroll();
  } finally { restoringWorkspace = false; }
}

function updateChatActions(s) {
  if (!chatVisible()) return;
  const disabled = !!(s.busy || s.requesting || s.capturing || !s.connected || s.live);
  for (const button of $('messages').querySelectorAll('.response-choices > button, .code-action, .code-explain')) {
    if (button.disabled !== disabled) button.disabled = disabled;
  }
}

// Chat and tracker share the main scroller. The transcript scrolls independently.
const readingPositions = new Map();
function showView(view, resume = false) {
  const name = view === 'notes' ? 'transcript' : view;
  const content = $('content');
  if (name !== currentView) {
    readingPositions.set(currentView, currentView === 'transcript' ? $('transcript').scrollTop : content.scrollTop);
  } else if (resume) {
    // Switching tabs resumes reading. Selecting the active chat again jumps to the latest reply.
    if (chatVisible()) chatViewport.followLatestMessage();
    return;
  }
  const split = name === 'split';
  const showMessages = name === 'chat' || split;
  const transcriptVisible = name === 'transcript' || split;
  const wasReadingSession = currentView === 'transcript' || currentView === 'tracker';
  if (!transcriptVisible && explanationDialog.open) explanationDialog.close();
  if (!showMessages) {
    chatSearch.close();
    chatMessages.closePopup();
  }
  const saved = resume ? readingPositions.get(name) : undefined;
  const revealTranscript = currentView === 'chat' && split;
  currentView = name;
  changeClickRegion(false);
  $('panel-conversation').classList.toggle('split', split);
  content.hidden = name === 'transcript';
  $('chat').hidden = !showMessages;
  $('tracker').hidden = name !== 'tracker';
  content.setAttribute('aria-labelledby', name === 'tracker' ? 'show-tracker' : 'show-chat');
  $('transcript').hidden = !transcriptVisible;
  if (split) setNotesExpanded(false);
  if (name === 'transcript') $('transcript').scrollTop = saved ?? 0;
  if (name === 'tracker') content.scrollTop = saved ?? 0;
  if (revealTranscript) $('transcript').scrollTop = $('transcript').scrollHeight;
  if (state) {
    renderQuickActions(state);
    updateChatActions(state);
    assistantWave.render(state);
    projectFolders.render(state, currentView);
    teleprompter.render(state, currentView);
  }
  for (const tab of document.querySelectorAll('[data-view]')) {
    const pressed = currentView === tab.dataset.view;
    tab.classList.toggle('selected', pressed);
    tab.setAttribute('aria-pressed', String(pressed));
  }
  imagePreview.close(false);
  codeBlocks.close();
  if (showMessages && saved !== undefined) {
    chatViewport.cancelFollow();
    content.scrollTop = saved;
  }
  if (showMessages && wasReadingSession && saved === undefined) chatViewport.followLatestMessage();
  else {
    chatViewport.updateMessageScroll();
    chatViewport.renderAnswerNav();
  }
  if (view === 'notes') $('session-notes-title').scrollIntoView?.({ block: 'nearest' });
  saveWorkspace();
}
function setFocusMode(enabled) {
  const changed = document.body.classList.contains('zen') !== enabled;
  document.body.classList.toggle('zen', enabled);
  const button = $('zen-toggle');
  button.setAttribute('aria-pressed', String(enabled));
  labelButton(button, t(enabled ? 'Exit focus mode' : 'Focus mode'));
  if (changed) saveWorkspace();
}
$('zen-toggle').onclick = () => setFocusMode(!document.body.classList.contains('zen'));
const miniLabel = mini => mini ? 'Return to full panel' : 'Open widget';
let restoreSplit = false;
function renderMini(s, provider, target) {
  const mini = !!s.mini;
  const toggle = $('mini-toggle');
  labelButton(toggle, t(miniLabel(mini)));
  setPressed(toggle, mini, $('mini-enter'), $('mini-exit'));
  if (mini !== document.body.classList.contains('mini')) {
    document.body.classList.toggle('mini', mini);
    quickSettings.close();
    if (mini) {
      restoreSplit = currentView === 'split';
      if (restoreSplit) showView('chat');
    } else if (restoreSplit) showView('split');
  }
  if (!mini) return;

  $('mini-heading').querySelector('strong').textContent = s.session.incognito ? t('Incognito') : 'Artёmio';
  $('mini-private').toggleAttribute('hidden', !s.preferences.contentProtection);
  const status = $('mini-status');
  const destination = [provider, target?.title || (s.selectedModel && $('model-label').textContent)].filter(Boolean).join(' · ');
  const activity = s.live ? 'GPT Live' : s.audioBusy ? t('Starting…')
    : s.listening ? t('Listening…') : s.sessionRunning ? t('Recording paused') : '';
  const text = activity || $('answer-progress').textContent || (s.connected ? destination : s.status);
  if (text !== status.textContent) status.textContent = text;
  status.classList.toggle('recording', !!(s.listening || s.live));
  status.classList.toggle('offline', !s.connected);
  $('mini-heading').title = [destination, s.status, activity, s.preferences.contentProtection && t('Privacy mode')].filter(Boolean).join('\n');
}
$('mini-toggle').onclick = () => act('mini', !state?.mini);

const resizeGrip = $('widget-resize');
resizeGrip.onpointerdown = event => {
  if (event.button !== 0 || !event.isPrimary) return;
  event.preventDefault();
  resizeGrip.setPointerCapture(event.pointerId);
  const start = { x: event.screenX, y: event.screenY, width: innerWidth, height: innerHeight };
  let frame;
  resizeGrip.onpointermove = move => {
    if (move.pointerId !== event.pointerId) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => act('resize-widget', {
      drag: event.timeStamp,
      width: Math.round(start.width + move.screenX - start.x),
      height: Math.round(start.height + move.screenY - start.y),
    }));
  };
  resizeGrip.onlostpointercapture = () => { resizeGrip.onpointermove = null; };
};
resizeGrip.onclick = event => {
  if (event.detail === 0 || event.detail === 2) void act('resize-widget', 'reset');
};
resizeGrip.onkeydown = event => {
  const step = event.shiftKey ? 1 : 10;
  const dx = (event.key === 'ArrowRight') - (event.key === 'ArrowLeft');
  const dy = (event.key === 'ArrowDown') - (event.key === 'ArrowUp');
  if ((!dx && !dy) || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  event.stopPropagation();
  void act('resize-widget', { width: innerWidth + dx * step, height: innerHeight + dy * step });
};
const projectFolders = window.createArtemioProjectFolders({
  $, act, t: (key, values) => t(key, values), getState: () => state,
});
const macShortcutModifiers = { ctrl: '⌃', option: '⌥', shift: '⇧', cmd: '⌘' };
function setShortcutBadge(id, shortcut) {
  const badge = $(id);
  const label = formatShortcut(shortcut, state);
  badge.hidden = !label;
  badge.textContent = label;
  if (!label || state.windows || state.linux) return;

  const parts = label.split('+');
  const key = parts.pop();
  const names = parts.map(part => part.toLowerCase());
  if (!key || names.some(name => !Object.hasOwn(macShortcutModifiers, name))) return;

  const modifiers = Object.entries(macShortcutModifiers)
    .filter(([name]) => names.includes(name))
    .map(([, symbol]) => symbol)
    .join('');
  const keyLabel = key.toLowerCase() === 'enter' ? '↩' : key;
  badge.textContent = modifiers + keyLabel;
}
const quickBar = $('quick-actions');
const previousActions = $('quick-previous');
const nextActions = $('quick-next');

function updateQuickScroll() {
  if (quickBar.hidden) return;
  // Measure against the full strip so showing the arrows can't cause overflow by itself.
  $('quick-scroll').hidden = quickBar.scrollWidth <= quickBar.parentElement.clientWidth;
  previousActions.disabled = quickBar.scrollLeft < 1;
  nextActions.disabled = quickBar.scrollLeft + quickBar.clientWidth >= quickBar.scrollWidth - 1;
}

const quickResize = typeof ResizeObserver === 'function' && new ResizeObserver(updateQuickScroll);
if (quickResize) quickResize.observe(quickBar);
quickBar.addEventListener('scroll', updateQuickScroll);
function scrollActions(direction) {
  // Prefer one button of overlap, but keep moving even in the shortest layout.
  const overlap = Math.max(...Array.from(quickBar.children, button => button.offsetWidth));
  quickBar.scrollBy({ left: direction * Math.max(quickBar.clientWidth * .7, quickBar.clientWidth - overlap) });
}
previousActions.onclick = () => scrollActions(-1);
nextActions.onclick = () => scrollActions(1);
quickBar.onkeydown = event => {
  if (event.isComposing || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
  const target = {
    ArrowLeft: event.target.previousElementSibling, ArrowRight: event.target.nextElementSibling,
    Home: quickBar.firstElementChild, End: quickBar.lastElementChild,
  }[event.key];
  if (!target || target.disabled) return;
  event.preventDefault();
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
};

function renderQuickActions(s) {
  const bar = quickBar;
  bar.hidden = !chatVisible() || s.compact || !!s.live ||
    !(s.sessionRunning || s.session?.messages?.length) || !s.quickReplyDefaults?.length;
  if (bar.hidden) return;
  const disabled = !s.connected || s.busy || s.requesting || s.capturing || s.audioBusy;
  s.quickReplyDefaults.forEach((defaultPrompt, index) => {
    let button = bar.children[index];
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.dataset.quickReply = String(index);
      const badge = document.createElement('kbd');
      badge.id = 'action-key-' + index;
      button.append(document.createElement('span'), badge);
      button.onclick = () => {
        if (!button.disabled) return act('quick-reply', index);
      };
      bar.appendChild(button);
      if (quickResize) quickResize.observe(button);
    }
    const mode = s.modes?.find(mode => mode.id === s.modeId);
    const local = mode?.quickActions?.[index];
    const custom = local?.prompt || s.preferences.quickReplies?.[index]?.trim();
    const label = local?.label || window.ArtemioControls.quickActionLabel(t, index, custom, s.modeActions?.[index]);
    const files = s.quickReplyAttachments?.[index] || [];
    button.disabled = !!disabled;
    button.firstElementChild.textContent = label + (files.length ? ' +' + files.length : '');
    button.title = [custom || s.modeActions?.[index]?.prompt || defaultPrompt, ...files.map(file => file.name)].join('\n');
    setShortcutBadge('action-key-' + index, s.preferences.shortcuts?.['quickReply' + (index + 1)]);
  });
}

function renderReplyPace(s) {
  const button = $('reply-pace-toggle');
  const pace = s.preferences.replyPace || 'off';
  const label = pace === 'auto' ? 'Brief answers · Auto' : pace === 'always' ? 'Brief answers · Always' : 'Brief answers · Off';
  button.dataset.pace = pace;
  button.querySelector('span').hidden = pace !== 'auto';
  button.classList.toggle('brief', s.busy ? !!s.briefReplyActive : pace === 'always');
  button.classList.toggle('waiting', !!s.canRestartBriefly);
  if (s.briefReplyActive && pace === 'off') return labelButton(button, t('Brief answer for this message only'));
  const status = s.briefReplyActive ? 'Answering briefly' : s.canRestartBriefly ? 'Stop and retry with a brief answer' : '';
  labelButton(button, status ? t(label) + ' · ' + t(status) : t(label));
}
function renderPrivacyToggle(enabled) {
  const button = $('privacy-toggle');
  const label = t(enabled ? 'Privacy mode is on · Turn off' : 'Privacy mode is off · Turn on');
  labelButton(button, label);
  button.classList.toggle('active', enabled);
  setPressed(button, enabled, $('privacy-eye'), $('privacy-incognito'));
}
function renderProviderControls(s, provider, target) {
  const chooser = $('provider-toggle');
  const destination = $('chat-destination');
  const address = s.apiConnection?.baseURL;
  const describe = key => [t(key, { provider }), address].filter(Boolean).join(' · ');
  $('mode-toggle').hidden = !s.supportsModes;
  $('provider-label').textContent = provider;
  chooser.hidden = !!target;
  chooser.disabled = s.busy || s.requesting || s.connecting;
  chooser.title = describe('Route answers to {provider} · Choose provider');
  chooser.setAttribute('aria-label', describe('Answer provider: {provider}. Choose provider'));

  destination.hidden = !target;
  if (!target) return;
  const { title } = target;
  destination.firstElementChild.textContent = provider + ' · ' + title;
  destination.title = t('Sending to {provider}: {title}', { provider, title });
  const chooseChat = t('Choose {provider} chat…', { provider });
  destination.setAttribute('aria-label', destination.title + ' · ' + chooseChat);
}

function renderModel(s, provider, target) {
  const { models, selectedModel, selectedEffort, selectedServiceTier, apiConnection } = s;
  const current = models.find(entry => entry.model === selectedModel);
  const title = current?.displayName || selectedModel;
  $('model-label').textContent = title || t('Model');
  const sections = [t('Choose model'), title || (target ? t('Use {provider} chat settings', { provider }) : t('No models loaded'))];
  if (!apiConnection) {
    const option = s.reasoningEfforts.find(entry => entry.reasoningEffort === selectedEffort);
    if (option) sections.push(reasoningEffortLabel(t, option));
    else if (selectedEffort !== 'default') sections.push(t(selectedEffort));
    if (current) {
      const tier = current.serviceTiers?.find(entry => entry.id === selectedServiceTier);
      sections.push(t(tier?.name || 'Standard'));
    }
  }
  const toggle = $('model-toggle');
  toggle.title = sections.filter(Boolean).join(' · ');
  toggle.setAttribute('aria-label', toggle.title);
  toggle.disabled = s.busy || s.requesting || !models.length;
}

const outgoingDialog = $('request-preview');
$('quick-preview').onchange = async () => {
  const result = await act('preferences', {previewRequests:$('quick-preview').checked});
  if (!result.ok) $('quick-preview').checked = !!state.preferences.previewRequests;
};
function resolvePreview(send) {
  const id = outgoingDialog.dataset.request;
  if (id) return act('resolve-request-preview', {id, send});
}
$('outgoing-cancel').onclick = () => resolvePreview(false);
$('outgoing-confirm').onclick = () => resolvePreview(true);
outgoingDialog.oncancel = event => {
  event.preventDefault();
  void resolvePreview(false);
};
function renderRequestPreview(s) {
  $('quick-preview').checked = !!s.preferences.previewRequests;
  $('quick-preview').disabled = !!(s.requesting || s.busy || s.live);
  const data = s.requestPreview;
  const content = $('outgoing-content');
  if (!data) {
    if (outgoingDialog.open) outgoingDialog.close();
    if (outgoingDialog.dataset.request) content.replaceChildren();
    delete outgoingDialog.dataset.request;
    return;
  }
  if (data.id === outgoingDialog.dataset.request) return;
  outgoingDialog.dataset.request = data.id;
  $('outgoing-target').textContent = [data.provider, data.origin, data.model, data.thread && t('Existing conversation')].filter(Boolean).join(' · ');
  content.replaceChildren();
  const section = (name, value) => {
    if (!value) return;
    const title = document.createElement('strong');
    const body = document.createElement('pre');
    title.textContent = t(name);
    body.textContent = value;
    content.append(title, body);
  };
  section('Window text', data.windowNotice);
  section('Context', ArtemioI18n.contextChanges(t, data.adjustments));
  if (data.folders.length) section(data.writeAccess ? 'Folders with write access' : 'Project folders', data.folders.join('\n'));
  for (const image of data.images) {
    section('Image', image.name);
    if (/^data:image\/(png|jpeg|webp);base64,/i.test(image.preview)) {
      const img = document.createElement('img');
      img.alt = image.name;
      img.src = image.preview;
      content.append(img);
    }
  }
  section('Outgoing text', data.text);
  for (const item of data.history) section(item.role === 'user' ? 'Previous question' : 'Previous answer', item.text);
  section('Instructions', data.instructions);
  if (!outgoingDialog.open) outgoingDialog.showModal();
  content.scrollTop = 0;
  $('outgoing-cancel').focus();
}

function renderComposer(s) {
  renderRequestPreview(s);
  const completion = $('speech-completion');
  completion.hidden = !s.listening || !s.preferences.speechCompletion || !!s.preferences.previewRequests;
  const hintText = $('speech-continuation');
  const continuation = completion.hidden ? '' : s.speechCompletion ? (s.speechRepair ? '' : '…') + s.speechCompletion
    : t(s.connected ? 'Your sentence suggestion will appear here.' : 'Connect a provider to get speech suggestions.');
  completion.classList.toggle('idle', !s.speechCompletion);
  if (hintText.textContent !== continuation) hintText.textContent = continuation;
  const send = $('send');
  const commandStop = $('command-stop');
  const { assist, screenshot } = s.preferences.shortcuts || {};
  const paused = (s.requesting && s.live?.phase !== 'connected') || s.capturing || importingFiles;
  const liveFiles = s.live && s.attachments?.length && !question.value.trim();
  const stopLabel = s.busy ? 'Stop answer' : s.voiceActive ? 'Stop speaking' : '';
  const canSend = s.connected && !paused;
  send.type = stopLabel ? 'button' : 'submit';
  send.disabled = !stopLabel && !canSend;
  $('send-icon').toggleAttribute('hidden', !!stopLabel);
  $('stop-icon').toggleAttribute('hidden', !stopLabel);
  labelButton(send, t(stopLabel || (liveFiles ? 'Send files to GPT Live' : 'Send')));
  commandStop.hidden = !stopLabel;
  if (stopLabel) commandStop.querySelector('span').textContent = t(stopLabel);
  const progress = $('answer-progress');
  const status = s.generatingNotes ? t('Generating notes…') : s.busy ? t('Generating answer…') : '';
  if (progress.textContent !== status) progress.textContent = status;
  $('screen').disabled = $('image').disabled = paused;
  const hint = s.preferences.transcribeMode ? 'Transcribe mode · queued screenshots are sent as text' : 'Enter your question…';
  const liveHint = s.live?.sendingFiles ? 'Sending files to GPT Live…'
    : liveFiles ? 'Enter to share files in Live' : 'Send a message to switch to text…';
  question.placeholder = t(s.live ? liveHint : s.transcribing ? 'Transcribing screenshots…' : hint);

  const withShortcut = (label, key) => t(label) + (key ? ' · ' + formatShortcut(key, s).replaceAll('+', '–') : '');
  const liveAction = liveFiles ? 'Send files to GPT Live' : 'End Live and send as text';
  if (!stopLabel) send.title = withShortcut(s.live ? liveAction : 'Send message, attached files and new speech', assist);
  const canadian = !s.windows && !s.linux && screenshot === "Control+Alt+'";
  $('screen').title = withShortcut('Attach screenshot', screenshot) + (canadian ? ' ' + t('(è on Canadian–CSA)') : '');
  if (!s.wayland && s.preferences.screenshotTarget) {
    $('screen').title += ' · ' + window.ArtemioCaptureSources.describe(s.preferences.screenshotTarget, s.displays, t);
  }
  setShortcutBadge('screen-key', screenshot);
}

function restoreDraft(session) {
  if (!session?.id || session.id === state?.session?.id) return;
  chatSearch.close();
  closeFileMentions();
  dismissedMention = undefined;
  question.value = session.draft || '';
}

function render(s) {
  const focused = document.activeElement;
  const enteringMini = s.mini && !state?.mini;
  applyAppearance(s.preferences);
  const nextLocale = resolveLocale(s.preferences.uiLocale);
  const languageChanged = locale !== nextLocale;
  locale = nextLocale;
  t = translator(locale);
  localizeDocument(document, locale);
  window.ArtemioControls.renderHideWindowsButton(s);
  const expanding = state?.compact && !s.compact;
  const collapsing = state?.compact === false && s.compact;
  if (state?.session?.id !== s.session?.id) {
    readingPositions.clear();
    $('transcript').scrollTop = 0;
    $('content').scrollTop = 0;
    setNotesExpanded(false);
    currentTranscriptEntry = undefined;
    expandedTranscriptReplies.clear();
    pendingExplanation = undefined;
    if (explanationDialog.open) explanationDialog.close();
  }
  if (state?.session?.messages.length !== s.session.messages.length) {
    readingPositions.delete('chat');
    readingPositions.delete('split');
  }
  restoreDraft(s.session);
  state = s;
  document.body.toggleAttribute('inert', !!s.interactionLocked);
  if (!s.clickThrough || s.compact || s.requestPreview) changeClickRegion(false);
  const incognito = !!s.session.incognito;
  $('incognito-badge').hidden = !incognito;
  $('incognito-info').hidden = !incognito;
  $('welcome-info').hidden = incognito;
  $('welcome-title').textContent = t(incognito ? 'Incognito' : 'Ready for your next question');
  if (languageChanged && fileMention) renderFileMentions();
  renderPrivacyToggle(!!s.preferences.contentProtection);
  renderReplyPace(s);
  projectFolders.render(s, currentView);
  teleprompter.render(s, currentView);
  if (s.compact) {
    chatSearch.close();
    chatMessages.closePopup();
    codeBlocks.close();
    if (explanationDialog.open) explanationDialog.close();
  }
  document.body.classList.toggle('compact', s.compact);
  if (collapsing || languageChanged || (s.mini && document.body.classList.contains('zen'))) {
    setFocusMode(!s.mini && !s.compact && document.body.classList.contains('zen'));
  }
  $('panel-conversation').toggleAttribute('inert', s.compact);
  const compactToggle = $('compact-toggle');
  compactToggle.title = t(s.compact ? 'Expand chat' : 'Collapse chat');
  compactToggle.setAttribute('aria-label', compactToggle.title);
  compactToggle.setAttribute('aria-expanded', String(!s.compact));
  connectionInfo.render(s);
  const provider=providerName(s.selectedProvider);
  const target=s.session.codexTarget || s.session.claudeTarget || s.session.antigravityTarget;
  renderProviderControls(s, provider, target);
  renderModelDownload($('model-download'), s.speechModelDownload, locale);
  $('audio-status').hidden = s.speechModelDownload?.phase === 'downloading';
  $('audio-status').textContent = s.listening && s.browserMicrophoneWaiting ? t('Connecting to the browser microphone…') : s.audioStatus;
  $('audio-status').title = $('audio-status').textContent;
  renderProblem(s.problem);
  renderModel(s, provider, target);
  renderComposer(s);
  $('active-mode').textContent=modeName(t,s.modes?.find(m=>m.id===s.modeId))+(s.preferences.transcribeMode?' · '+t('Transcribe'):'');
  labelButton($('mode-toggle'), t('Choose mode') + ' · ' + $('active-mode').textContent);
  const materialsName = s.materialProfiles?.find(profile => profile.id === s.materialProfileId)?.name ?? t('Global');
  const materialsButton = $('materials-toggle');
  $('active-material-profile').textContent = materialsName;
  materialsButton.hidden = !s.supportsModes;
  materialsButton.disabled = s.busy || s.requesting;
  materialsButton.title = t('Materials profile: {name}', {name:materialsName});
  materialsButton.setAttribute('aria-label', materialsButton.title);
  audioCheck.render(s);
  meetingTracker.render(s);
  recordingView.render(s);
  liveView.render(s);
  renderMini(s, provider, target);
  const sending = s.busy || s.requesting;
  for (const action of document.querySelectorAll('[data-action]')) {
    action.disabled = sending || !s.connected;
  }
  $('mode-toggle').disabled = sending;
  renderQuickActions(s);
  const restoreConversationFocus = chatViewport.preserveFocus(s.session);
  renderNotes(s);
  renderAttachments(s.attachments || []);
  chatMessages.render(s);
  updateChatActions(s);
  assistantWave.render(s);
  renderTranscript(s);
  renderScreenMoments(s);
  restoreConversationFocus();
  codeBlocks.renderDialog(languageChanged);
  quickSettings.render(s, collapsing);
  if ((collapsing || enteringMini) && focused && focused !== document.body && !document.querySelector('dialog[open]') &&
      (document.activeElement === document.body ||
        (document.activeElement === focused && !window.ArtemioKeyboard.available(focused)))) question.focus();
  if (expanding) chatViewport.followLatestMessage();
  chatViewport.updateMessageScroll();
  if (s.paint) observeAnswerPaint(s.paint, s.session.id);
}

// A second animation frame gives Chromium an opportunity to paint the first one.
// Skip background tabs, offscreen answers and stale frames after a chat change.
function observeAnswerPaint(paint, sessionId) {
  const view = currentView;
  const message = state.session.messages[paint.index];
  if (!message || document.hidden || state.compact || outgoingDialog.open) return;
  let body;
  if (chatVisible()) body = $('messages').children[paint.index]?.querySelector('.markdown');
  else if (view === 'transcript' && message.transcriptEntry) {
    const index = state.session.transcriptGroups.findIndex(line => line.keys.includes(message.transcriptEntry));
    body = $('transcript-lines').children[index]?.querySelector('.transcript-reply .markdown');
  }
  if (!body) return;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!body.isConnected || state.session.id !== sessionId || view !== currentView || document.hidden || state.compact ||
        outgoingDialog.open || !body.textContent.trim()) return;
    const bounds = body.getBoundingClientRect();
    const area = $(view === 'transcript' ? 'transcript' : 'content').getBoundingClientRect();
    if (bounds.height && bounds.top < area.bottom && bounds.bottom > area.top) void act('answer-painted', paint);
  }));
}
function renderScreenMoments(s) {
  const context = s.screenContext;
  const badge = $('screen-context-indicator');
  badge.hidden = !context;
  if (context) {
    const target = s.preferences.contextTarget;
    const total = target ? 1 : s.preferences.contextDisplays.length;
    badge.querySelector('span').textContent = context.active + '/' + total;
    badge.classList.toggle('waiting', context.active < total);
    labelButton(badge, t('Always use screen context') + ' · ' +
      t(target ? 'Active sources: {active} of {total}' : 'Active monitors: {active} of {total}', {active:context.active, total}));
  }
  const slots = new Map();
  if (context?.answerIndex >= 0) slots.set($('messages').children[context.answerIndex], context.answer);
  for (const moment of [context?.spoken, context?.answer]) {
    if (!moment?.entry) continue;
    const index = s.session.transcriptGroups.findIndex(line => line.keys.includes(moment.entry));
    if (index >= 0) slots.set($('transcript-lines').children[index], moment);
  }
  for (const strip of document.querySelectorAll('.screen-moment')) {
    if (!slots.has(strip.parentElement)) strip.remove();
  }
  imagePreview.retainScreenPreview([...slots.values()].flatMap(moment => moment.images));
  for (const [row,moment] of slots) {
    if (!row) continue;
    const key = locale + moment.images[0].id;
    const existing = row.querySelector('.screen-moment');
    if (existing?.dataset.key === key) continue;
    const strip = document.createElement('div');
    strip.className = 'screen-moment';
    strip.dataset.key = key;
    const label = document.createElement('div');
    label.textContent = [t(moment.history ? 'Screen history and question' : moment.previous ? 'Previous view' : 'Screen at the question'),
      moment.cue && '«' + moment.cue + '»', moment.estimated && t('Approximate time')].filter(Boolean).join(' · ');
    strip.append(label);
    for (const [index, image] of moment.images.entries()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-haspopup','dialog');
      const time = new Date(image.at*1000).toLocaleTimeString(locale, {
        hour:'2-digit', minute:'2-digit', second:'2-digit', fractionalSecondDigits:1, hour12:false,
      });
      const name = image.name + ' · ' + time;
      button.title = t('Preview {name}', {name});
      const pointer = image.pointer;
      const selection = image.selection;
      const marks = (pointer ? '<circle cx="' + pointer[0] + '%" cy="' + pointer[1] + '%" r="8"/>' : '') +
        (selection ? '<line x1="2%" x2="8%" y1="' + selection[1] + '%" y2="' + selection[1] + '%"/>' : '');
      if (marks) button.classList.add('located');
      button.innerHTML = '<span><img alt="" src="' + escape(image.preview) + '">' +
        (marks ? '<svg aria-hidden="true" width="100%" height="100%">' + marks + '</svg>' : '') +
        '</span>' + escape(name);
      button.onclick = () => imagePreview.show({...image, name, temporary:true}, index);
      strip.append(button);
    }
    if (existing) existing.replaceWith(strip);
    else row.insertBefore(strip, row.querySelector('.transcript-reply, .markdown'));
  }
}

function renderTranscriptRows(session, lines) {
  const identity = JSON.stringify([locale, session, lines]);
  if (transcriptKey === identity) return;
  const content = $('transcript');
  const remaining = content.scrollHeight - content.clientHeight - content.scrollTop;
  const follow = (currentView === 'transcript' || currentView === 'split') && remaining < 100 && !content.contains(document.activeElement);
  const explain = escape(t('Explain this utterance'));
  const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
  const html = lines.map((line, index) => {
    const date = new Date(line.at * 1000);
    const time = Number.isFinite(date.getTime()) ? clock.format(date) : date.toString();
    return `<article class="transcript-line" data-transcript-index="${index}">
        <div class="who">${escape(transcriptSpeaker(line, t))}<time>${time}</time></div>
        <div class="transcript-text">${escape(line.text)}${line.corrections?.length
          ? `<details class="original-speech"><summary>${escape(t('Original recognition'))}</summary>${escape(line.corrections.join('\n'))}</details>` : ''}</div>
        <button type="button" class="transcript-explain" data-transcript-explain title="${explain}" aria-label="${explain}" aria-haspopup="dialog" aria-controls="transcript-explanation">?</button>
        <div id="transcript-reply-${index}" class="transcript-reply" hidden>
          <div class="markdown" id="transcript-answer-${index}"></div>
          <button type="button" class="quiet" data-transcript-answer aria-expanded="false" aria-controls="transcript-answer-${index}" hidden></button>
        </div>
      </article>`;
  });
  $('transcript-empty').hidden = lines.length > 0;
  $('transcript-lines').innerHTML = html.join('');
  transcriptKey = identity;
  if (follow) content.scrollTop = content.scrollHeight;
}

function showTranscriptEntry(key, noteLink) {
  const index = state.session.transcriptGroups.findIndex(line => line.keys.includes(key));
  const list = $('transcript-lines');
  const text = list.children[index]?.querySelector('.transcript-text');
  if (!text) return;
  const wasExpanded = $('transcript').classList.contains('notes-expanded');
  list.querySelector('.return-to-note')?.remove();
  if (noteLink) {
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'return-to-note note-source';
    back.textContent = t('Back to note');
    back.onclick = () => {
      setNotesExpanded(wasExpanded);
      const note = noteLink.isConnected ? noteLink : $('session-notes-title');
      note.focus({preventScroll:true});
      note.scrollIntoView?.({block:'center'});
      back.remove();
    };
    list.children[index].append(back);
  }
  setNotesExpanded(false);
  if (currentView === 'chat' || currentView === 'tracker') showView('transcript');
  currentTranscriptEntry = key;
  list.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
  text.setAttribute('aria-current', 'true');
  text.tabIndex = -1;
  text.focus({preventScroll:true});
  text.scrollIntoView?.({ block: 'center' });
}

const transcriptPreviewLimit = 280;

// Keep Markdown delimiters, link destinations and closing fences out of the preview limit.
function trimTranscriptPreview(body, text) {
  const words = new Intl.Segmenter(locale, { granularity: 'word' });
  const boundary = words.segment(text).containing(transcriptPreviewLimit).index;
  let remaining = text.slice(0, boundary || transcriptPreviewLimit).trimEnd().length;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.length < remaining) {
      remaining -= node.length;
      continue;
    }
    // Keep formulas and diagrams intact, including their internal markup.
    const end = node.parentElement.closest('.chat-math, .diagram') || node;
    if (end === node) node.data = node.data.slice(0, remaining);
    for (let branch = end; branch !== body; branch = branch.parentNode) {
      while (branch.nextSibling) branch.nextSibling.remove();
    }
    end.after('…');
    return;
  }
}

function renderTranscriptReply(reply, message, { inline = true } = {}) {
  const { state, transcriptEntry } = message;
  const content = ArtemioAnswerVoice.answerParts(message.text || '', state === 'working').text.trim();
  const stopped = state === 'failed' || state === 'interrupted';
  const showFull = !inline || expandedTranscriptReplies.has(transcriptEntry);
  // A collapsed preview only needs the beginning, with room for closing
  // delimiters. Reconcile all Markdown when expanded or completed.
  const text = state === 'working' && !showFull ? content.slice(0, 2048) : content;
  const key = JSON.stringify([locale, transcriptEntry, state, stopped ? message.error : text, showFull,
    message.detectedQuestion, message.questionConfidence]);
  if (reply.dataset.renderKey === key) return;

  const body = reply.querySelector('.markdown');
  if (inline) {
    let label = reply.querySelector('.detected-question');
    if (message.detectedQuestion && Number.isInteger(message.questionConfidence)) {
      if (!label) {
        label = document.createElement('div');
        label.className = 'detected-question';
        body.before(label);
      }
      label.textContent = t('Question · {score}% confidence', { score: message.questionConfidence }) + ' · ' + message.detectedQuestion;
    } else label?.remove();
  }
  let expandable = false;
  if (!inline && state === 'working' && !text) {
    body.innerHTML = `${escape(t('Generating explanation'))}<span class="explanation-dots">…</span>`;
  } else if (stopped || !text) {
    const status = {
      working: 'Loading',
      failed: 'Something went wrong. Try again.',
      interrupted: 'Answer stopped',
    }[state];
    body.textContent = stopped ? renderMessage(t, message.error || status) : t(status || 'Nothing to add right now.');
  } else {
    if (state === 'working' && (!inline || showFull)) renderStream(body, text, message.streamId);
    else body.innerHTML = markdown(text, state === 'working');
    if (inline) {
      const plain = body.textContent.trimEnd();
      expandable = plain.length > transcriptPreviewLimit;
      if (expandable && !showFull) trimTranscriptPreview(body, plain);
    }
    window.renderArtemioMath?.(body);
  }

  reply.dataset.renderKey = key;
  if (!inline) return;
  const toggle = reply.querySelector('[data-transcript-answer]');
  const expanded = expandable && showFull;
  toggle.textContent = t(expanded ? 'Collapse answer' : 'Open full answer');
  toggle.hidden = !expandable;
  toggle.setAttribute('aria-expanded', String(expanded));
  toggle.dataset.transcriptAnswer = transcriptEntry;
}

function explanationFor(group) {
  return state.session.transcriptReplies?.findLast(reply => group.keys.includes(reply.transcriptEntry));
}

function explanationGroup() {
  return state.session.transcriptGroups.find(line => line.keys.includes(explanationEntry));
}

function canExplain(s) {
  return s.connected && !s.busy && !s.requesting && !s.capturing && !pendingExplanation;
}

function renderExplanation() {
  if (!explanationDialog.open) return;
  const group = explanationGroup();
  if (!group) return explanationDialog.close();
  const message = explanationFor(group);
  $('regenerate-explanation').disabled = !canExplain(state) || message?.state === 'working';
  const quote = $('explanation-quote');
  if (quote.textContent !== group.text) quote.textContent = group.text;
  const error = $('explanation-error');
  error.hidden = !error.textContent || message?.state === 'failed';
  const content = $('explanation-content');
  content.querySelector('.markdown').hidden = !message && !error.hidden;
  renderTranscriptReply(content, message || { state: 'working' }, { inline: false });
}

async function requestExplanation() {
  const group = explanationGroup();
  if (!group || !canExplain(state)) return;
  const request = { sessionId: state.session.id, transcriptEntries: group.keys };
  pendingExplanation = request;
  $('explanation-error').textContent = '';
  $('explanation-content').scrollTop = 0;
  renderTranscript(state);
  const result = await act('explain-transcript', request);
  if (pendingExplanation !== request) return;
  pendingExplanation = undefined;
  if (result.ok && result.value?.session?.id === request.sessionId) return render(result.value);
  if (group.keys.includes(explanationEntry) && (!result.ok || result.value === false)) {
    $('explanation-error').textContent = result.error || t('Answer stopped');
  }
  renderTranscript(state);
}

function openExplanation(group) {
  explanationEntry = group.keys.at(-1);
  $('explanation-error').textContent = '';
  explanationDialog.showModal();
  $('explanation-content').scrollTop = 0;
  if (!explanationFor(group) && canExplain(state)) return requestExplanation();
  renderExplanation();
}

$('close-explanation').onclick = () => explanationDialog.close();
$('regenerate-explanation').onclick = requestExplanation;

function renderTranscript(s) {
  const lines = s.session.transcriptGroups;
  renderTranscriptRows(s.session.id, lines);
  $('copy-transcript').disabled = lines.length === 0;

  const linkedReplies = new Map();
  s.session.messages.forEach((message, index) => {
    if (message.role === 'assistant' && message.transcriptEntry) linkedReplies.set(message.transcriptEntry, { message, index });
  });
  const explained = new Set(s.session.transcriptReplies?.map(reply => reply.transcriptEntry));
  if (pendingExplanation) explained.add(pendingExplanation.transcriptEntries.at(-1));
  for (const row of $('transcript-lines').children) {
    const { keys } = lines[Number(row.dataset.transcriptIndex)];
    const text = row.querySelector('.transcript-text');
    if (keys.includes(currentTranscriptEntry)) text.setAttribute('aria-current', 'true');
    else text.removeAttribute('aria-current');
    row.querySelector('[data-transcript-explain]').disabled = !canExplain(s) && !keys.some(key => explained.has(key));
    const reply = row.querySelector('.transcript-reply');
    let linked;
    for (const key of keys) {
      const candidate = linkedReplies.get(key);
      if (candidate && (!linked || candidate.index > linked.index)) linked = candidate;
    }
    reply.hidden = !linked;
    if (linked) renderTranscriptReply(reply, linked.message);
  }
  renderExplanation();
}
function attachmentChip(file, index) {
  const documentFile = file.kind === 'document';
  const label = documentFile ? 'Remove “{name}”' : 'Remove attachment {index}';
  const remove = escape(t(label, { name: file.name, index: index + 1 }));
  const button = `<button class="remove-attachment" data-remove-image="${escape(file.id)}" type="button" aria-label="${remove}">×</button>`;
  let preview;
  if (documentFile) {
    const name = escape(file.name || '');
    preview = `<span class="attachment-document" title="${name}">${window.ArtemioFileIcon(file.name)}${name}</span>`;
  } else {
    preview = imageThumbnail(file, index, `data-preview-attachment="${index}"`);
  }
  return `<div class="attachment-chip">${preview}${button}</div>`;
}

function renderAttachments(files) {
  const list = $('attachment');
  list.hidden = files.length === 0;
  const revision = JSON.stringify([files, locale]);
  if (revision !== list.dataset.key) {
    list.innerHTML = files.map(attachmentChip).join('');
    list.dataset.key = revision;
  }
}
function imageName(image, index) {
  if(image.source==='screen') return t('Screenshot {index}',{index:index+1});
  return image.name || t('Image {index}',{index:index+1});
}
function imageThumbnail(image, index, attributes) {
  const name=imageName(image,index), label=t('Preview {name}',{name});
  const icon = image.source === 'screen' ? '' : window.ArtemioFileIcon(image.name, 'image');
  return `<button class="image-thumbnail" type="button" ${attributes} aria-haspopup="dialog" aria-label="${escape(label)}" title="${escape(name)}"><img src="${escape(image.preview)}" alt=""><span>${icon}${escape(name)}</span></button>`;
}
async function expandPanel() {
  const result = await act('compact', false);
  if (result.ok && result.value?.session) render(result.value);
}
async function openPanelControl(open) {
  if (!state || imagePreview.active || codeBlocks.open || explanationDialog.open) return;
  quickSettings.close(false);
  if (state.compact) {
    await expandPanel();
    if (state.compact) return;
  }
  open();
}
function openChatControl(open) {
  return openPanelControl(() => { showChat(); open(); });
}

function clipboardIcon(shape) {
  return `<svg focusable="false" aria-hidden="true" viewBox="-12 -12 24 24">${shape}</svg>`;
}
const copyIcon = clipboardIcon('<path d="M-4 4H-6a2 2 0 0 1-2-2V-6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2"/><rect x="-4" y="-4" width="12" height="12" rx="2"/>');
const copiedIcon = clipboardIcon('<path d="M-7 0l4 4L7 -6"/>');
const codeBlocks = window.createArtemioCodeBlockControls({
  $, act, t: (key, values) => t(key, values), getState: () => state, updateOptions, copyIcon, copyWithFeedback,
  sanitize: (markup, options) => DOMPurify.sanitize(markup, options),
});

const chatMessages = window.createArtemioChatMessages({
  $, act, getLocale: () => locale, getState: () => state, t: (key, values) => t(key, values),
  escape, markdown, renderStream, providerName, imageThumbnail, imagePreview, codeBlocks, copyWithFeedback, copyIcon,
  onBranchChange(snapshot) {
    render(snapshot);
    question.focus({ preventScroll: true });
  },
  onRender: session => {
    chatViewport.renderTurn(session);
    chatSearch.update();
  },
});

const copyTimers = new WeakMap();
async function copyWithFeedback(button, text, label, copiedLabel) {
  if (!await copyText(text)) return;
  clearTimeout(copyTimers.get(button));
  const iconOnly = Boolean(copiedLabel);
  if (iconOnly) {
    button.innerHTML = copiedIcon;
    button.title = t('Copied');
    button.setAttribute('aria-label', t(copiedLabel));
  } else button.textContent = t('Copied');
  copyTimers.set(button, setTimeout(() => {
    if (!button.isConnected) return;
    if (iconOnly) {
      button.innerHTML = copyIcon;
      labelButton(button, t(label));
    } else button.textContent = t(label);
  }, 2000));
}

bindActions(act, {
  'more-toggle': 'more',
  'mode-toggle': 'choose-mode',
  'materials-toggle': 'choose-material-profile',
  'model-toggle': 'choose-model',
  'reply-pace-toggle': 'choose-reply-pace',
  'provider-toggle': 'choose-provider',
  'session-toggle': 'toggle-session',
  'privacy-toggle': 'toggle-privacy',
  'hide-windows': 'hide-windows',
  image: 'image',
  screen: 'screen',
  listen: 'listen',
  'dismiss-error': 'dismiss-error',
  'download-speech-model': 'download-speech-model',
});
// Select adjacent tabs immediately. At either edge, continue through the rest of the toolbar.
document.querySelector('.view-switch').addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
      !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  const forward = (event.key === 'ArrowRight') !== (document.documentElement.dir === 'rtl');
  const next = forward ? event.target.nextElementSibling : event.target.previousElementSibling;
  if (!next?.matches('[data-view]') || !window.ArtemioKeyboard.available(next)) return;
  event.preventDefault();
  next.focus();
  next.click();
});
for (const tab of document.querySelectorAll('[data-view]')) {
  tab.onclick = () => showView(tab.dataset.view, true);
}
$('compact-toggle').onclick = () => act('compact', state?.compact === false);
$('open-dashboard').onclick = () => {
  quickSettings.close();
  return act('open-dashboard');
};
$('chat-destination').onclick = () => act('open-dashboard','provider-chats');
const composer = $('ask-form');
function isFileDrag(transfer) {
  return transfer?.types?.includes('Files') || transfer?.files?.length ||
    Array.from(transfer?.items || []).some(item => item.kind === 'file');
}

function showFileDrop(event) {
  if (!isFileDrag(event.dataTransfer)) return;
  event.preventDefault();
  const script = $('teleprompter').contains(event.target);
  const allowed = !!state?.session && !(script ? teleprompter.importing : $('image').disabled);
  event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
  document.body.classList.toggle('file-drop', allowed && !script);
  $('teleprompter').classList.toggle('file-drop', allowed && script);
}
function clearFileDrop() {
  document.body.classList.remove('file-drop');
  $('teleprompter').classList.remove('file-drop');
}

async function importFiles(event, transfer) {
  if (!isFileDrag(transfer)) return;
  event.preventDefault();
  const script = $('teleprompter').contains(event.target);
  if (!state?.session || (!script && $('image').disabled)) return;
  // The drop data store is only accessible during this event.
  const files = Array.from(transfer.files || []);
  if (!files.length) {
    for (const item of transfer.items || []) {
      const file = item.kind === 'file' && item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (!files.length) return renderProblem(t('Could not read the file. Check that it is readable and try again.'));
  if (script) return teleprompter.addFiles(files);
  const sessionId = state.session.id;
  importingFiles = true;
  renderComposer(state);
  closeFileMentions();
  try {
    const added = await window.artemio.attachFiles(sessionId, files);
    if (added && state.session.id === sessionId) question.focus();
  } catch {
    renderProblem(t('Could not read the file. Check that it is readable and try again.'));
  } finally {
    importingFiles = false;
    renderComposer(state);
  }
}
document.addEventListener('dragenter', showFileDrop);
document.addEventListener('dragover', showFileDrop);
document.addEventListener('dragleave', event => { if (!event.relatedTarget) clearFileDrop(); });
document.addEventListener('dragend', clearFileDrop);
document.addEventListener('drop', event => {
  clearFileDrop();
  void importFiles(event, event.dataTransfer);
});
question.addEventListener('paste', event => void importFiles(event, event.clipboardData));
$('teleprompter').addEventListener('paste', event => void importFiles(event, event.clipboardData));

composer.onsubmit = event => {
  event.preventDefault();
  return submit('assist');
};
function stopComposer() {
  if (state?.busy) return act('stop');
  if (state?.voiceActive) return act('stop-voice');
}
$('send').onclick = stopComposer;
$('command-stop').onclick = stopComposer;
question.closest('.question-field').onpointerdown = () => {
  const preferences = state?.preferences;
  if (preferences?.contentProtection && preferences.noFocusWhenPrivate) act('type-question');
};

let fileMention, fileMentionTimer, dismissedMention, attachingMention = false, mentionRequestId = 0;
let fileMentionListKey;
const fileMentionPicker = $('file-mentions');

function mentionAtCaret() {
  const { value, selectionStart: caret, selectionEnd } = question;
  if (caret !== selectionEnd) return;
  const match = /(?:^|[\s([{])(@(?:"[^"\r\n]*"?|[^\s@"<>,;!?()[\]{}]*))$/u.exec(value.slice(0, caret));
  if (!match) return;
  const token = match[1];
  const quoted = token.startsWith('@"');
  const closed = quoted && token.length > 2 && token.endsWith('"');
  const query = quoted ? token.slice(2, closed ? -1 : undefined) : token.slice(1);
  if (query.length > 240) return;
  const after = value.slice(caret);
  const suffix = closed ? '' : (quoted ? /^[^"\r\n]*"?/u : /^[^\s@"<>,;!?()[\]{}]*/u).exec(after)[0];
  return { start: caret - token.length, end: caret + suffix.length, query, value };
}
function invokeFileSearch(value) {
  return window.artemio.searchFileMentions?.(value);
}
function closeFileMentions(dismiss = false) {
  if (!fileMention) return;
  if (dismiss) dismissedMention = { value: question.value, caret: question.selectionStart };
  clearTimeout(fileMentionTimer);
  fileMention = undefined;
  renderFileMentions();
  void invokeFileSearch(null)?.catch(() => {});
}
function updateFileMentions() {
  if (!window.artemio.searchFileMentions || attachingMention || !state?.session?.id) return;
  const mention = mentionAtCaret();
  if (!mention || (dismissedMention?.value === mention.value && dismissedMention.caret === question.selectionStart)) {
    closeFileMentions();
    return;
  }
  if (fileMention?.value === mention.value && fileMention.start === mention.start &&
      fileMention.end === mention.end && fileMention.query === mention.query && fileMention.sessionId === state.session.id) return;
  clearTimeout(fileMentionTimer);
  const current = fileMention = {
    ...mention, requestId: ++mentionRequestId, sessionId: state.session.id, nearby: [], elsewhere: [], searching: true,
    directory: fileMention?.directory, visible: fileMention?.visible,
  };
  $('file-mention-options').parentElement.scrollTop = 0;
  renderFileMentions();
  fileMentionTimer = setTimeout(async () => {
    try {
      await invokeFileSearch({ requestId: current.requestId, sessionId: current.sessionId, query: current.query });
    } catch {
      if (current !== fileMention) return;
      current.searching = false;
      current.visible = true;
      renderFileMentions();
    }
  }, mention.query ? 140 : 0);
}
function mentionOptions() {
  return [...fileMention.nearby, ...fileMention.elsewhere];
}
function renderFileMentions(scroll = false) {
  fileMentionPicker.hidden = !fileMention?.visible;
  question.removeAttribute('aria-activedescendant');
  if (!fileMention?.visible) return;
  const list = $('file-mention-options');
  const directory = $('file-mention-directory');
  directory.textContent = fileMention.directory || t('Current folder');
  directory.title = fileMention.directory || '';
  const options = mentionOptions();
  if (!options.some(option => option.id === fileMention.selected)) fileMention.selected = options[0]?.id;
  const listKey = JSON.stringify([locale, fileMention.nearby, fileMention.elsewhere]);
  if (listKey !== fileMentionListKey) {
    fileMentionListKey = listKey;
    renderMentionOptions(list);
  }
  for (const row of list.querySelectorAll('[data-file-mention]')) {
    row.setAttribute('aria-selected', String(row.dataset.fileMention === fileMention.selected));
  }
  if (fileMention.selected) {
    const row = $('file-mention-' + fileMention.selected);
    question.setAttribute('aria-activedescendant', row.id);
    if (scroll) row.scrollIntoView?.({ block: 'nearest' });
  }
  const status = $('file-mention-status');
  const message = fileMention.searching
    ? options.length ? 'Searching this computer…' : 'Searching for files…'
    : fileMention.query.trim().length < 2 ? 'Type at least two characters to search this computer.'
      : options.length ? '' : 'No matching files';
  status.textContent = t(message);
  status.hidden = !message;
}
function renderMentionOptions(list) {
  list.replaceChildren();
  for (const [label, files] of [['Current folder', fileMention.nearby], ['Elsewhere on this computer', fileMention.elsewhere]]) {
    if (!files.length) continue;
    const group = document.createElement('div');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', t(label));
    const header = document.createElement('div');
    header.className = 'file-mention-group';
    header.setAttribute('aria-hidden', 'true');
    header.textContent = t(label);
    group.append(header);
    for (const file of files) {
      const row = document.createElement('div');
      row.className = 'file-mention-option';
      row.id = 'file-mention-' + file.id;
      row.dataset.fileMention = file.id;
      row.setAttribute('role', 'option');
      const name = document.createElement('span');
      name.title = file.name;
      name.innerHTML = window.ArtemioFileIcon(file.name);
      name.append(file.name);
      const folder = document.createElement('small');
      folder.textContent = folder.title = file.directory;
      row.append(name, folder);
      group.append(row);
    }
    list.append(group);
  }
}
async function chooseFileMention(id) {
  if (!fileMention || attachingMention) return;
  const picked = mentionOptions().find(option => option.id === id);
  if (!picked) return;
  const { requestId, sessionId, value, start, end } = fileMention;
  attachingMention = true;
  try {
    const result = await act('attach-file-mention', { requestId, sessionId, id });
    if (result.ok && result.value && state.session.id === sessionId) {
      if (question.value === value) {
        question.setRangeText(picked.name + (end === value.length ? ' ' : ''), start, end, 'end');
        saveDraft();
      }
      closeFileMentions();
    }
  } finally { attachingMention = false; }
}
window.artemio.onFileMentionResults?.(result => {
  if (!fileMention || result.requestId !== fileMention.requestId || result.sessionId !== fileMention.sessionId) return;
  Object.assign(fileMention, result, { visible: true });
  renderFileMentions();
});
question.addEventListener('input', event => {
  dismissedMention = undefined;
  if (state?.live && state.attachments?.length) renderComposer(state);
  if (!event.isComposing) updateFileMentions();
});
question.addEventListener('input', saveDraft);
question.addEventListener('compositionstart', () => closeFileMentions());
question.addEventListener('compositionend', updateFileMentions);
question.addEventListener('click', updateFileMentions);
question.addEventListener('keyup', event => {
  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) && !event.isComposing) updateFileMentions();
});
question.addEventListener('blur', event => {
  if (!fileMentionPicker.contains(event.relatedTarget)) closeFileMentions();
});
fileMentionPicker.addEventListener('focusout', event => {
  if (event.relatedTarget !== question && !fileMentionPicker.contains(event.relatedTarget)) closeFileMentions();
});
fileMentionPicker.addEventListener('mousedown', event => {
  if (event.target.closest('[data-file-mention]')) event.preventDefault();
});
$('file-mention-options').onclick = event => {
  const row = event.target.closest('[data-file-mention]');
  if (row) void chooseFileMention(row.dataset.fileMention);
};
$('file-mention-folder').onclick = async () => {
  const sessionId = state.session.id;
  closeFileMentions();
  const result = await act('choose-file-search-directory', sessionId);
  if (state.session.id === sessionId) {
    question.focus();
    if (result.ok) updateFileMentions();
  }
};
$('file-mention-folder').onkeydown = event => {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === 'Escape' || (event.shiftKey && event.key === 'Tab')) {
    event.preventDefault();
    question.focus();
    if (event.key === 'Escape') closeFileMentions(true);
  }
};
question.onkeydown = event => {
  if (event.defaultPrevented || event.isComposing) return;
  if (fileMention) {
    const options = mentionOptions();
    if (fileMention.visible && event.key === 'Tab' && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      $('file-mention-folder').focus();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeFileMentions(true);
      return;
    }
    if (options.length && ['ArrowDown', 'ArrowUp'].includes(event.key) && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      const index = options.findIndex(option => option.id === fileMention.selected);
      const next = index + (event.key === 'ArrowDown' ? 1 : -1);
      fileMention.selected = options[(next + options.length) % options.length].id;
      renderFileMentions(true);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat && fileMention.selected) void chooseFileMention(fileMention.selected);
      return;
    }
  }
  if (event.shiftKey || event.key !== 'Enter') return;
  event.preventDefault();
  if (!event.repeat) composer.requestSubmit();
};
let passingClicks = false;
function changeClickRegion(pass) {
  if (pass === passingClicks) return;
  passingClicks = pass;
  void act('pointer-region', pass);
}
function checkPointer({ clientX, clientY, buttons }) {
  if (!state?.clickThrough || state.compact || state.requestPreview || buttons) return changeClickRegion(false);
  const target = document.elementFromPoint(clientX, clientY);
  if (state.preferences.interactiveButtons === false) {
    return changeClickRegion(!!target?.closest('#messages .assistant, .transcript-reply'));
  }
  changeClickRegion(!!target?.closest('#messages .assistant .markdown, .transcript-reply .markdown') &&
    !target.closest('a,button,input,textarea,select,summary,[contenteditable],[role="button"],.code-block,dialog'));
}
window.addEventListener('mousemove', checkPointer);
// Linux may send a leave as soon as the window stops accepting input.
document.addEventListener('mouseleave', () => {
  if (!state?.linux) changeClickRegion(false);
});
window.addEventListener('mouseenter', event => {
  if (state?.linux) checkPointer(event);
});
window.addEventListener('blur', () => closeFileMentions());
window.ArtemioKeyboard.install({
  t: (key, values) => t(key, values), getState: () => state,
  areas: [
    ['.composer', '#question'], ['#view-nav', '[data-view][aria-pressed="true"]'],
    ['#chat-search'], ['#teleprompter', '#prompter-input, #prompter-text'],
    ['#content', '#messages > article[tabindex="0"], #tracker-edit, #tracker-plan'],
    ['.session-transcript', '#transcript-lines > article[tabindex="0"]'],
    ['#notes'], ['footer'], ['.toolbar'], ['.commandbar'],
  ],
  horizontal: '.commandbar, #view-nav, .toolbar, footer, .prompter-tools',
  hints: s => [
    ['Insert a line break', 'Shift+Enter'],
    ['Message actions', '↑ / ↓, Enter'],
    ['Remove selected attachment', 'Delete / Backspace'],
    ['Choose a file search folder', '@, Tab'],
    ['Move by one word while following speech', formatShortcut(s.windows || s.linux ? 'Control+← / →' : 'Alt+← / →', s)],
    ['Open Dashboard', formatShortcut('CommandOrControl+,', s)],
  ],
  prepareHelp(show) {
    if (!$('project-menu').hidden) projectFolders.close(true);
    const help = show();
    if (help && state.compact) {
      // Borrow the temporary settings height. Normal window resizes and
      // incoming replies cancel restoration in the panel layout manager.
      void act('quick-settings', 'open');
      help.addEventListener('close', () => act('quick-settings', 'close'), { once: true });
    }
  },
});
// Native dialogs normally restore their opener. Live updates can replace it.
document.addEventListener('close', event => {
  if (event.target.localName !== 'dialog' || document.activeElement !== document.body || document.querySelector('dialog[open]')) return;
  const row = event.target === explanationDialog ? $('transcript-lines').querySelector('article[tabindex="0"]') : null;
  (row && window.ArtemioKeyboard.available(row) ? row : question).focus();
}, true);
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
  if (chatVisible() && !state?.compact && $('quick-settings').hidden) {
    if ($('chat-search').hidden && codeBlocks.runShortcut(event)) return;
    chatMessages.choiceShortcut(event);
  }
  if (event.key === 'Escape' && (chatMessages.popupOpen || connectionInfo.open || $('branch-picker').getAttribute('aria-expanded') === 'true')) return;
  if (event.key === 'Escape' && !$('quick-settings').hidden) {
    if (quickSettings.cancelDisplayPreview()) return;
    event.preventDefault();
    quickSettings.close();
    return;
  }
  if (chatSearch.handleKey(event) || event.key !== 'Escape') return;
  if (event.target.closest?.('#teleprompter') && !$('teleprompter').hidden) {
    $('prompter-toggle').click();
    $('prompter-toggle').focus();
  } else if (state?.mini && !state.compact) void act('compact', true);
  else if (document.body.classList.contains('zen')) setFocusMode(false);
  else if (!event.target.matches?.('input, textarea, select, [contenteditable]')) question.focus();
});
const draftActions = new Set(['assist', 'screen', 'screen-transcript']);
async function submit(kind = 'assist') {
  if (attachingMention || importingFiles || state?.busy || state?.capturing) return;
  if (state?.requesting && state?.live?.phase !== 'connected') return;
  if (state?.live && (kind !== 'assist' || (!question.value.trim() && !state.attachments?.length))) return;
  closeFileMentions();
  quickSettings.close(false);
  const draft = draftActions.has(kind) ? question.value.trim() : null;
  if (kind === 'notes') showView('notes');
  else showChat();
  if (state?.live && !draft) return act('live-send-files', state.live.id);
  const sessionId = state?.session?.id;
  const { ok, value } = await act('ask', { kind, text: draft ?? '', sessionId });
  // Another branch may have an identical draft by the time the request returns.
  if (ok && value !== false && sessionId === state?.session?.id && draft !== null && draft === question.value.trim()) {
    question.value = '';
    saveDraft();
  }
}
for (const action of document.querySelectorAll('[data-action]')) {
  action.onclick = () => submit(action.dataset.action);
}
$('attachment').onclick=event=>{
  const remove=event.target.closest('[data-remove-image]');
  if(remove) return act('remove-image',remove.dataset.removeImage);
  const thumbnail=event.target.closest('[data-preview-attachment]');
  if(thumbnail) {
    const index=Number(thumbnail.dataset.previewAttachment);
    return imagePreview.show(state.attachments[index],index);
  }
};
$('copy-transcript').onclick = () => copyWithFeedback($('copy-transcript'),
  state.session.transcriptGroups.map(line => transcriptLine(t, line)).join('\n'), 'Copy transcript');
$('transcript-lines').onclick = event => {
  const answer = event.target.closest('[data-transcript-answer]');
  if (answer) {
    const key = answer.dataset.transcriptAnswer;
    const collapsed = expandedTranscriptReplies.delete(key);
    if (!collapsed) expandedTranscriptReplies.add(key);
    renderTranscript(state);
    if (collapsed) answer.scrollIntoView?.({ block: 'nearest' });
    return;
  }
  const explain = event.target.closest('[data-transcript-explain]');
  if (!explain || explain.disabled) return;
  const row = explain.closest('[data-transcript-index]');
  const group = state.session.transcriptGroups[Number(row.dataset.transcriptIndex)];
  return openExplanation(group);
};
function setNotesExpanded(expanded) {
  $('transcript').classList.toggle('notes-expanded', expanded);
  const button = $('expand-notes');
  button.setAttribute('aria-pressed', String(expanded));
  button.textContent = t(expanded ? 'Collapse' : 'Expand');
}
$('expand-notes').onclick = () => {
  setNotesExpanded(!$('transcript').classList.contains('notes-expanded'));
  $('session-notes-title').scrollIntoView?.({block:'start'});
  saveWorkspace();
};
let notesKey;
function renderNotes(s) {
  const notes = s.session.notes;
  const generate = $('generate-notes');
  const label = t(s.generatingNotes ? 'Generating notes…' : notes ? 'Update notes' : 'Generate notes');
  generate.setAttribute('aria-busy', String(!!s.generatingNotes));
  if (generate.textContent !== label) generate.textContent = label;
  const key = JSON.stringify([locale, s.session.id, notes, s.session.notesTranscriptKeys, s.session.transcriptGroups?.length]);
  setNotesExpanded($('transcript').classList.contains('notes-expanded'));
  if (notesKey === key) return;
  $('copy-notes').hidden = !notes;
  $('notes-content').innerHTML = notes ? markdown(notes) : `<p class="hint">${t('No notes yet.')}</p>`;
  if (notes) {
    window.linkNoteSources($('notes-content'), s.session, locale, t, showTranscriptEntry);
    window.renderArtemioMath?.($('notes-content'));
  }
  notesKey = key;
}
$('copy-notes').onclick = () => copyWithFeedback($('copy-notes'),
  state.session.notes.replace(/[ \t]*\[\[T\d+\]\]/g, ''), 'Copy notes');
function focusView(view) {
  if (view === 'transcript') setNotesExpanded(false);
  showView(view);
  if (view === 'notes') return $('session-notes-title').focus();
  if (view === 'tracker') return ($('tracker-edit').hidden ? $('tracker-plan') : $('tracker-edit')).focus();
  const transcript = view === 'transcript';
  const log = $(transcript ? 'transcript-lines' : 'messages');
  const row = log.querySelector('article[tabindex="0"]');
  (row || $(transcript ? 'transcript' : 'content')).focus();
}

function paletteCommands() {
  const shortcut = name => formatShortcut(state.preferences.shortcuts?.[name], state);
  const view = name => () => openPanelControl(() => focusView(name));
  const entries = [
    ['Find in chat', () => panelCommands.get('find-chat')(), shortcut('findChat')],
    ['Type a question', () => question.focus(), shortcut('focus')],
    ['Chat', view('chat')], ['Tracker', view('tracker')], ['Transcript', view('transcript')], ['Session notes', view('notes')],
    ['Quick settings', () => $('quick-toggle').click()],
    ['Open Dashboard', () => act('open-dashboard'), formatShortcut('CommandOrControl+,', state)],
    [miniLabel(state.mini), () => $('mini-toggle').click()],
    [state.compact ? 'Expand chat' : 'Collapse chat', () => $('compact-toggle').click()],
  ];
  if (!state.mini) entries.push(
    ['Chat and transcript', view('split')],
    [document.body.classList.contains('zen') ? 'Exit focus mode' : 'Focus mode', () => openPanelControl(() => {
      $('zen-toggle').click();
      $('zen-toggle').focus();
    })],
    ['Teleprompter', () => openPanelControl(() => {
      showView('chat');
      if ($('teleprompter').hidden) $('prompter-toggle').click();
      else ($('prompter-editor').hidden ? $('prompter-text') : $('prompter-input')).focus();
    })],
  );
  // Use the same controls and availability rules as mouse and Tab activation.
  function button(id, key, chord) {
    const control = $(id);
    if (control.hidden || control.disabled) return;
    const label = control.getAttribute('aria-label');
    entries.push([key || label, () => {
      // Recording or playback may have changed direction while searching.
      if (!control.hidden && (key || label === control.getAttribute('aria-label'))) control.click();
    }, shortcut(chord), window.ArtemioKeyboard.SHORTCUT_LABELS[chord]]);
  }
  button('image', 'Attach files');
  button('screen', 'Attach screenshot', 'screenshot');
  button('provider-toggle', 'Choose answer provider');
  button('model-toggle', 'Choose model');
  button('mode-toggle', 'Choose mode');
  button('materials-toggle', 'Choose materials profile');
  button('reply-pace-toggle', 'Brief answers');
  button('chat-destination');
  button('session-toggle', null, 'sessionToggle');
  button('listen', null, 'listen');
  button('live-toggle');
  button('live-mute');
  button('privacy-toggle');
  button('previous-answer', 'Previous reply', 'previousAnswer');
  button('next-answer', 'Next reply', 'nextAnswer');
  button('jump-latest', 'Jump to latest');
  button('copy-transcript', 'Copy transcript');
  button('copy-notes', 'Copy notes');
  button('more-toggle', 'More');
  if (state.selectedProvider === 'codex' && !state.live && !$('codex-project').disabled) {
    entries.push(['Project folders', () => panelCommands.get('codex-project')()]);
  }
  if (!$('audio-check-open').hidden && !$('audio-check-open').disabled) {
    entries.push(['Check audio', () => openPanelControl(() => $('audio-check-open').click())]);
  }
  if (!state.busy && !state.requesting && !state.audioBusy && !state.sessionSwitchLocked) {
    entries.push(['New chat', () => act('new'), shortcut('new')]);
    if (state.session.incognito) {
      const { id } = state.session;
      entries.push(['Close incognito chat', () => act('close-chat', id)]);
    } else entries.push(['New incognito chat', () => act('new-incognito')]);
  }
  if (state.busy || state.voiceActive) {
    button('send');
  } else if (state.connected && !state.requesting && !state.capturing && !state.live) {
    entries.push(['Send', () => submit(), shortcut('assist')]);
    entries.push([state.session.notes ? 'Update notes' : 'Generate notes', () => openPanelControl(() => submit('notes'))]);
    if (!state.audioBusy) entries.push(['Quick Assist · send screen and speech', () => submit('screen-transcript'), shortcut('screenTranscript')]);
    for (const index of (state.quickReplyDefaults || []).keys()) {
      entries.push([t('Quick reply {index}', { index: index + 1 }), () => act('quick-reply', index), shortcut('quickReply' + (index + 1))]);
    }
  }
  return entries;
}

const commandPalette = window.createArtemioCommandPalette({
  t: key => t(key), getState: () => state, navigate: page => act('open-dashboard', page), commands: paletteCommands,
});
const panelCommands = new Map([
  ['command-palette', () => {
    quickSettings.close();
    if (!$('project-menu').hidden) projectFolders.close(true);
    if (state?.mini && state.compact) return openPanelControl(commandPalette.open);
    commandPalette.open();
  }],
  ['focus-question', () => question.focus()],
  ['find-chat', () => openChatControl(() => {
    projectFolders.close();
    chatViewport.cancelFollow();
    chatSearch.open();
  })],
  ['codex-project', () => openChatControl(projectFolders.open)],
  ['screen', () => act('screen')],
  ['previous-answer', () => chatViewport.navigateAnswer(-1)],
  ['next-answer', () => chatViewport.navigateAnswer(1)],
]);
for (const kind of ['assist', 'latest', 'screen-transcript']) panelCommands.set(kind, () => submit(kind));
window.artemio.onCommand?.(name => {
  if (name?.pointerAt === null) return changeClickRegion(false);
  if (Array.isArray(name?.pointerAt)) return checkPointer({ clientX: name.pointerAt[0], clientY: name.pointerAt[1] });
  if (name?.endLive) return liveView.release(name.endLive);
  if (name?.resumeLive) {
    if (!state) return initialPanel.then(() => state && liveView.resume(name.resumeLive));
    return liveView.resume(name.resumeLive);
  }
  if (document.querySelector('dialog[open]') && !(commandPalette.active && name === 'command-palette')) return;
  if (Number.isInteger(name?.quickReply)) return act('quick-reply', name.quickReply);
  void panelCommands.get(name)?.();
});
window.artemio.onNavigate?.(async view => {
  if (view?.workspace) {
    if (!state) await initialPanel;
    return restoreWorkspace(view.workspace);
  }
  if (state?.compact) await expandPanel();
  if (typeof view?.transcriptEntry === 'string') {
    showTranscriptEntry(view.transcriptEntry);
  } else if (view === 'chat') showChat();
  else focusView(view);
});
function scrollContent(top) {
  if (document.querySelector('dialog[open]') && !explanationDialog.open) return;
  const inTranscript = currentView === 'transcript' || (currentView === 'split' && $('transcript').contains(document.activeElement));
  const content = explanationDialog.open ? $('explanation-content') : $(inTranscript ? 'transcript' : 'content');
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  content.scrollBy({ top, behavior: reduced ? 'instant' : 'smooth' });
}
window.artemio.onScroll?.(scrollContent);
window.artemio.onState(render);
// A full state can also arrive on reload, between these lifecycle events.
let streamBoundary;
window.artemio.onAnswerStart?.(event => { streamBoundary = { ...event, closed: false }; });
window.artemio.onAnswerComplete?.(event => {
  if (!streamBoundary || event.streamId >= streamBoundary.streamId) streamBoundary = { ...event, closed: true };
});
window.artemio.onAnswerDelta?.(({ sessionId, streamId, list, index, offset, chunk }) => {
  if (streamBoundary && (streamId < streamBoundary.streamId || (streamId === streamBoundary.streamId && streamBoundary.closed))) return;
  const session = state?.session;
  if (session?.id !== sessionId || !['messages', 'transcriptReplies'].includes(list)) return;
  const message = session[list]?.[index];
  if (message?.state !== 'working' || message.streamId !== streamId) return;
  // A concurrent snapshot may already include some or all of a batched delta.
  if (message.text.length < offset) {
    const before = state;
    void window.artemio.snapshot().then(s => { if (before === state && s.session?.id === sessionId) render(s); });
    return;
  }
  const tail = chunk.slice(message.text.length - offset);
  if (!tail) return;
  const updated = session[list].slice();
  updated[index] = { ...message, text: message.text + tail };
  state = { ...state, session: { ...session, [list]: updated } };
  if (list === 'messages') chatMessages.renderDelta(state, index);
  if (list === 'transcriptReplies') renderExplanation();
  else if (message.transcriptEntry) {
    const rowIndex = session.transcriptGroups.findIndex(line => line.keys.includes(message.transcriptEntry));
    const reply = $('transcript-lines').children[rowIndex]?.querySelector('.transcript-reply');
    if (reply && !reply.hidden) renderTranscriptReply(reply, updated[index]);
  }
  chatViewport.updateMessageScroll();
});
window.artemio.onLevel(level => {
  recordingView.onLevel(level);
  assistantWave.onLevel(level);
});
const initialPanel = window.artemio.snapshot().then(s => { if (!state && s.session) render(s); });
