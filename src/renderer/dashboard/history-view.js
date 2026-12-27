window.createArtemioHistoryView = function createHistoryView({ $, act, escape, getLocale, t, providerName, number, onChange }) {
  let snapshot, historyKey = '';
  let editingHistory = false, historyPending = false, historyStatus = '';
  const selectedChats = new Set();
  const transfer = window.createArtemioTransferView({
    $, act, t, number, getLocale,
    onStatus(key) { historyStatus = key; renderHistory(snapshot); },
    onImport(result) {
      editingHistory = false;
      cancelSearch();
      searchStatus = '';
      hits.clear();
      selectedChats.clear();
      profileId = '';
      transcriptOrNotes.checked = false;
      $('history-search').value = '';
      onChange(result);
    },
  });
  const meaningStatus = $('history-meaning-status');
  const profile = $('history-profile');
  const list = $('history-list');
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
  let searchSequence = 0, searchStatus = '', searchTimer;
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
    const row = (target, tag, values) => {
      const line = document.createElement('tr');
      for (const value of values) {
        const cell = document.createElement(tag);
        cell.textContent = value;
        line.append(cell);
      }
      target.append(line);
    };
    row(table, 'th', ['Model', 'Replies', 'First words on screen', 'Full answer on screen'].map(key => t(key)));
    const duration = item => number(item.median) + ' / ' + number(item.p95);
    const label = ({ provider, model, automatic, profile }) => {
      const parts = [providerName(provider), model, t(automatic ? 'From speech end' : 'From request')];
      if (profile) {
        const range = profile.range === 0 ? '< ' + number(4000) : profile.range === 4000
          ? number(4000) + '–' + number(15999) : '≥ ' + number(16000);
        parts.push(
          profile.name ? ArtemioI18n.modeName(t, profile) : profile.mode,
          profile.smart && t('Smart'), profile.quick ? t('Auto') : profile.brief && t('Brief answers'),
          profile.fast && t('Fast'), profile.spoken && t('Speak answers'),
          profile.effort && t(profile.effort), t('Input tokens') + ' ' + range,
          profile.phase && t(ArtemioI18n.responseStageNames[profile.phase]),
        );
      }
      return parts.filter(Boolean).join(' · ');
    };
    for (const item of result.value) row(table, 'td', [label(item), number(item.count), duration(item.first), duration(item.full)]);
    const caption = document.createElement('caption');
    caption.textContent = t('Median / 95th percentile in milliseconds');
    table.prepend(caption);
    container.append(table);
    for (const item of result.value) {
      if (!item.stages) continue;
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = t('Time by stage') + ' · ' + label(item);
      const stages = document.createElement('table');
      row(stages, 'th', [t('Stage'), t('Replies'), t('Median / 95th percentile in milliseconds')]);
      for (const [name, title] of Object.entries(ArtemioI18n.responseStageNames)) {
        const stats = item.stages[name];
        if (stats) row(stages, 'td', [t(title), number(stats.count), duration(stats)]);
      }
      const note = document.createElement('p');
      note.textContent = t('Some stages overlap.');
      details.append(summary, stages, note);
      container.append(details);
    }
  }

  const period = $('usage-period');
  const usagePanel = $('history-usage');
  const usageData = $('usage-data');
  const summary = $('usage-summary');
  let usageKey, usageSequence = 0, usageFailed = false;
  let chatUsage = new Map();

  function usageBreakdown(total) {
    const { inputTokens, outputTokens, totalTokens, cachedInputTokens } = total;
    const unknown = totalTokens - inputTokens - outputTokens;
    const groups = [
      ['input', 'Input tokens', inputTokens],
      ['output', 'Output tokens', outputTokens],
      ['other', 'No breakdown', unknown],
    ].filter(([, , tokens]) => tokens > 0);
    let offset = 0;
    const bars = groups.map(([kind, , tokens]) => {
      const width = tokens / totalTokens * 100;
      const rect = `<rect class="usage-${kind}" x="${offset}%" width="${width}%" height="100%"/>`;
      offset += width;
      return rect;
    });
    const cached = cachedInputTokens ? ` (${t('From cache').toLocaleLowerCase(getLocale())} ${number(cachedInputTokens)})` : '';
    const legend = groups.map(([kind, key, tokens]) => {
      const estimate = total.estimated && kind !== 'other' ? '≈' : '';
      return `<span class="usage-${kind}">${t(key)} <b>${estimate}${number(tokens)}</b>${kind === 'input' ? cached : ''}</span>`;
    });
    return `<svg class="usage-bar" aria-hidden="true">${bars.join('')}</svg>
      <div class="usage-legend">${legend.join('')}</div>`;
  }

  function usageContent({ total, models }) {
    const locale = getLocale();
    const tokens = item => (item.estimated ? '≈' : '') + number(item.totalTokens);
    const cost = item => escape(ArtemioI18n.usageCost(locale, item));
    const partial = item => item.priced > 0 && item.priced < item.requests;
    const costLabel = partial(total) ? 'Partial cost' : total.costEstimated ? 'Estimated API cost' : 'API cost';
    const metric = (key, value) => `<div><dt>${t(key)}</dt><dd>${value}</dd></div>`;
    const coverage = [
      partial(total) && t('Cost available for {count} of {total} requests.', { count: total.priced, total: total.requests }),
      total.estimated === total.requests ? t('Artёmio estimated the token count.')
        : total.estimated && t('Token estimates for {count} of {total} requests.', { count: total.estimated, total: total.requests }),
    ].filter(Boolean).join(' ');
    const rows = models.map(item => {
      const name = item.provider ? providerName(item.provider) : t('Unknown');
      const detail = item.model ? `<small>${escape(name)}</small>` : '';
      const subtotal = partial(item) ? `<small>${t('Partial cost')}</small>` : '';
      return `<tr><th scope="row">${escape(item.model || name)}${detail}</th>
        <td>${number(item.requests)}</td><td>${tokens(item)}</td><td>${cost(item)}${subtotal}</td></tr>`;
    });
    const headers = ['Model', 'Requests', 'Total tokens', 'API cost'].map(key => `<th scope="col">${t(key)}</th>`);
    const help = [
      t('Tokens measure how much data the model processes. Input includes the prompt and context. Output includes the reply.'),
      total.cachedInputTokens && t('Cached tokens are included in the input.'),
      t('Costs are in US dollars. ≈ marks an estimate. A dash means the price is unknown.'),
      total.costEstimated && t('Estimates use standard API rates. Your actual charges may differ, especially on a subscription.'),
    ].filter(Boolean).join(' ');
    return `<dl class="usage-metrics">${metric('Requests', number(total.requests))}
        ${metric('Total tokens', tokens(total))}${metric(costLabel, total.priced ? cost(total) : t('No price available'))}</dl>
      ${usageBreakdown(total)}
      ${coverage ? `<p class="hint usage-coverage">${coverage}</p>` : ''}
      <table><thead><tr>${headers.join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>
      <details class="usage-help"><summary>${t('How to read these numbers')}</summary>
        <p class="hint">${help}</p>
        <p class="hint">${t('Includes replies, notes, transcript explanations and screenshot transcriptions with usage data. Excludes GPT Live and background tasks.')}</p>
      </details>`;
  }

  function updateChatUsage() {
    for (const row of list.querySelectorAll('[data-usage-chat]')) {
      const usage = chatUsage.get(row.dataset.usageChat);
      row.textContent = usage ? ArtemioI18n.usageSummary(getLocale(), usage) : '';
    }
  }

  async function loadUsage(listChanged = false) {
    if ($('page-history').hidden) return;
    const days = Number(period.value) || 0;
    const { session } = snapshot;
    const key = JSON.stringify([visibleIds, getLocale(), days, days && new Date().toDateString(),
      session?.id, session?.messages.map(item => [item.completedAt, item.versionCount]), session?.additionalUsageCount]);
    if (key === usageKey) {
      if (listChanged) updateChatUsage();
      return;
    }
    usageKey = key;
    usageFailed = false;
    const sequence = ++usageSequence;
    chatUsage.clear();
    updateChatUsage();
    summary.textContent = '';
    usageData.textContent = t('Loading');
    const result = await act('usage-statistics', { ids: visibleIds, days });
    if (sequence !== usageSequence) return;
    if (!result.ok || !result.value?.total) {
      usageFailed = true;
      usageData.textContent = t('Could not load usage statistics.');
      return;
    }
    const { total, chats } = result.value;
    const periodLabel = days && period.querySelector(`option[value="${days}"]`)?.textContent;
    summary.textContent = [periodLabel, total.requests && ArtemioI18n.usageSummary(getLocale(), total)].filter(Boolean).join(' · ');
    if (!total.requests) {
      usageData.textContent = t(days || snapshot.sessions.length
        ? 'No usage recorded for this period.' : 'Send a message to see token usage here.');
      return;
    }
    usageData.innerHTML = usageContent(result.value);
    chatUsage = new Map(chats.map(item => [item.id, item]));
    updateChatUsage();
  }
  period.onchange = () => loadUsage();
  usagePanel.ontoggle = () => {
    if (!usagePanel.open) return;
    if (usageFailed) usageKey = undefined;
    return loadUsage();
  };

  function cancelSearch() {
    clearTimeout(searchTimer);
    meaningStatus.hidden = true;
    searchSequence++;
  }

  function showHits(rows) {
    hits.clear();
    for (const hit of rows) hits.set(hit.id, hit);
  }

  async function search() {
    cancelSearch();
    const sequence = searchSequence;
    const query = $('history-search').value.trim();
    selectedChats.clear();
    hits.clear();
    searchStatus = query ? 'Searching history…' : '';
    renderHistory(snapshot);
    if (!query) return;

    // Don't debounce text matches or wait for the local model to start.
    const literal = await act('search-history', { query, profileId });
    if (sequence !== searchSequence) return;
    if (!literal.ok) {
      searchStatus = 'Could not search history. Try again.';
      renderHistory(snapshot);
      return;
    }
    showHits(literal.value);
    if (hits.size) {
      searchStatus = '';
      renderHistory(snapshot);
    }
    searchTimer = setTimeout(() => searchMeaning(query, sequence), 180);
  }

  async function searchMeaning(query, sequence) {
    if (sequence !== searchSequence || $('page-history').hidden) return;
    const result = await act('search-history', { query, profileId, semantic: true });
    if (sequence !== searchSequence) return;
    if (result.ok) showHits(result.value.hits);
    const indexing = result.ok && result.value.indexing;
    const unavailable = !result.ok || result.value.unavailable;
    const progress = 'Indexing chats in the background. Results will update automatically.';
    searchStatus = indexing && !hits.size ? progress : '';
    meaningStatus.hidden = !unavailable && !(indexing && hits.size);
    if (!meaningStatus.hidden) meaningStatus.textContent = t(unavailable
      ? 'Semantic search is unavailable. Showing text matches.' : progress);
    renderHistory(snapshot);
    if (indexing && !$('page-history').hidden) {
      searchTimer = setTimeout(() => searchMeaning(query, sequence), 1000);
    }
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

  function restoreFocus(previous) {
    if (!previous || $('page-history').hidden || (document.activeElement && document.activeElement !== document.body && document.activeElement !== previous)) return;
    const { session, historySelect, historyOpen, historyNotes, provider } = previous.dataset;
    const row = [...list.querySelectorAll('button, input')].find(({ dataset }) =>
      (session && dataset.session === session) || (historySelect && dataset.historySelect === historySelect) ||
      (historyNotes && dataset.historyNotes === historyNotes) ||
      (historyOpen && dataset.historyOpen === historyOpen && dataset.provider === provider));
    (row || $('history-search')).focus();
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
    if (query) {
      const rank = new Map([...hits.keys()].map((id, i) => [id, i]));
      chats.sort((a, b) => rank.get(a.id) - rank.get(b.id));
    }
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
    const listChanged = key !== historyKey;
    if (listChanged) {
      historyKey = key;
      const active = document.activeElement;
      const previous = active && list.contains(active) && active;
      $('history-count').textContent = searchStatus ? t('History') : t('Chats · {count}', { count: number(chats.length) });
      const stamp = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
      list.innerHTML = chats.map(chat => {
        const current = chat.id === s.session?.id;
        const title = chat.title || t('New conversation');
        const date = new Date(chat.createdAt);
        const time = Number.isFinite(date.getTime())
          ? `<time datetime="${date.toISOString()}" title="${escape(date.toLocaleString(locale))}">${escape(stamp.format(date))}</time>` : '';
        const provider = chat.provider && providerName(chat.provider);
        const label = [provider, title].filter(Boolean).join(' · ');
        const meta = [provider, current && t('current'), chat.syncLocalOnly && t('Only on this device'),
          chat.hasTranscript && t('transcript'), chat.hasNotes && t('notes')].filter(Boolean);
        const hit = hits.get(chat.id);
        if (hit?.similarity !== undefined) meta.push(t('Similar meaning'));
        const source = hit && t(({speech:'Transcript', notes:'Session notes', noteFile:'My notes', chat:'Chat', title:'Title'})[hit.source]);
        const snippet = hit && hit.source !== 'title'
          ? '<small class="meeting-hit"><span>' + escape(source) + '</span> ' + highlightSnippet(hit.snippet, query) + '</small>' : '';
        const caption = hit ? highlightSnippet(title, query) : escape(title);
        const details = meta.length ? '<small class="history-meta">' + meta.map(item => '<span>' + escape(item) + '</span>').join('') + '</small>' : '';
        const copy = `<span class="history-copy"><span title="${escape(title)}">${caption}</span>${time}${details}<small data-usage-chat="${escape(chat.id)}"></small>${snippet}</span>`;
        const id = escape(chat.id);
        const notes = chat.noteCount ? `<button class="secondary history-external" data-history-notes="${id}">${t('My notes')} · ${number(chat.noteCount)}</button>` : '';
        const open = (chat.externalProviders || []).map(provider => `<button class="secondary history-external" data-history-open="${id}" data-provider="${escape(provider)}">${t('Open in {provider}', {provider:providerName(provider)})}</button>`).join('');
        return `<div class="history-row${current ? ' current' : ''}">${editingHistory
          ? `<label class="history-pick"><input type="checkbox" data-history-select="${id}" aria-label="${escape(t('Select {chat}', {chat:label}))}">${copy}</label>`
          : `<button class="history-open" data-session="${id}"${current ? ' aria-current="true"' : ''}>${copy}</button>${notes}${open}`}</div>`;
      }).join('') || `<div class="empty" role="status">${t(searchStatus || (filtered ? 'No matching chats.' : 'No saved chats.'))}${
        searchStatus ? '' : '<p class="hint">' + t(filtered ? 'Try a different search or reset the filters.'
          : 'Send a message or start a session to see your chats here.') + '</p>'
      }</div>`;
      if (previous && !historyPending) restoreFocus(previous);
    }
    void loadUsage(listChanged);
    $('history-edit').textContent = t(editingHistory ? 'Done' : 'Edit');
    $('history-edit').setAttribute('aria-expanded', String(editingHistory));
    $('history-edit').disabled = historyPending || (!editingHistory && !s.sessions.length);
    $('history-edit-tools').hidden = !editingHistory;
    $('history-search').disabled = historyPending;
    $('export').hidden = editingHistory || !!s.session?.incognito;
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
    const restore = document.activeElement === $('history-delete');
    historyPending = true;
    renderHistory(snapshot);
    try {
      const result = await act('delete-history', [...selectedChats]);
      if (result.ok && result.value) {
        selectedChats.clear();
        if (!result.value.sessions.length) editingHistory = false;
        onChange(result.value);
      }
    } finally {
      historyPending = false;
      renderHistory(snapshot);
      if (restore && document.activeElement === document.body && !$('page-history').hidden) {
        ($('history-edit').disabled ? $('history-search') : $('history-edit')).focus();
      }
    }
  };
  $('history-list').onclick = async event => {
    if (historyPending) return;
    const external = event.target.closest('[data-history-open]');
    const row = event.target.closest('[data-session], [data-history-notes]');
    if (!external && !row) return;
    const previous = document.activeElement === (external || row) && document.activeElement;
    historyPending = true; historyStatus = '';
    renderHistory(snapshot);
    try {
      if (external) {
        const result = await act('open-history-chat', {id:external.dataset.historyOpen, provider:external.dataset.provider});
        if (result.ok && result.value === 'terminal') historyStatus = 'Chat opened in Claude Code in Terminal.';
      } else {
        const id = row.dataset.historyNotes || row.dataset.session;
        const hit = hits.get(id);
        const notes = row.dataset.historyNotes || hit?.source === 'noteFile';
        if ((!notes || id !== snapshot.session?.id) && !(await act('session', id)).ok) return;
        await act('start', notes ? { noteSessionId: id, noteIndex: hit?.noteIndex }
          : hit?.transcriptEntry ? {transcriptEntry:hit.transcriptEntry} : hit?.source === 'notes' ? {notes:true} : undefined);
      }
    } finally {
      historyPending = false;
      renderHistory(snapshot);
      restoreFocus(previous);
    }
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
