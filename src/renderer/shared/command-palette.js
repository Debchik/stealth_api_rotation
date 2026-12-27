window.createArtemioCommandPalette = function createCommandPalette({ t, getState, commands, navigate }) {
  const pages = [
    ['History', 'history'], ['Materials', 'materials'], ['Modes', 'modes'], ['Settings', 'settings'],
    ['Appearance', 'appearance'], ['Keyboard shortcuts', 'shortcuts'], ['Account and models…', 'account'],
    ['MCP', 'mcp'], ['Guide', 'guide'], ['Home', 'start'],
  ];
  const aliases = new Map([
    ['Focus mode', 'zen концентрация'], ['Exit focus mode', 'zen концентрация'],
    ['Chat and transcript', 'split view разделение'],
    ['Collapse chat', 'compact компактный'], ['Expand chat', 'compact компактный'],
    ['Keyboard navigation', 'keyboard first help горячие клавиши справка'],
  ]);
  const dialog = document.createElement('dialog');
  dialog.id = 'command-palette';
  dialog.setAttribute('closedby', 'any');
  dialog.innerHTML = `
    <div class="palette-search">
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>
      </svg>
      <input type="text" role="combobox" aria-controls="palette-options" aria-autocomplete="list" aria-expanded="true" autocomplete="off" spellcheck="false">
      <button type="button">Esc</button>
    </div>
    <div id="palette-options" role="listbox"></div>
    <p role="status" hidden></p>`;
  document.body.append(dialog);
  const input = dialog.querySelector('input');
  const list = dialog.querySelector('[role=listbox]');
  const empty = dialog.querySelector('p');
  const close = dialog.querySelector('button');
  let matches = [], selected;
  const normalize = value => value.toLowerCase().replaceAll('ё', 'е').normalize('NFD').replace(/\p{M}/gu, '');

  function select(index, scroll = false) {
    selected?.setAttribute('aria-selected', 'false');
    selected = list.children[index];
    if (!selected) return input.removeAttribute('aria-activedescendant');
    selected.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', selected.id);
    if (scroll) selected.scrollIntoView?.({ block: 'nearest' });
  }

  function run(index) {
    const command = matches[index];
    if (!dialog.open || !command) return;
    dialog.close();
    return command.run();
  }

  function filter() {
    const terms = normalize(input.value).split(/\s+/).filter(Boolean);
    const help = document.querySelector('[data-keyboard-help]');
    const entries = [...commands()];
    if (help) entries.push(['Keyboard navigation', () => help.click(), 'F1']);
    entries.push(...pages.map(([key, page]) => [key, () => navigate(page)]));
    const query = terms.join(' ');
    matches = entries.map(([key, run, shortcut, keywords]) => {
      const label = t(key);
      const search = normalize([label, key, aliases.get(key), shortcut, keywords].join(' '));
      const names = [normalize(label), normalize(key)];
      const rank = names.includes(query) ? 0 : names.some(name => name.startsWith(query)) ? 1 : 2;
      return { label, run, shortcut, search, rank };
    }).filter(({ search }) => terms.every(term => search.includes(term))).sort((a, b) => a.rank - b.rank);
    const rows = matches.map(({ label, shortcut }, index) => {
      const row = document.createElement('div');
      row.id = 'palette-option-' + index;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      const caption = document.createElement('span');
      caption.textContent = label;
      row.append(caption);
      if (shortcut) {
        const badge = document.createElement('kbd');
        badge.textContent = shortcut;
        row.append(badge);
      }
      row.onpointermove = () => { if (selected !== row) select(index); };
      row.onmousedown = event => event.preventDefault();
      row.onclick = () => run(index);
      return row;
    });
    list.replaceChildren(...rows);
    list.scrollTop = 0;
    empty.hidden = !!matches.length;
    select(0);
  }

  function open() {
    const state = getState();
    if (!state || state.permissionsOnboarding) return;
    if (dialog.open) return dialog.close();
    if (document.querySelector('dialog[open]')) return;
    const label = t('Command palette');
    dialog.setAttribute('aria-label', label);
    list.setAttribute('aria-label', label);
    input.setAttribute('aria-label', t('Search commands…'));
    input.placeholder = t('Search commands…');
    close.setAttribute('aria-label', t('Close'));
    empty.textContent = t('No matches');
    input.value = '';
    filter();
    dialog.showModal();
    input.focus();
  }

  close.onclick = () => dialog.close();
  input.oninput = filter;
  input.onkeydown = event => {
    if (event.defaultPrevented || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ||
        !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    if (!matches.length) return;
    const index = Array.prototype.indexOf.call(list.children, selected);
    if (event.key === 'Enter') return !event.repeat && run(index);
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      const step = Math.max(1, Math.floor(list.clientHeight / selected.offsetHeight) || 1);
      select(Math.max(0, Math.min(matches.length - 1, index + (event.key === 'PageUp' ? -step : step))), true);
      return;
    }
    select((index + (event.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length, true);
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden && dialog.open) dialog.close(); });
  return { open, get active() { return dialog.open; } };
};
