window.createArtemioChatPicker = function createChatPicker({ $, act, setOptions, escape, t, getLocale, providerId, providerName, isVisible, onChange }) {
  const providers = {
    codex: { label: 'Codex chat ID or link', placeholder: 'codex://threads/…', home: 'connectedCodexProfile' },
    claude: { label: 'Claude chat ID', home: 'connectedClaudeProfile' },
    antigravity: { label: 'Antigravity chat ID', home: 'connectedAntigravityProfile' },
  };
  const supports = id => Object.hasOwn(providers, id);
  const panel = $('provider-chats'), list = $('provider-chat-recent');
  const rows = $('provider-chat-rows');
  const search = $('provider-chat-search'), period = $('provider-chat-period'), sort = $('provider-chat-sort');
  const project = $('provider-chat-project'), source = $('provider-chat-source');
  const reset = $('provider-chat-reset'), more = $('provider-chat-more'), refresh = $('load-provider-chats');
  const manual = $('provider-chat-manual'), input = $('provider-chat-id'), submit = $('use-provider-chat');
  const pageSize = 50;
  let recent, selected = '', matches = [], shown = 0;
  const selection = () => (manual.open && input.value.trim()) || selected;
  const normalize = value => value.normalize('NFC').toLowerCase().replaceAll('ё', 'е');

  function resetFilters() {
    search.value = period.value = project.value = source.value = '';
    sort.value = 'recent';
  }

  function updateFilters() {
    const paths = [...new Set(recent.chats.map(chat => chat.cwd).filter(Boolean))];
    const counts = new Map();
    const options = paths.map(path => {
      const name = path.split(/[/\\]/).filter(Boolean).at(-1) || path;
      counts.set(name, (counts.get(name) || 0) + 1);
      return [path, name];
    });
    for (const option of options) if (counts.get(option[1]) > 1) option[1] = option[0];
    recent.projectNames = new Map(options);
    options.sort((a, b) => a[1].localeCompare(b[1], getLocale()));
    project.hidden = paths.length < 2;
    const value = !project.hidden && paths.includes(project.value) ? project.value : '';
    setOptions(project, [['', t('All projects')], ...options], value);
    source.hidden = recent.id !== 'antigravity';
  }

  function showNextPage() {
    const locale = getLocale();
    const now = new Date();
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
    const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' });
    const fullDate = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
    const page = matches.slice(shown, shown + pageSize);
    rows.insertAdjacentHTML('beforeend', page.map(chat => {
      const title = chat.source === 'desktop' ? t('{title} (Antigravity Desktop)', { title: chat.title }) : chat.title;
      const updated = chat.updatedAt && new Date(chat.updatedAt);
      const stamp = !updated ? '' : updated.toDateString() === now.toDateString() ? time.format(updated)
        : updated.getFullYear() === now.getFullYear() ? date.format(updated) : updated.toLocaleDateString(locale);
      const detail = [title, chat.cwd, updated && fullDate.format(updated)].filter(Boolean).join(' · ');
      const folder = !project.hidden && !project.value && recent.projectNames.get(chat.cwd);
      const location = folder ? `<bdi class="chat-folder">${escape(folder)}</bdi>` : '';
      return `<label title="${escape(detail)}"><input type="radio" name="provider-chat" value="${escape(chat.id)}"${selected === chat.id ? ' checked' : ''}><span>${escape(title)}</span>${location}<small>${escape(stamp)}</small></label>`;
    }).join(''));
    shown += page.length;
    more.hidden = shown >= matches.length;
  }

  function updateControls() {
    submit.disabled = list.disabled || !selection();
    refresh.hidden = !recent.attempted;
    refresh.disabled = list.disabled || recent.loading;
    const status = recent.loading ? 'Loading recent chats…' : recent.failed ? 'Could not load recent chats.'
      : !recent.attempted || matches.length ? '' : recent.chats.length ? 'No matching chats.' : 'No recent chats found.';
    $('provider-chat-list-status').hidden = !status;
    $('provider-chat-list-status').textContent = status ? t(status) : '';
  }

  function filterChats() {
    const query = normalize(search.value.trim());
    const days = Number(period.value), folder = project.value, origin = source.value, order = sort.value || 'recent';
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    if (days) start.setDate(start.getDate() - days + 1);
    matches = recent.chats.filter(chat =>
      (!query || normalize(chat.title).includes(query)) &&
      (!days || chat.updatedAt >= start.getTime()) &&
      (!folder || chat.cwd === folder) &&
      (!origin || (chat.source || 'cli') === origin));
    if (order === 'title') {
      const collator = new Intl.Collator(getLocale(), { numeric: true, sensitivity: 'base' });
      matches.sort((a, b) => collator.compare(a.title, b.title));
    } else {
      const direction = order === 'oldest' ? 1 : -1;
      matches.sort((a, b) => a.updatedAt && b.updatedAt ? direction * (a.updatedAt - b.updatedAt)
        : Number(!!b.updatedAt) - Number(!!a.updatedAt));
    }
    reset.hidden = !search.value && !days && !folder && !origin && order === 'recent';
    if (!matches.slice(0, pageSize).some(chat => chat.id === selected)) selected = '';
    rows.replaceChildren();
    list.scrollTop = shown = 0;
    list.hidden = !matches.length;
    if (matches.length) showNextPage();
    updateControls();
  }

  async function load(automatic = false) {
    if (!recent || list.disabled || recent.loading || (automatic && recent.attempted)) return;
    const request = recent;
    request.attempted = request.loading = true;
    updateControls();
    const result = await act(`list-${request.id}-chats`, request.id === 'antigravity' ? request.home : undefined);
    if (request !== recent) return;
    request.loading = false;
    request.failed = !result.ok || !Array.isArray(result.value);
    if (!request.failed) request.chats = result.value;
    updateFilters();
    filterChats();
    if (panel.open && isVisible()) panel.scrollIntoView?.({ block: 'nearest' });
  }

  function render(s) {
    const id = providerId(s);
    panel.hidden = !supports(id);
    if (panel.hidden) {
      recent = undefined;
      return;
    }
    const provider = providerName(id), target = s.session?.[`${id}Target`];
    const home = s[providers[id].home], account = s.account?.email;
    const available = s.connected && !s.connecting;
    const disabled = !!(!available || s.busy || s.requesting || s.capturing || s.audioBusy);
    for (const control of [search, period, sort, project, source, reset, more, list, input]) control.disabled = disabled;
    if (recent?.id !== id || recent.home !== home || recent.account !== account || recent.available !== available) {
      recent = { id, home, account, available, chats: [] };
      selected = input.value = '';
      manual.open = false;
      resetFilters();
    }
    if (recent.locale !== getLocale()) {
      recent.locale = getLocale();
      updateFilters();
      filterChats();
    }
    $('provider-chat-heading').textContent = t('Continue in an existing {provider} chat', { provider });
    $('provider-chat-id-label').textContent = t(providers[id].label);
    input.placeholder = providers[id].placeholder || 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx';
    $('provider-chat-help').textContent = t(id === 'antigravity'
      ? 'Choose a chat from the connected profile. Artёmio imports Antigravity Desktop chats automatically when you open them.'
      : 'Choose a local chat on this computer. Artёmio displays the messages you send from this window.');
    $('provider-chat-current').hidden = !target;
    $('provider-chat-current').textContent = target ? t('Sending to {provider}: {title}', {provider,title:target.title}) : '';
    $('provider-chat-unavailable').hidden = available;
    $('provider-chat-unavailable').textContent = t('Connect to {provider} to choose a chat.', {provider});
    updateControls();
    if (isVisible() && panel.open) void load(true);
  }

  panel.ontoggle = () => {
    if (!panel.open && recent) recent.attempted = false;
    if (isVisible() && panel.open) return load(true);
  };
  search.oninput = period.onchange = project.onchange = source.onchange = sort.onchange = () => {
    manual.open = false;
    filterChats();
  };
  search.onkeydown = event => {
    if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Enter' && !selected) event.preventDefault();
    if (event.key !== 'ArrowDown' || !matches.length) return;
    event.preventDefault();
    const choice = rows.querySelector(':checked') || rows.querySelector('input');
    choice.focus();
    choice.click();
  };
  list.onkeydown = event => {
    if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    search.focus();
    search.select();
  };
  reset.onclick = () => { resetFilters(); filterChats(); search.focus(); };
  more.onclick = event => {
    const firstNew = shown;
    showNextPage();
    if (event?.detail === 0) rows.children[firstNew]?.querySelector('input').focus();
  };
  rows.onkeydown = event => {
    if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Enter' && event.target.type === 'radio') {
      event.preventDefault();
      if (event.repeat) return;
      if (!event.target.checked) event.target.click();
      if (!submit.disabled) submit.click();
    }
  };
  refresh.onclick = () => load();
  list.onchange = event => {
    selected = event.target.value;
    input.value = '';
    updateControls();
  };
  manual.ontoggle = () => { if (recent) updateControls(); };
  input.oninput = () => {
    selected = '';
    const checked = list.querySelector(':checked');
    if (checked) checked.checked = false;
    updateControls();
  };
  $('provider-chat-form').onsubmit = async event => {
    event.preventDefault();
    const id = selection(), request = recent;
    if (!request || submit.disabled || !id) return;
    submit.disabled = true;
    const result = await act(`use-${request.id}-chat`, request.id === 'antigravity' ? { id, home: request.home } : id);
    if (request !== recent) return;
    if (result.ok) {
      selected = input.value = '';
      manual.open = false;
      resetFilters();
      filterChats();
      onChange(result.value);
    } else if (recent) updateControls();
  };
  function open() {
    if (recent && !recent.loading) recent.attempted = false;
    panel.open = true;
  }
  return { supports, render, open };
};
