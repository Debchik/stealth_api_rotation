// Keep one lightweight article per entry so keyboard navigation, scroll range
// and provider message indices stay stable. Mount the expensive contents only
// near the viewport. The last few entries are always ready for streaming.
window.createArtemioVirtualRows = function createVirtualRows(root, list, draw, release) {
  const tracked = new Map();
  const deferred = new Set();
  const observer = typeof IntersectionObserver === 'function' && new IntersectionObserver(entries => {
    const above = [];
    for (const { target: row, isIntersecting, boundingClientRect: rect } of entries) {
      if (!tracked.has(row) || row.parentElement !== list) continue;
      if (isIntersecting) {
        if (deferred.has(row) && rect.bottom < root.getBoundingClientRect().top) above.push([row, rect.height]);
        reveal(row);
      } else if (rect.height && !deferred.has(row) && canPark(row)) {
        park(row, rect.height);
      }
    }
    // Both scrollers disable scroll anchoring. Correct estimates above the reader.
    if (above.length) root.scrollTop += above.reduce((total, [row, height]) =>
      total + row.getBoundingClientRect().height - height, 0);
  }, { root, rootMargin: '900px 0px' });

  function canPark(row) {
    return !row.contains(document.activeElement) && !window.getSelection()?.containsNode(row, true) &&
      !row.querySelector('details[open], :popover-open, .screen-moment, .return-to-note, [aria-expanded="true"], .code-result:not([hidden])') &&
      !(document.getElementById('code-language-dialog')?.open && row.querySelector('.code-block'));
  }

  function park(row, height) {
    release(row, tracked.get(row));
    row.replaceChildren();
    row.style.height = height + 'px';
    deferred.add(row);
  }

  function reveal(row) {
    if (!deferred.delete(row)) return;
    row.style.height = '';
    draw(row, tracked.get(row));
  }

  function forget(row) {
    if (tracked.delete(row)) observer.unobserve(row);
    if (deferred.delete(row)) row.style.height = '';
  }

  function ready(row, index, length, estimate, pinned = false) {
    if (!observer || length < 96 || index >= length - 8 || pinned) {
      forget(row);
      return true;
    }
    if (!tracked.has(row)) {
      tracked.set(row, index);
      observer.observe(row);
      if (!row.hasChildNodes() || (root.hidden && canPark(row))) park(row, estimate);
    }
    return !deferred.has(row);
  }

  function clear() {
    if (observer) observer.disconnect();
    tracked.clear();
    deferred.clear();
  }

  list.addEventListener('focusin', event => reveal(event.target.closest('article')), true);
  return { ready, reveal, forget, clear, enabled: !!observer };
};

