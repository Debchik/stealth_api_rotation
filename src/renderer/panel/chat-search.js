window.createArtemioChatSearch = function createChatSearch({ $, t, rowBody, reveal, getSession, getLocale }) {
  // Offscreen messages keep searchable text, never DOM ranges. Only a
  // mounted row needs the text-node offsets used by CSS Highlights.
  const textIndex = new WeakMap();
  const list = $('messages');
  let entries = [], query = '', pattern, total = 0, chatMatchIndex = 0, searchPreviousFocus;
  let highlights;
  function collectBlocks(body, mounted) {
    const blocks = [];
    let text = '', segments = [];
    function finishBlock() {
      if (text) blocks.push({ text, segments });
      text = '';
      segments = [];
    }
    function collect(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (mounted && node.length) segments.push({ node, start: text.length, end: text.length + node.length });
        text += node.data;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || node.matches('[hidden], button, svg, .katex-mathml, .code-block-toolbar, details:not([open])')) return;
      const block = node.matches('address, article, aside, blockquote, br, dd, div, dl, dt, figure, figcaption, h1, h2, h3, h4, h5, h6, hr, li, ol, p, pre, section, table, td, th, ul, .chat-math-display');
      if (block) finishBlock();
      for (const child of node.childNodes) collect(child);
      if (block) finishBlock();
    }
    collect(body);
    finishBlock();
    return blocks;
  }

  function indexRow(row, index) {
    const mounted = row.hasChildNodes();
    const item = getSession().messages[index];
    const saved = textIndex.get(row);
    let blocks;
    if (mounted) {
      const body = row.querySelector(':scope > :is(.text, .markdown)');
      blocks = body ? collectBlocks(body, true) : [];
    } else {
      const key = JSON.stringify([getLocale(), item.role, item.text, item.labelKey, item.transcriptLabel, item.codeVersions, item.state]);
      if (saved?.key === key) blocks = saved.blocks;
      else {
        blocks = collectBlocks(rowBody(index), false);
        textIndex.set(row, { key, blocks });
      }
    }
    const ranges = [];
    let count = 0;
    for (const { text, segments } of blocks) {
      let first = 0;
      for (const match of text.matchAll(pattern)) {
        count++;
        if (!mounted) continue;
        const start = match.index, end = start + match[0].length;
        while (segments[first].end <= start) first++;
        let last = first;
        while (segments[last].end < end) last++;
        const range = document.createRange();
        range.setStart(segments[first].node, start - segments[first].start);
        range.setEnd(segments[last].node, end - segments[last].start);
        highlights.add(range);
        ranges.push(range);
      }
    }
    return { row, count, ranges };
  }

  function release(index) {
    const entry = entries[index];
    if (!entry) return;
    for (const range of entry.ranges) {
      highlights.delete(range);
      CSS.highlights.get('chat-current-match')?.delete(range);
    }
    entry.ranges = [];
  }

  function refresh(row, index) {
    if (!query || entries[index]?.row !== row) return;
    release(index);
    total -= entries[index].count;
    entries[index] = indexRow(row, index);
    total += entries[index].count;
    chatMatchIndex = Math.min(chatMatchIndex, Math.max(0, total - 1));
    showChatMatch();
  }

  function currentRange(scroll) {
    let offset = chatMatchIndex;
    for (const [index, entry] of entries.entries()) {
      if (offset >= entry.count) { offset -= entry.count; continue; }
      if (scroll && !entry.ranges.length) reveal(entry.row);
      return entries[index].ranges[offset];
    }
  }

  function showChatMatch(scroll = false) {
    const status = $('chat-search-count');
    const label = total ? t('{current} of {total}', { current: chatMatchIndex + 1, total })
      : $('chat-search-input').value.trim() ? t('No matches') : '';
    if (status.textContent !== label) status.textContent = label;
    $('chat-search-prev').disabled = $('chat-search-next').disabled = total < 2;
    const active = currentRange(scroll);
    if (!active) {
      CSS.highlights.delete('chat-current-match');
      return;
    }
    const highlight = new Highlight(active);
    highlight.priority = 1;
    CSS.highlights.set('chat-current-match', highlight);
    if (!scroll) return;

    const rect = active.getClientRects()[0];
    if (!rect) return;
    const content = $('content');
    content.scrollTop += rect.top - content.getBoundingClientRect().top - (content.clientHeight - rect.height) / 2;
    const scroller = active.startContainer.parentElement.closest('pre, table, .chat-math-display');
    if (scroller && scroller.scrollWidth > scroller.clientWidth) {
      const bounds = scroller.getBoundingClientRect();
      if (rect.left < bounds.left || rect.right > bounds.right) {
        scroller.scrollLeft += rect.left - bounds.left - scroller.clientWidth / 4;
      }
    }
  }

  function updateChatSearch(reset = false, changedIndex) {
    if ($('chat-search').hidden) return;
    const value = searchInput.value.trim();
    if (value === query && changedIndex !== undefined && entries.length === list.children.length) {
      if (value) refresh(list.children[changedIndex], changedIndex);
      return;
    }
    query = value;
    entries = [];
    total = 0;
    highlights = new Highlight();
    if (query) {
      pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
      entries = Array.from(list.children, indexRow);
      for (const entry of entries) total += entry.count;
    }
    chatMatchIndex = reset ? 0 : Math.min(chatMatchIndex, Math.max(0, total - 1));
    CSS.highlights.set('chat-match', highlights);
    showChatMatch(reset);
  }

  function stepChatMatch(step) {
    if (!total) return;
    chatMatchIndex = (chatMatchIndex + step + total) % total;
    showChatMatch(true);
  }

  function open() {
    if ($('chat-search').hidden) searchPreviousFocus = document.activeElement;
    $('chat-search').hidden = false;
    searchInput.focus();
    searchInput.select();
  }

  function closeChatSearch(restoreFocus = false) {
    if ($('chat-search').hidden) return;
    $('chat-search').hidden = true;
    $('chat-search-input').value = '';
    $('chat-search-count').textContent = '';
    $('chat-search-prev').disabled = $('chat-search-next').disabled = true;
    CSS.highlights.delete('chat-match');
    CSS.highlights.delete('chat-current-match');
    entries = [];
    query = '';
    highlights = undefined;
    total = 0;
    chatMatchIndex = 0;
    if (restoreFocus) {
      const target = searchPreviousFocus?.isConnected && searchPreviousFocus !== document.body ? searchPreviousFocus : $('question');
      target.focus({ preventScroll: true });
      if (document.activeElement !== target) $('question').focus({ preventScroll: true });
    }
    searchPreviousFocus = undefined;
  }

  const searchInput = $('chat-search-input');
  searchInput.oninput = () => updateChatSearch(true);
  $('chat-search-prev').onclick = () => stepChatMatch(-1);
  $('chat-search-next').onclick = () => stepChatMatch(1);
  $('chat-search-close').onclick = () => closeChatSearch(true);

  function handleKey(event) {
    if (!$('chat-search').hidden && event.key === 'Escape') {
      event.preventDefault();
      closeChatSearch(true);
      return true;
    }
    if (event.target === searchInput && event.key === 'Enter') {
      event.preventDefault();
      stepChatMatch(event.shiftKey ? -1 : 1);
      return true;
    }
    return false;
  }

  return { open, refresh, release, close: closeChatSearch, update: updateChatSearch, handleKey };
};
