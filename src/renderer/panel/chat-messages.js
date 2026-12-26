window.createArtemioChatMessages = function createChatMessages({
  $, act, getLocale, getState, t, escape, markdown, renderStream, providerName, imageThumbnail, imagePreview, codeBlocks, copyWithFeedback, copyIcon, onRender,
}) {
  const { modeName, count, renderMessage, chatMessageText } = ArtemioI18n;
  const container = $('messages');
  const memory = $('memory-dialog');
  const body = $('memory-body');
  let destination;

  function updateMemoryCounter() {
    window.ArtemioControls.updateNoteLength(body, $('memory-count'), $('memory-limit'), $('memory-save'));
  }

  function copyableText(message) {
    if (message.role !== 'assistant') return message.text;
    const { text, choices } = ArtemioAnswerVoice.answerParts(message.text);
    return choices.length ? [text, ...choices.map((choice, index) => (index + 1) + '. ' + choice)].filter(Boolean).join('\n') : message.text;
  }

  function openMemory(state, index) {
    const selection = window.getSelection?.();
    const answer = container.children[index].querySelector('.markdown');
    const selected = selection?.rangeCount && answer.contains(selection.getRangeAt(0).commonAncestorContainer)
      ? selection.toString().trim() : '';
    const profile = state.materialProfiles.find(p => p.id === state.materialProfileId);
    destination = { sessionId: state.session.id, profileId: profile.id };
    $('memory-title').textContent = t('Save to the knowledge base for “{name}”', { name: profile.name });
    $('memory-name').value = '';
    $('memory-error').textContent = '';
    body.value = selected || copyableText(state.session.messages[index]);
    updateMemoryCounter();
    memory.showModal();
    body.focus();
  }
  body.oninput = () => {
    $('memory-error').textContent = '';
    updateMemoryCounter();
  };
  $('memory-cancel').onclick = () => memory.close();
  memory.onclose = () => {
    destination = undefined;
    body.readOnly = $('memory-name').readOnly = false;
    body.value = $('memory-name').value = '';
  };
  $('memory-form').onsubmit = async event => {
    event.preventDefault();
    if (!destination || $('memory-save').disabled) return;
    const target = destination;
    body.readOnly = $('memory-name').readOnly = $('memory-save').disabled = true;
    const result = await act('save-memory', { ...target, name: $('memory-name').value, text: body.value });
    if (target !== destination) return;
    if (result.ok) memory.close();
    else {
      body.readOnly = $('memory-name').readOnly = false;
      $('memory-error').textContent = result.error;
      updateMemoryCounter();
    }
  };
  let displayedSession, messagesKey = '', popup;

  function closePopup() {
    if (popup?.isConnected) popup.hidePopover();
    popup = undefined;
  }
  $('content').addEventListener('scroll', closePopup);

  function messageImages(message) {
    return message?.images?.length ? message.images : message?.image ? [{ preview: message.image, source: 'screen' }] : [];
  }

  function answerVersionNav({ versionIndex, versionCount }, messageIndex) {
    if (!(versionCount > 1)) return '';
    const arrow = (step, glyph, label, disabled) => {
      const description = escape(t(label));
      return `<button type="button" data-answer-index="${messageIndex}" data-answer-version-step="${step}" aria-label="${description}" title="${description}" ${disabled ? 'disabled' : ''}>${glyph}</button>`;
    };
    return `<div class="response-version-nav" role="group" aria-label="${escape(t('Answer versions'))}">
      ${arrow(-1, '‹', 'Previous answer version', versionIndex === 0)}
      <span class="response-version-count" aria-live="polite">${versionIndex + 1}/${versionCount}</span>
      ${arrow(1, '›', 'Next answer version', versionIndex === versionCount - 1)}
    </div>`;
  }

  function responseProvider(message, index) {
    const name = message.live ? 'GPT Live' : message.provider ? providerName(message.provider) : '';
    const model = escape(message.model);
    if (!Number.isFinite(message.responseTiming?.totalMs)) {
      return name ? `<span class="response-provider" title="${model}">${escape(name)}</span>` : '';
    }
    const id = `response-timing-${index}`;
    const title = t('Response time');
    const label = escape([name || message.model, title].filter(Boolean).join(' · '));
    return `<button type="button" class="response-provider" popovertarget="${id}" data-timing="${index}"
        aria-label="${label}" title="${escape([message.model, title].filter(Boolean).join(' · '))}">
        ${escape(name || message.model || title)}<svg aria-hidden="true" viewBox="0 0 12 12"><path d="m3 4.5 3 3 3-3"/></svg>
      </button>
      <div id="${id}" class="response-timing" popover="auto" role="group" aria-label="${label}"></div>`;
  }

  function timingContent({ responseTiming: timing, model }, id) {
    const duration = ms => t('{seconds} s', { seconds: ms / 1000 });
    const speech = Number.isFinite(timing.speechTotalMs);
    // Display measurements start with the request, even when the last utterance ended earlier.
    const offset = speech ? timing.speechTotalMs - timing.totalMs : 0;
    const fromStart = ms => Number.isFinite(ms) ? ms + offset : undefined;
    const first = fromStart(timing.firstPaintMs);
    const full = fromStart(timing.fullPaintMs);
    const measured = Number.isFinite(first) || Number.isFinite(full);
    const metric = (key, ms) => Number.isFinite(ms) ? `<dt>${t(key)}</dt><dd>${duration(ms)}</dd>` : '';
    const display = measured ? `
      <p>${t(speech ? 'Measured from the end of the last utterance.' : 'Measured from when the request was submitted.')}</p>
      <dl>${metric('First words on screen', first)}${metric('Full answer on screen', full)}</dl>
      ${full > first ? `<p>${t('The rest of the answer took another {duration} to appear.', { duration: duration(full - first) })}</p>` : ''}`
      : `<p>${t('Display time was not recorded.')}</p>`;
    const row = (key, start, end) => `<tr><th scope="row">${t(key)}</th>
      <td>${Number.isFinite(start) ? duration(start) : '—'}</td><td>${duration(end)}</td></tr>`;
    const received = `<table>
      <thead><tr><th scope="col">${t('Measured from')}</th><th scope="col">${t('First words')}</th><th scope="col">${t('Full response')}</th></tr></thead>
      <tbody>${speech ? row('From speech end', timing.speechFirstMs, timing.speechTotalMs) : ''}
        ${row('From request', timing.firstMs, timing.totalMs)}</tbody>
      </table>`;
    const heading = t('When Artёmio received the answer');
    const review = timing.reviewMs ? t('Time spent on confirmation ({duration}) is excluded.', { duration: duration(timing.reviewMs) }) : '';
    return `<div class="timing-header"><strong>${t('Response time')}</strong><span>${escape(model)}</span>
        <button type="button" popovertarget="${id}" popovertargetaction="hide" aria-label="${t('Close')}">×</button></div>
      ${display}
      ${review ? `<p>${review}</p>` : ''}
      ${measured ? `<details><summary>${heading}</summary>${received}</details>` : `<strong>${heading}</strong>${received}`}`;
  }

  function responseActions(message, index, retry, voice) {
    const buttons = [answerVersionNav(message, index)];
    if (message.text?.trim()) {
      const title = t('Copy response');
      buttons.push(`<button class="response-copy" data-copy="${index}" title="${title}" aria-label="${title}">${copyIcon}</button>`);
      if (message.state === 'completed') {
        const label = escape(t('Save to knowledge base…'));
        const icon = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4Z"/></svg>';
        buttons.push(`<button type="button" class="response-memory" data-remember="${index}" title="${label}" aria-label="${label}" aria-haspopup="dialog">${icon}</button>`);
      }
    }
    if (voice && ArtemioAnswerVoice.answerSpeechText(message)) {
      const title = escape(t('Replay answer'));
      const icon = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M11 5 6 9H3v6h3l5 4V5ZM15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12"/></svg>';
      buttons.push(`<button type="button" class="response-speak" data-speak="${index}" title="${title}" aria-label="${title}">${icon}</button>`);
    }
    if (retry) {
      const title = t('Response actions');
      const id = 'response-actions-' + index;
      buttons.push(`<div class="response-more">
        <button type="button" popovertarget="${id}" aria-label="${title}" title="${title}">···</button>
        <div id="${id}" popover="auto" role="group" aria-label="${title}">
          <button type="button" data-retry="${index}">${t('Retry request')}</button>
          <button type="button" data-fulfill="${index}">${t('Fulfill request anyway')}</button>
        </div>
      </div>`);
    }
    buttons.push(responseProvider(message, index));
    return `<div class="response-actions">${buttons.join('')}</div>`;
  }

  function assistantMarkup(message, index, retry, voice) {
    const { state, text, error } = message;
    const pending = state === 'working';
    const stopped = state === 'failed' || state === 'interrupted';
    let body = '';
    if (pending && text && message.streamId && renderStream) body = '';
    else if (text) body = markdown(ArtemioAnswerVoice.answerParts(text, pending).text, pending);
    else if (!pending && !stopped) body = `<p>${t('Nothing to add right now.')}</p>`;
    const detection = message.detectedQuestion && Number.isInteger(message.questionConfidence)
      ? '<div class="detected-question"><strong>' + escape(t('Question · {score}% confidence', { score: message.questionConfidence })) +
        '</strong> ' + escape(message.detectedQuestion) + '</div>' : '';
    const content = detection + `<div class="markdown">${body}</div>`;
    if (pending) return content;
    let notice = '';
    if (stopped) {
      const fallback = state === 'failed' ? 'Something went wrong. Try again.' : 'Answer stopped';
      const reason = escape(renderMessage(t, error || fallback));
      notice = `<div class="message-state">${reason}</div>`;
    }
    return content + notice + responseActions(message, index, retry, voice);
  }

  function requestInfo({ context, prompt }, locale) {
    const { mode: name, modeDefaultName: defaultName, smart, screen, transcriptCount } = context;
    const summary = [];
    if (screen) summary.push(t('Viewed screen'));
    summary.push(count(locale, transcriptCount, 'transcript segments'), escape(modeName(t, { name, defaultName })));
    if (smart) summary.push(t('Smart'));
    const heading = `<summary>${summary.join(' · ')}</summary>`;
    const folders = context.projectFolders?.length
      ? [t('Project folders'), ...context.projectFolders, ''].join('\n') + '\n' : '';
    return `<details class="request-context">${heading}<pre>${escape(folders + (prompt || ''))}</pre></details>`;
  }

  function userMarkup(message, index, details, locale) {
    const { context } = message;
    const output = [`<div class="text">${escape(chatMessageText(t, message))}</div>`];
    if (details && context) output.push(requestInfo(message, locale));

    const attachments = [];
    const images = messageImages(message).map((image, position) => {
      const attributes = `data-preview-message="${index}" data-image-index="${position}"`;
      return imageThumbnail(image, position, attributes);
    }).join('');
    if (images) attachments.push(`<div class="message-images">${images}</div>`);
    if (context?.attachedDocuments?.length) {
      const documents = context.attachedDocuments.map(name => {
        const label = escape(name);
        return `<li title="${label}">${window.ArtemioFileIcon(name)}${label}</li>`;
      });
      attachments.push(`<ul class="message-documents" aria-label="${t('Attached documents')}">${documents.join('')}</ul>`);
    }
    if (attachments.length) output.push(`<div class="message-attachments">${attachments.join('')}</div>`);

    if (context?.knowledgeSources?.length) {
      const sources = context.knowledgeSources.map(({ id, name, number, memory }) => {
        const label = t(memory ? '[{id}] {name} · note' : '[{id}] {name} · excerpt {number}', { id, name, number });
        return `<li>${escape(label)}</li>`;
      });
      const heading = `<summary>${t('Knowledge base sources')}</summary>`;
      output.push(`<details class="request-context knowledge-sources">${heading}<ul>${sources.join('')}</ul></details>`);
    }
    return output.join('');
  }

  function messageElement(index, role, latest) {
    const existing = container.children[index];
    const article = existing ?? document.createElement('article');
    if (!existing) container.appendChild(article);
    article.className = 'message ' + role;
    if (!latest) article.style.minHeight = '';
    return article;
  }

  function updateResponseControls(article, replacement) {
    // The Markdown subtree owns selection, scroll and code controls across updates.
    for (const selector of ['.message-state', '.response-actions', '.response-choices', '.code-evaluation']) {
      const current = article.querySelector(selector);
      const incoming = replacement.querySelector(selector);
      current?.remove();
      if (incoming) article.appendChild(incoming);
    }
  }

  function restoreVersionFocus(nav, step) {
    if (step) {
      const selector = `[data-answer-version-step="${step}"]:enabled`;
      const button = nav.querySelector(selector) || nav.querySelector('button:enabled');
      button?.focus({ preventScroll: true });
    }
    nav.scrollIntoView({ block: 'nearest' });
  }

  function evaluationView(result) {
    const section = document.createElement('section');
    section.className = 'code-result code-evaluation';
    section.setAttribute('aria-live', 'polite');
    const statuses = {
      success: 'Execution completed', failed: 'Execution failed', running: 'Running code…', cancelled: 'Execution cancelled',
      'timed-out': 'Execution timed out', 'memory-limit': 'Memory exceeded 512 MiB', 'output-limit': 'Output exceeded 64 KB',
      'not-run': 'Could not verify or run one complete code block in the original language.',
      'different-output': 'Output differs between runs. Times cannot be compared.',
    };
    const header = document.createElement('div');
    header.className = 'code-result-header';
    const title = result.baseline ? 'Original code' : result.action === 'tests' ? 'Tests' : 'Optimize';
    header.textContent = t(title) + ' · ' + t(statuses[result.status]);
    if (result.before != null) header.textContent += ' · ' +
      t('Median of 3 runs including startup and compilation: {before} → {after} ms', { before: result.before, after: result.after });
    else if (result.executionTimeMs != null) header.textContent += ' · ' + t('{time} ms', { time: result.executionTimeMs });
    if (result.status === 'running') {
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.textContent = t('Cancel');
      cancel.onclick = () => act('cancel-run-code');
      header.append(cancel);
    }
    section.append(header);
    for (const stream of ['stdout', 'stderr']) {
      if (!result[stream]) continue;
      const pre = document.createElement('pre');
      pre.className = 'code-' + stream;
      pre.textContent = result[stream];
      section.append(pre);
    }
    return section;
  }

  function renderResponse(article, message, index, options) {
    const holder = document.createElement('div');
    holder.innerHTML = assistantMarkup(message, index, options.retry, options.voice);
    if (message.state === 'completed') {
      if (message.codeEvaluation) holder.append(evaluationView(message.codeEvaluation));
      const choices = ArtemioAnswerVoice.validSuggestions(message.suggestions)
        ? message.suggestions : ArtemioAnswerVoice.answerParts(message.text || '').choices;
      if (choices.length) {
        const group = document.createElement('div');
        group.className = 'response-choices';
        choices.forEach((value, slot) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'response-choice';
          button.textContent = (slot + 1) + '. ' + value;
          button.title = (getState().linux || getState().windows ? 'Alt+' : 'Ctrl+') + (slot + 1);
          button.onclick = () => {
            const s = getState();
            if (s.session.id === options.sessionId && !s.busy && !s.requesting && s.connected && !s.live) {
              return act('ask', { kind: 'assist', fromAnswer: true, text: value });
            }
          };
          group.appendChild(button);
        });
        holder.appendChild(group);
      }
    }
    const current = article.querySelector('.markdown');
    const incoming = holder.querySelector('.markdown');
    if (message.state === 'working' && message.text && message.streamId && renderStream) {
      if (!current) article.replaceChildren(...holder.childNodes);
      else {
        updateResponseControls(article, holder);
        const detection = holder.querySelector('.detected-question');
        if (detection && !article.querySelector('.detected-question')) current.before(detection);
      }
      renderStream(current || incoming, ArtemioAnswerVoice.answerParts(message.text, true).text, message.streamId);
      return;
    }
    const key = options.locale + '\n' + incoming.innerHTML;
    const changed = codeBlocks.prepare(article, incoming, key, options.sessionId, index, message, current !== null && !current.querySelector('.stream-tail'));
    if (changed) window.renderArtemioMath?.(incoming);
    if (!current) {
      article.replaceChildren(...holder.childNodes);
      return;
    }
    const before = article.querySelector('.response-version-count');
    const after = holder.querySelector('.response-version-count');
    const switched = before && after && before.textContent !== after.textContent;
    const focus = article.contains(document.activeElement) ? document.activeElement.dataset.answerVersionStep : undefined;
    const beforeQuestion = article.querySelector('.detected-question');
    const nextQuestion = holder.querySelector('.detected-question');
    if (beforeQuestion?.textContent !== nextQuestion?.textContent) {
      beforeQuestion?.remove();
      if (nextQuestion) current.before(nextQuestion);
    }
    if (changed) current.replaceChildren(...incoming.childNodes);
    updateResponseControls(article, holder);
    if (switched) restoreVersionFocus(after.parentElement, focus);
  }

  function retryAllowed(session, index, lastTurn) {
    const preceding = session.messages[index - 1];
    if (preceding?.role === 'user' && !preceding.transcriptQuote) return true;
    return index === lastTurn && Boolean(session.lastPreparedRequest);
  }

  function render(snapshot) {
    const { session, preferences, windows, linux } = snapshot;
    if (memory.open && (destination?.sessionId !== session.id || destination.profileId !== snapshot.materialProfileId)) memory.close();
    const { messages, id } = session;
    const locale = getLocale();
    const details = preferences?.showRequestDetails;
    const voice = !snapshot.live && Boolean(preferences?.speakAnswers) && !windows && !linux;
    const key = JSON.stringify([id, messages, details, voice, !!snapshot.live, locale]);
    if (key === messagesKey) return;
    if (displayedSession !== id) {
      codeBlocks.close();
      container.replaceChildren();
      displayedSession = id;
      imagePreview.close(false);
    }
    $('welcome').hidden = messages.length > 0;
    const lastTurn = messages.findLastIndex(item => !item.transcriptQuote);
    for (const [index, item] of messages.entries()) {
      const node = messageElement(index, item.role, index + 1 === messages.length);
      const assistant = item.role === 'assistant';
      const retry = assistant && !item.live && !snapshot.live && retryAllowed(session, index, lastTurn);
      const fingerprint = JSON.stringify([item, details, retry, assistant && voice, locale]);
      if (node.dataset.signature === fingerprint) continue;
      if (item.role === 'user') node.innerHTML = userMarkup(item, index, details, locale);
      else renderResponse(node, item, index, { retry, voice, locale, sessionId: id });
      node.dataset.signature = fingerprint;
    }
    while (messages.length < container.children.length) container.lastElementChild.remove();
    onRender(session);
    messagesKey = key;
  }

  // Keep the text selection while clicking the bookmark next to a reply.
  container.addEventListener('mousedown', event => {
    if (event.target.closest('.response-actions > [data-remember]')) event.preventDefault();
  });
  container.onclick = async event => {
    const state = getState();
    const remember = event.target.closest('#messages > .message.assistant > .response-actions > [data-remember]');
    if (remember) return openMemory(state, Number(remember.dataset.remember));
    const trigger = event.target.closest('#messages > .message.assistant > .response-actions > [data-timing], ' +
      '#messages > .message.assistant > .response-actions > .response-more > [popovertarget]');
    if (trigger) {
      const target = trigger.nextElementSibling;
      if (trigger.hasAttribute('data-timing') && !target.hasChildNodes()) {
        target.innerHTML = timingContent(state.session.messages[Number(trigger.dataset.timing)], target.id);
      }
      target.onbeforetoggle = event => { popup = event.newState === 'open' ? target : undefined; };
      return;
    }
    if (codeBlocks.openFor(event.target.closest('.code-language-button'))) return;
    const retry = event.target.closest('#messages > .message.assistant > .response-actions > .response-more > [popover] > button');
    if (retry) {
      closePopup();
      const { fulfill } = retry.dataset;
      return act('retry', {
        sessionId: displayedSession, messageIndex: Number(fulfill ?? retry.dataset.retry),
        ...(fulfill !== undefined && { fulfill: true }),
      });
    }
    const version = event.target.closest('[data-answer-version-step]');
    if (version && !version.disabled) return act('select-answer-version', {
      sessionId: state.session.id, messageIndex: Number(version.dataset.answerIndex), step: Number(version.dataset.answerVersionStep),
    });
    const speakButton = event.target.closest('#messages > .message.assistant > .response-actions > [data-speak]');
    if (speakButton) return act('replay-answer', { sessionId: state.session.id, index: Number(speakButton.dataset.speak) });
    const thumbnail=event.target.closest('[data-preview-message]');
    if(thumbnail) {
      const index=Number(thumbnail.dataset.imageIndex);
      const message=state.session.messages[Number(thumbnail.dataset.previewMessage)];
      await imagePreview.show(messageImages(message)[index],index);
      return;
    }
    const copyCode = codeBlocks.copyFor(event.target.closest('.code-copy'));
    if (copyCode) return copyCode;
    const button = event.target.closest('[data-copy]');
    if (button) return copyWithFeedback(button, copyableText(state.session.messages[Number(button.dataset.copy)]), 'Copy response', 'Response copied');
  };

  function choiceShortcut(event) {
    const useAlt = getState()?.windows || getState()?.linux;
    if (event.repeat || event.metaKey || event.shiftKey || (useAlt ? !event.altKey || event.ctrlKey : !event.ctrlKey || event.altKey)) return;
    if (event.target?.closest?.('input,textarea,select,[contenteditable],dialog')) return;
    const slot = /^(?:Digit|Numpad)?([1-9])$/.exec(event.code || event.key)?.[1];
    if (!slot) return;
    const choice = container.lastElementChild?.querySelectorAll('.response-choice')[Number(slot) - 1];
    if (choice && !choice.disabled) { event.preventDefault(); choice.click(); }
  }

  function renderDelta(snapshot, index) {
    const article = container.children[index];
    if (!article) return render(snapshot);
    const message = snapshot.session.messages[index];
    messagesKey = '';
    delete article.dataset.signature;
    const body = article.querySelector('.markdown');
    if (renderStream && body) renderStream(body, ArtemioAnswerVoice.answerParts(message.text, true).text, message.streamId);
    else renderResponse(article, message, index, { locale: getLocale(), sessionId: snapshot.session.id });
    onRender(snapshot.session);
  }

  return { render, renderDelta, choiceShortcut, closePopup, get popupOpen() { return !!popup?.isConnected; } };
};
