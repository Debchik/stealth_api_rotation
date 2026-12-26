window.createArtemioHistoryView = function createHistoryView({ $, act, escape, getLocale, t, providerName, number, onChange }) {
  let snapshot, historyKey = '';
  let editingHistory = false, historyPending = false, historyStatus = '';
  const selectedChats = new Set();
  const transfer = window.createArtemioTransferView({
    $, act, t, number, getLocale,
    onStatus(key) { historyStatus = key; renderHistory(snapshot); },
    onImport(result) {
      editingHistory = false;
      searchSequence++;
      searchStatus = '';
      hits.clear();
      selectedChats.clear();
      profileId = '';
      transcriptOrNotes.checked = false;
      $('history-search').value = '';
      onChange(result);
    },
  });
  const profile = $('history-profile');
  const transcriptOrNotes = $('history-with-transcript-or-notes');
  const hasTranscriptOrNotes = chat => chat.hasTranscript || chat.hasNotes;
  let profileId = '';
  const hits = new Map();
  profile.onchange = () => {
    profileId = profile.value;
    return search();
  };
  transcriptOrNotes.onchange = () => {
    selectedChats.clear();
    renderHistory(snapshot);
  };
  let searchSequence = 0, searchStatus = '';
  let timingSequence = 0, visibleIds = [], visibleChats = [], timingKey;
  const timing = $('history-timing');
  timing.ontoggle = loadTiming;
  async function loadTiming() {
    const sequence = ++timingSequence;
    const container = $('timing-data');
    container.replaceChildren();
    if (!timing.open) return;
    const result = await act('response-statistics', visibleIds);
    if (!timing.open || sequence !== timingSequence || !result.ok) return;
    if (!result.value?.length) {
      container.textContent = t('No on-screen measurements yet.');
      return;
    }
    const table = document.createElement('table');
    const row = (tag, values) => {
      const line = document.createElement('tr');
      for (const value of values) {
        const cell = document.createElement(tag);
        cell.textContent = value;
        line.append(cell);
      }
      table.append(line);
    };
    row('th', ['Model', 'Replies', 'First words on screen', 'Full answer on screen'].map(key => t(key)));
    const duration = item => number(item.median) + ' / ' + number(item.p95);
    for (const item of result.value) row('td', [
      [providerName(item.provider), item.model, t(item.automatic ? 'From speech end' : 'From request')].filter(Boolean).join(' · '),
      number(item.count), duration(item.first), duration(item.full),
    ]);
    const caption = document.createElement('caption');
    caption.textContent = t('Median / 95th percentile in milliseconds');
    table.prepend(caption);
    container.append(table);
  }

  async function search() {
    const sequence = ++searchSequence;
    const query = $('history-search').value.trim();
    selectedChats.clear();
    hits.clear();
    searchStatus = query ? 'Searching history…' : '';
    renderHistory(snapshot);
    if (!query) return;
    const result = await act('search-history', { query, profileId });
    if (sequence !== searchSequence) return;
    searchStatus = result.ok ? '' : 'Could not search history. Try again.';
    if (result.ok) for (const hit of result.value) hits.set(hit.id, hit);
    renderHistory(snapshot);
  }

  // Match the history search's case and е/ё folding. Only the markup we add
  // here is HTML, even if a transcript contains tags or a query contains regex.
  function highlightSnippet(snippet, query) {
    const words = [...new Set(query.split(/\s+/u))].filter(word => word && word.length <= snippet.length);
    if (!words.length) return escape(snippet);
    const terms = words.sort((a, b) => b.length - a.length)
      .map(word => word.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&').replace(/[её]/gi, '[её]'));
    const pattern = new RegExp('(' + terms.join('|') + ')', 'iu');
    return snippet.split(pattern).map((text, i) => i % 2 ? '<mark>' + escape(text) + '</mark>' : escape(text)).join('');
  }

  function renderHistory(s) {
    snapshot = s;
    const locale = getLocale();
    const query = $('history-search').value.trim();
    const profiles = s.materialProfiles || [];
    if (profileId && (profiles.length < 2 || !profiles.some(p => p.id === profileId))) {
      profileId = '';
      return void search();
    }
    profile.parentElement.hidden = profiles.length < 2;
    window.ArtemioControls.setOptions(profile, [['', t('All profiles')], ...profiles.map(p => [p.id, p.name])], profileId);
    profile.disabled = historyPending;
    const scoped = profileId ? s.sessions.filter(chat => chat.materialProfileId === profileId) : s.sessions;
    transcriptOrNotes.parentElement.hidden = !transcriptOrNotes.checked &&
      (!scoped.some(hasTranscriptOrNotes) || scoped.every(hasTranscriptOrNotes));
    transcriptOrNotes.disabled = historyPending;
    const filtered = Boolean(query || profileId || transcriptOrNotes.checked);
    $('history-reset').hidden = !filtered;
    $('history-reset').disabled = historyPending;
    const chats = scoped.filter(chat =>
      (!transcriptOrNotes.checked || hasTranscriptOrNotes(chat)) && (!query || hits.has(chat.id)));
    const visible = new Set(chats.map(chat => chat.id));
    for (const id of selectedChats) if (!visible.has(id)) selectedChats.delete(id);
    const key = JSON.stringify([chats, s.session?.id, locale, editingHistory, query, searchStatus, profileId, transcriptOrNotes.checked, [...hits.values()]]);
    visibleIds = [...visible];
    visibleChats = chats;
    if (timing.open) {
      const measurements = s.session?.messages.map(item => [item.versionIndex, item.responseTiming?.fullPaintMs]);
      const next = JSON.stringify([visibleIds, locale, s.session?.id, measurements]);
      if (timingKey !== next) void loadTiming();
      timingKey = next;
    }
    if (key !== historyKey) {
      historyKey = key;
      $('history-count').textContent = searchStatus ? t('History') : t('Chats · {count}', { count: number(chats.length) });
      const stamp = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
      $('history-list').innerHTML = chats.map(chat => {
        const current = chat.id === s.session?.id;
        const title = chat.title || t('New conversation');
        const date = new Date(chat.createdAt);
        const time = Number.isFinite(date.getTime())
          ? `<time datetime="${date.toISOString()}" title="${escape(date.toLocaleString(locale))}">${escape(stamp.format(date))}</time>` : '';
        const provider = chat.provider && providerName(chat.provider);
        const label = [provider, title].filter(Boolean).join(' · ');
        const meta = [provider, current && t('current'),
          chat.hasTranscript && t('transcript'), chat.hasNotes && t('notes')].filter(Boolean);
        const hit = hits.get(chat.id);
        const source = hit && t(({speech:'Transcript', notes:'Notes', chat:'Chat', title:'Title'})[hit.source]);
        const snippet = hit && hit.source !== 'title'
          ? '<small class="meeting-hit"><span>' + escape(source) + '</span> ' + highlightSnippet(hit.snippet, query) + '</small>' : '';
        const caption = hit ? highlightSnippet(title, query) : escape(title);
        const details = meta.length ? '<small class="history-meta">' + meta.map(item => '<span>' + escape(item) + '</span>').join('') + '</small>' : '';
        const copy = `<span class="history-copy"><span title="${escape(title)}">${caption}</span>${time}${details}${snippet}</span>`;
        const id = escape(chat.id);
        const open = (chat.externalProviders || []).map(provider => `<button class="secondary history-external" data-history-open="${id}" data-provider="${escape(provider)}">${t('Open in {provider}', {provider:providerName(provider)})}</button>`).join('');
        return `<div class="history-row${current ? ' current' : ''}">${editingHistory
          ? `<label class="history-pick"><input type="checkbox" data-history-select="${id}" aria-label="${escape(t('Select {chat}', {chat:label}))}">${copy}</label>`
          : `<button class="history-open" data-session="${id}"${current ? ' aria-current="true"' : ''}>${copy}</button>${open}`}</div>`;
      }).join('') || `<div class="empty" role="status">${t(searchStatus || (filtered ? 'No matching chats.' : 'No saved chats.'))}${
        searchStatus ? '' : '<p class="hint">' + t(filtered ? 'Try a different search or reset the filters.'
          : 'Send a message or start a session to see your chats here.') + '</p>'
      }</div>`;
    }
    $('history-edit').textContent = t(editingHistory ? 'Done' : 'Edit');
    $('history-edit').setAttribute('aria-expanded', String(editingHistory));
    $('history-edit').disabled = historyPending || (!editingHistory && !s.sessions.length);
    $('history-edit-tools').hidden = !editingHistory;
    $('history-search').disabled = historyPending;
    $('export').hidden = editingHistory;
    $('history-export').hidden = $('history-import').hidden = editingHistory;
    $('history-export').disabled = historyPending || !chats.length;
    $('history-import').disabled = historyPending;
    $('history-export-selected').disabled = historyPending || !selectedChats.size;
    $('history-status').hidden = !historyStatus;
    $('history-status').textContent = t(historyStatus);
    const allSelected = chats.length > 0 && selectedChats.size === chats.length;
    $('history-select-all').textContent = t(allSelected ? 'Deselect all' : 'Select all');
    $('history-select-all').disabled = historyPending || !chats.length;
    $('history-delete').disabled = historyPending || !selectedChats.size;
    $('history-selected').textContent = selectedChats.size ? t('Selected {count}', {count:number(selectedChats.size)}) : '';
    for (const box of $('history-list').querySelectorAll('[data-history-select]')) {
      box.checked = selectedChats.has(box.dataset.historySelect);
      box.disabled = historyPending;
    }
    for (const button of $('history-list').querySelectorAll('button')) button.disabled = historyPending;
  }

  $('history-search').oninput = search;
  // Keep the search and results connected without intercepting keys on the filters.
  function navigateResults(event) {
    if (historyPending || event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
        !['ArrowUp', 'ArrowDown', 'Home', 'End', 'Escape'].includes(event.key)) return;
    const search = $('history-search');
    // Keep Home and End available for editing the query.
    const edge = event.key === 'Home' || event.key === 'End';
    if (edge && event.target === search) return;
    if (event.key === 'Escape') {
      if (event.target !== search) {
        event.preventDefault();
        search.focus();
        search.select();
      }
      return;
    }
    const rows = [search, ...$('history-list').querySelectorAll('[data-session], [data-history-select]')];
    const index = rows.indexOf(event.target);
    if (index < 0) return;
    const next = edge ? rows[event.key === 'Home' ? 1 : rows.length - 1]
      : rows[index + (event.key === 'ArrowDown' ? 1 : -1)];
    if (next) {
      event.preventDefault();
      next.focus();
    }
  }
  $('history-search').onkeydown = $('history-list').onkeydown = navigateResults;
  $('history-reset').onclick = () => {
    profileId = '';
    transcriptOrNotes.checked = false;
    $('history-search').value = '';
    $('history-search').focus();
    return search();
  };
  $('history-edit').onclick = () => {
    editingHistory = !editingHistory;
    selectedChats.clear(); historyStatus = '';
    renderHistory(snapshot);
  };
  $('history-select-all').onclick = () => {
    const boxes = [...$('history-list').querySelectorAll('[data-history-select]')];
    if (selectedChats.size === boxes.length) selectedChats.clear();
    else for (const box of boxes) selectedChats.add(box.dataset.historySelect);
    renderHistory(snapshot);
  };
  $('history-list').onchange = event => {
    const box = event.target.closest('[data-history-select]');
    if (!box || historyPending) return;
    if (box.checked) selectedChats.add(box.dataset.historySelect);
    else selectedChats.delete(box.dataset.historySelect);
    renderHistory(snapshot);
  };
  $('history-delete').onclick = async () => {
    if (historyPending || !selectedChats.size) return;
    historyPending = true;
    renderHistory(snapshot);
    try {
      const result = await act('delete-history', [...selectedChats]);
      if (result.ok && result.value) {
        selectedChats.clear();
        if (!result.value.sessions.length) editingHistory = false;
        onChange(result.value);
      }
    } finally { historyPending = false; renderHistory(snapshot); }
  };
  $('history-list').onclick = async event => {
    if (historyPending) return;
    const external = event.target.closest('[data-history-open]');
    const row = event.target.closest('[data-session]');
    if (!external && !row) return;
    historyPending = true; historyStatus = '';
    renderHistory(snapshot);
    try {
      if (external) {
        const result = await act('open-history-chat', {id:external.dataset.historyOpen, provider:external.dataset.provider});
        if (result.ok && result.value === 'terminal') historyStatus = 'Chat opened in Claude Code in Terminal.';
      } else if ((await act('session', row.dataset.session)).ok) {
        const hit = hits.get(row.dataset.session);
        await act('start', hit?.transcriptEntry ? {transcriptEntry:hit.transcriptEntry} : hit?.source === 'notes' ? {notes:true} : undefined);
      }
    } finally { historyPending = false; renderHistory(snapshot); }
  };
  $('export').onclick = () => act('export');
  $('history-export').onclick = () => transfer.exportChats(visibleChats, new Set([snapshot.session?.id]));
  $('history-export-selected').onclick = () => transfer.exportChats(
    snapshot.sessions.filter(chat => selectedChats.has(chat.id)), selectedChats);

  return { render: renderHistory, openProject(id) {
    profileId = snapshot.materialProfiles?.length > 1 ? id : '';
    transcriptOrNotes.checked = false;
    editingHistory = false;
    $('history-search').value = '';
    return search();
  }, refresh() {
    if ($('history-search').value.trim()) void search();
    else if (timing.open) void loadTiming();
  } };
};
