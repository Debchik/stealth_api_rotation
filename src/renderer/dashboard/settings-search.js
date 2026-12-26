window.createSettingsSearch = function createSettingsSearch({ $, showSettings }) {
  const input = $('settings-search');
  const popover = $('settings-popover');
  const results = $('settings-results');
  const empty = $('settings-empty');
  const normalize = value => value.toLowerCase().replaceAll('ё', 'е');
  let matches = [], selected = -1, lastQuery = '';

  // Search translated labels across tabs, never field values, keys or account details.
  function find(query, terms) {
    const found = [];
    for (const pane of document.querySelectorAll('[data-settings-page]')) {
      const section = pane.dataset.settingsPage;
      const tab = document.querySelector(`[data-settings="${section}"]`).textContent;
      const labels = pane.querySelectorAll(query
        ? 'h2, label.row, .row > label[for], .quick-reply label, #shortcut-fields .row, .actions button, .card-head button'
        : 'h2');
      for (const label of labels) {
        if (label.closest('[data-settings-page] [hidden]')) continue;
        const name = (label.querySelector('span') || label).textContent.trim();
        const key = normalize(name);
        if (query && !terms.some(term => key.includes(term))) continue;
        const heading = label.closest('.card')?.querySelector('h2')?.textContent;
        const path = [tab, heading !== tab && heading !== name && heading].filter(Boolean).join(' · ');
        // Prefer a complete label, then a phrase, then words across label and section.
        const index = key.indexOf(query);
        const context = normalize(path);
        if (index < 0 && !terms.every(term => key.includes(term) || context.includes(term))) continue;
        const id = label.getAttribute('for');
        const control = id ? $(id) : label.querySelector('select, input, button') || label;
        const target = control.disabled ? label.closest('.row, .actions, .card-head, .quick-reply') : control;
        const rank = key === query ? 0 : index >= 0 ? 1 : 2 + terms.filter(term => !key.includes(term)).length;
        found.push({ section, name, path, target, rank, index });
      }
    }
    return found.sort((a, b) => a.rank - b.rank || a.index - b.index);
  }

  function appendMatches(parent, text, terms) {
    if (!terms.length) {
      parent.textContent = text;
      return;
    }
    const key = normalize(text);
    let start = 0;
    for (let i = 0; i < key.length; i++) {
      const match = terms.find(term => key.startsWith(term, i));
      if (!match) continue;
      const mark = document.createElement('mark');
      mark.textContent = text.slice(i, i + match.length);
      parent.append(text.slice(start, i), mark);
      start = i + match.length;
      i = start - 1;
    }
    parent.append(text.slice(start));
  }

  function select(index) {
    results.children[selected]?.setAttribute('aria-selected', 'false');
    selected = index;
    const option = results.children[index];
    if (!option) return input.removeAttribute('aria-activedescendant');
    option.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', option.id);
    // Keep the page in place while moving through the sticky search menu.
    option.scrollIntoView?.({ block: 'nearest', container: 'nearest' });
  }

  function close() {
    input.value = '';
    input.setAttribute('aria-expanded', 'false');
    popover.hidden = results.hidden = empty.hidden = true;
    results.replaceChildren();
    matches = [];
    lastQuery = '';
    select(-1);
  }

  function refresh() {
    const query = normalize(input.value.trim()).replace(/\s+/gu, ' ');
    if (!query && popover.hidden) return;
    const terms = query ? [...new Set(query.split(' '))].sort((a, b) => b.length - a.length) : [];
    const next = find(query, terms);
    popover.hidden = false;
    popover.classList.toggle('directory', !query);
    empty.hidden = !!next.length;
    // Live updates must not reset the highlighted option while navigating the list.
    if (query === lastQuery && next.length === matches.length && next.every(({ target, name, path }, i) =>
      target === matches[i].target && name === matches[i].name && path === matches[i].path)) return;
    lastQuery = query;
    matches = next;
    results.replaceChildren();
    matches.forEach(({ name, path }, index) => {
      const option = document.createElement('div');
      option.id = 'setting-result-' + index;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      const detail = document.createElement('small');
      // Single-character highlights make the breadcrumb hard to scan.
      appendMatches(option, name, terms);
      appendMatches(detail, path, terms.filter(term => term.length > 1));
      option.append(detail);
      option.onclick = () => goTo(index);
      results.append(option);
    });
    results.hidden = !matches.length;
    input.setAttribute('aria-expanded', String(!!matches.length));
    select(matches.length ? 0 : -1);
  }

  function goTo(index) {
    const match = matches[index];
    if (!match) return;
    close();
    showSettings(match.section);
    const target = match.target;
    if (target.tabIndex < 0) target.tabIndex = -1;
    target.setAttribute('data-found', '');
    target.addEventListener('blur', () => target.removeAttribute('data-found'), { once: true });
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: target.matches('h2') ? 'start' : 'center' });
  }

  function browse() {
    if (!popover.hidden || input.value.trim()) return;
    popover.hidden = false;
    refresh();
  }
  input.onclick = browse;
  input.oninput = refresh;
  input.onblur = close;
  popover.onmousedown = event => event.preventDefault();
  input.onkeydown = event => {
    if (event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Escape') close();
    else if (event.key === 'ArrowDown' && popover.hidden) browse();
    else if (!matches.length) return;
    else if (event.key === 'Enter') goTo(selected);
    else if (event.key === 'ArrowDown') select((selected + 1) % matches.length);
    else if (event.key === 'ArrowUp') select((selected + matches.length - 1) % matches.length);
    else return;
    event.preventDefault();
  };

  return { browse, close, refresh };
};