window.createArtemioChatViewport = function createChatViewport({ $, isCompact, isCurrentView, hasSession, ensureChatView, expand, revealMessage }) {
  const scroller = $('content');
  const list = $('messages');
  const jump = $('jump-latest');
  const previous = $('previous-answer');
  const next = $('next-answer');
  const lines = $('transcript-lines');
  const attachments = $('attachment');
  const inset = 6;
  const verticalSpacing = 18;
  let currentTurn;
  let index = -1;
  let needsPosition = false;

  const visible = () => isCurrentView() && !isCompact();
  const answers = () => Array.from(list.querySelectorAll('.message.assistant'));

  // One entry point per log for region navigation. The actions inside a row
  // keep their native Tab order, including links, disclosure buttons and code.
  const rowSelector = '#messages > article, #transcript-lines > article';
  const currentRows = new Map();
  function setCurrent(root, row) {
    const old = currentRows.get(root);
    if (row === old) return;
    if (old) old.tabIndex = -1;
    if (row) row.tabIndex = 0;
    currentRows.set(root, row);
  }

  function plainKey(event) {
    return !event.defaultPrevented && !event.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
  }

  function moveInLog(event) {
    if (!plainKey(event)) return;
    const { target, key } = event;
    const row = target.closest(rowSelector);
    if (!row || target.closest('[popover], .diagram, .code-block, [contenteditable]')) return;
    if (target !== row && !target.matches('button, summary, .transcript-text')) return;
    if (key === 'Escape' && target !== row) {
      if (typeof document.body.hidePopover === 'function' && document.querySelector(':popover-open')) return;
      const details = target.closest('details[open]');
      event.preventDefault();
      if (details) details.open = false;
      (details?.querySelector('summary') || row).focus();
      return;
    }
    if (key === 'Enter' && target === row) {
      for (const action of row.querySelectorAll('button, summary, a[href]')) {
        if (action.closest('[popover]') || !window.ArtemioKeyboard.available(action)) continue;
        action.focus();
        // A locked branch, for example, is inert in CSS.
        if (document.activeElement === action) {
          event.preventDefault();
          break;
        }
      }
      return;
    }
    const root = row.parentElement;
    let destination;
    if (key === 'ArrowUp') destination = row.previousElementSibling;
    else if (key === 'ArrowDown') destination = row.nextElementSibling;
    else if (key === 'Home') destination = root.firstElementChild;
    else if (key === 'End') destination = root.lastElementChild;
    else return;
    event.preventDefault();
    if (!destination) return;
    setCurrent(root, destination);
    destination.focus({ preventScroll: true });
    destination.scrollIntoView?.({ block: 'nearest' });
  }
  for (const root of [list, lines]) {
    root.addEventListener('keydown', moveInLog);
    root.addEventListener('focusin', ({ target }) => {
      const row = target.closest(rowSelector);
      if (!row) return;
      setCurrent(root, row);
      if (root !== list) return;
      cancelFollow();
      const answer = row.classList.contains('assistant') ? row : row.nextElementSibling;
      if (answer?.classList.contains('assistant')) {
        index = answers().indexOf(answer);
        renderAnswerNav();
      }
    });
  }

  attachments.addEventListener('keydown', event => {
    if (!plainKey(event)) return;
    const chip = event.target.closest('.attachment-chip');
    if (!chip) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      if (!event.repeat) chip.querySelector('[data-remove-image]').click();
      return;
    }
    let adjacent;
    if (event.key === 'ArrowLeft') adjacent = chip.previousElementSibling;
    else if (event.key === 'ArrowRight') adjacent = chip.nextElementSibling;
    else if (event.key === 'Home') adjacent = attachments.firstElementChild;
    else if (event.key === 'End') adjacent = attachments.lastElementChild;
    else return;
    event.preventDefault();
    adjacent?.querySelector(event.target.matches('[data-remove-image]') ? '[data-remove-image]' : 'button').focus();
  });

  let sessionId, previousGroups, readingMessage;
  function preserveFocus(session) {
    const sameSession = sessionId === session.id;
    sessionId = session.id;
    const active = document.activeElement;
    const scope = active?.closest(rowSelector + ', #attachment > .attachment-chip, #notes-content');
    readingMessage = sameSession && list.contains(active);
    const chip = scope?.parentElement === attachments;
    const file = chip && scope.querySelector('[data-remove-image]').dataset.removeImage;
    const position = chip && Array.prototype.indexOf.call(attachments.children, scope);
    const line = currentRows.get(lines);
    const keepLine = sameSession && line && (scope === line || line !== lines.lastElementChild);
    const entry = keepLine && previousGroups?.[line.dataset.transcriptIndex]?.keys[0];
    previousGroups = session.transcriptGroups;
    const expanded = active?.closest('details')?.open;
    const peers = root => Array.from(root.querySelectorAll('button, summary, a[href], [tabindex], .transcript-text'))
      .filter(el => el.localName === active.localName && el.className === active.className);
    const action = scope && scope !== active ? peers(scope).indexOf(active) : -1;

    return () => {
      readingMessage = false;
      // A new speech fragment can regroup earlier utterances. Follow the
      // original utterance by key, even if its row number has changed.
      if (!line?.isConnected || !sameSession) {
        const row = entry ? previousGroups.findIndex(group => group.keys.includes(entry)) : -1;
        setCurrent(lines, lines.children[row] || lines.lastElementChild);
      }
      if (!scope || !sameSession || (document.activeElement !== active && document.activeElement !== document.body)) return;
      if (active.isConnected && !active.disabled && !active.closest('[hidden], [inert]')) return;
      let replacement = scope;
      if (chip) {
        replacement = Array.from(attachments.children).find(item => item.querySelector('[data-remove-image]').dataset.removeImage === file)
          || attachments.children[position] || attachments.lastElementChild;
      } else if (scope === line) replacement = currentRows.get(lines);
      else if (!scope.isConnected) replacement = list.lastElementChild;
      const control = replacement && action >= 0 && peers(replacement)[action];
      if (control && !control.disabled && !control.closest('[hidden], [popover]')) {
        const details = control.closest('details');
        if (details && expanded) details.open = true;
        if (control.matches('.transcript-text')) control.tabIndex = -1;
        control.focus({ preventScroll: true });
      } else if (chip || !replacement) (replacement?.querySelector('button') || $('question')).focus();
      else if (replacement.id === 'notes-content') $('session-notes-title').focus();
      else replacement.focus({ preventScroll: true });
      if (chip || scope === line) document.activeElement.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    };
  }

  function questionFor(answer) {
    const sibling = answer?.previousElementSibling;
    return sibling?.classList.contains('user') ? sibling : null;
  }

  function align(node, extra = 0) {
    if (!node) {
      scroller.scrollTop = 0;
      return;
    }
    const distance = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTop += distance - (inset + extra);
  }

  function updateMessageScroll() {
    const remaining = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    // The last 12px are the chat's bottom padding, not another message.
    const show = visible() && remaining > 12;
    if (jump.hidden !== !show) jump.hidden = !show;
  }

  // Recalculate available space on every resize. Only a new turn may move the
  // reader, and only once the panel has a measurable height.
  function layout() {
    if (!visible()) return updateMessageScroll();
    const height = scroller.clientHeight;
    const answer = list.lastElementChild;
    const question = questionFor(answer);
    const length = question?.offsetHeight || 0;
    const images = question?.querySelector('.message-attachments')?.offsetHeight || 0;
    const allowance = Math.round(height / 4) + images;
    const shown = Math.min(length, allowance);
    if (answer?.classList.contains('assistant')) {
      const room = height - shown - verticalSpacing;
      answer.style.minHeight = Math.max(room, 0) + 'px';
    }
    if (needsPosition && height > 0) {
      if (question && length <= allowance) align(question);
      else align(answer, shown);
      needsPosition = false;
    }
    updateMessageScroll();
  }

  function cancelFollow() { needsPosition = false; }

  function followLatestMessage() {
    setCurrent(list, list.lastElementChild);
    renderAnswerNav({ latest: true });
    needsPosition = true;
    layout();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(layout);
  }

  function renderAnswerNav({ latest = false } = {}) {
    const count = answers().length;
    if (latest) index = count - 1;
    previous.disabled = index <= 0;
    next.disabled = index + 1 >= count;
    $('answer-count').textContent = count ? [index + 1, count].join(' / ') : '';
    $('answer-nav').hidden = !count || !isCurrentView();
  }

  // After scrolling by hand, the arrows should continue from the turn being read.
  // Measure only at rest, and include each question in its answer's reading area.
  function syncVisibleAnswer() {
    if (!visible() || needsPosition || !scroller.clientHeight) return;
    const replies = answers();
    if (replies.length < 2) return;
    const top = scroller.getBoundingClientRect().top;
    const startOf = i => (questionFor(replies[i]) || replies[i]).getBoundingClientRect().top;
    // A short answer aligned by the previous/next buttons still owns the counter.
    if (replies[index] && Math.abs(startOf(index) - top - inset) < 1) return;
    const readingLine = top + Math.min(scroller.clientHeight / 3, 80);
    let low = 0, high = replies.length;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (startOf(mid) <= readingLine) low = mid;
      else high = mid;
    }
    if (index !== low) {
      index = low;
      renderAnswerNav();
    }
  }

  function showAnswer(answer) {
    if (!answer?.classList.contains('assistant')) return;
    ensureChatView();
    revealMessage?.(answer);
    revealMessage?.(questionFor(answer));
    cancelFollow();
    setCurrent(list, answer);
    const active = document.activeElement;
    index = answers().indexOf(answer);
    renderAnswerNav();
    if (list.contains(active) || ((active === previous || active === next) && active.disabled)) {
      answer.focus({ preventScroll: true });
    }
    align(questionFor(answer) || answer);
    updateMessageScroll();
  }

  async function navigateAnswer(delta) {
    if (!hasSession()) return;
    const target = index + delta;
    if (target < 0 || target >= answers().length) return;
    if (isCompact()) await expand();
    showAnswer(answers()[target]);
  }

  function renderTurn(session) {
    const key = session.id + ':' + session.messages.length;
    const changed = currentTurn !== key;
    currentTurn = key;
    const reading = readingMessage || list.contains(document.activeElement);
    if (changed && !reading && $('chat-search').hidden) return followLatestMessage();
    if (changed && !reading) setCurrent(list, list.lastElementChild);
    layout();
    renderAnswerNav({ latest: changed && !reading });
  }

  previous.onclick = () => navigateAnswer(-1);
  next.onclick = () => navigateAnswer(1);
  jump.onclick = () => {
    cancelFollow();
    setCurrent(list, list.lastElementChild);
    if (document.activeElement === jump) list.lastElementChild?.focus({ preventScroll: true });
    renderAnswerNav({ latest: true });
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollTo({ behavior: reduced ? 'instant' : 'smooth', top: scroller.scrollHeight });
  };
  scroller.addEventListener('scroll', updateMessageScroll);
  scroller.addEventListener('scrollend', syncVisibleAnswer);
  list.addEventListener('load', layout, true);
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(layout);
    for (const element of [list, scroller]) observer.observe(element);
  }

  return { followLatestMessage, updateMessageScroll, renderAnswerNav, renderTurn, cancelFollow, navigateAnswer, showAnswer, preserveFocus };
};
