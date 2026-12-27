window.createArtemioThemeEditor = ({ $, act, autosave, t, confirmDelete, onSaved, onClosed }) => {
  const { stock, getTheme, isHexColor, themeVariables, themeNameKey, themeNameTaken, THEME_NAME_LIMIT } = globalThis.ArtemioThemes;
  const dialog = $('theme-editor'), name = $('theme-name'), base = $('theme-base');
  const error = $('theme-error'), discard = $('theme-discard'), remove = $('delete-theme');
  const form = $('theme-form');
  const preview = $('theme-preview');
  let library, editing, activate, previous, updated, revision;
  name.maxLength = THEME_NAME_LIMIT;

  function clearError() {
    error.textContent = '';
    discard.hidden = true;
    for (const input of dialog.querySelectorAll('[aria-invalid]')) input.removeAttribute('aria-invalid');
  }
  function invalid(input, message) {
    input?.setAttribute('aria-invalid', 'true');
    error.textContent = message;
    discard.hidden = false;
    return false;
  }
  function hexColor(value) {
    return '#' + value.trim().replace(/^#/, '').toLowerCase();
  }

  const fields = Object.entries({ bg: 'Background', panel: 'Panel', ink: 'Text', accent: 'Accent color' })
    .map(([key, title]) => {
      const row = document.createElement('div');
      const label = document.createElement('label');
      const group = document.createElement('div');
      const picker = document.createElement('input'), hex = document.createElement('input');
      group.className = 'custom-accent';
      picker.id = 'theme-' + key;
      picker.type = 'color';
      label.setAttribute('for', picker.id);
      hex.id = picker.id + '-hex';
      hex.type = 'text';
      hex.maxLength = 7;
      hex.spellcheck = false;
      hex.autocomplete = 'off';
      hex.setAttribute('aria-describedby', 'theme-error');
      group.append(picker, hex);
      row.append(label, group);
      $('theme-colors').append(row);
      picker.oninput = () => {
        hex.value = picker.value.toUpperCase();
        renderPreview();
        changed();
      };
      hex.oninput = () => {
        const color = hexColor(hex.value);
        changed();
        if (!isHexColor(color)) return;
        picker.value = color;
        renderPreview();
      };
      hex.onchange = () => {
        const color = hexColor(hex.value);
        if (isHexColor(color)) hex.value = color.toUpperCase();
        else hex.setAttribute('aria-invalid', 'true');
      };
      return { key, title, picker, hex, label };
    });

  function draft() {
    const parent = library.find(item => item.id === base.value);
    const theme = { name: name.value.trim(), base: parent?.base || base.value };
    for (const { key, picker } of fields) theme[key] = picker.value;
    if (editing) theme.id = editing.id;
    return theme;
  }

  function renderPreview() {
    const item = { id: 'custom-preview', ...draft() };
    const variables = themeVariables({ theme: item.id, customThemes: [item] });
    for (const [key, value] of Object.entries(variables)) preview.style.setProperty(key, value);
    const adjusted = [];
    for (const { key, label } of fields) {
      const displayed = variables[key === 'ink' ? '--text' : '--' + key];
      if (displayed !== item[key]) adjusted.push(label.textContent + ' ' + displayed.toUpperCase());
    }
    $('theme-contrast').textContent = adjusted.length
      ? [t('Colors adjusted for contrast'), ...adjusted].join(' · ') : '';
  }

  function seed(item, accent) {
    for (const { key, picker, hex } of fields) {
      picker.value = key === 'accent' && accent ? accent : item[key];
      hex.value = picker.value.toUpperCase();
    }
    renderPreview();
  }
  function copyName(source) {
    const available = THEME_NAME_LIMIT - t('Copy of {name}', { name: '' }).length;
    for (let i = 1; ; i++) {
      const suffix = i === 1 ? '' : ' (' + i + ')';
      const short = source.slice(0, available - suffix.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
      const candidate = t('Copy of {name}', { name: short }) + suffix;
      if (!themeNameTaken(candidate, library)) return candidate;
    }
  }

  function changed() {
    clearError();
    form.dataset.edited = 'true';
    const version = ++revision;
    autosave.schedule('custom-theme', () => save(version));
  }
  async function save(version) {
    // Read the ID at execution time. A previous edit may have just created the theme.
    const item = draft();
    if (!item.name) return invalid(name, t('Enter a theme name.'));
    const stockName = ['Same as system', 'Dark', 'Light'].some(key => themeNameKey(t(key)) === themeNameKey(item.name));
    if (themeNameTaken(item.name, library, item.id) || (stockName && item.name !== editing?.name)) {
      return invalid(name, t('A theme with this name already exists.'));
    }
    for (const { hex } of fields) {
      if (!isHexColor(hexColor(hex.value))) return invalid(hex, t('Enter a six-digit hex color, such as #7AA2F7.'));
    }
    if (Object.entries(item).some(([key, value]) => previous[key] !== value)) {
      const result = await act('save-custom-theme', activate ? item : { ...item, activate: false });
      if (!result.ok) {
        if (version === revision) invalid(null, result.error || t('Invalid theme.'));
        return false;
      }
      const preferences = result.value.preferences;
      library = preferences.customThemes;
      const savedId = item.id ?? preferences.theme;
      editing = library.find(theme => theme.id === savedId);
      previous = editing;
      updated = true;
      $('theme-editor-title').textContent = t('Edit theme');
      $('theme-override').hidden = true;
      remove.hidden = false;
      onSaved(result.value);
    }
    return true;
  }

  function close() {
    dialog.close();
    if (updated) onClosed(editing.id);
  }
  async function finish(deleting = false) {
    if (form.inert) return;
    form.inert = true;
    try {
      if (!await autosave.flush('custom-theme')) return;
      if (deleting) {
        const result = await act('delete-custom-theme', editing.id);
        if (!result.ok) return invalid(null, result.error || t('Invalid theme.'));
        onSaved(result.value);
        updated = true;
      }
      close();
    } finally {
      form.inert = false;
      if (dialog.open) dialog.querySelector('[aria-invalid]')?.focus();
    }
  }
  name.oninput = changed;
  form.onsubmit = dialog.oncancel = event => { event.preventDefault(); return finish(); };
  discard.onclick = () => { autosave.cancel('custom-theme'); close(); };
  remove.onclick = () => {
    if (editing && confirmDelete(editing.name)) {
      return finish(true);
    }
  };

  return function open({ theme, entries, customThemes, editId, accent, hasOverride }) {
    clearError();
    delete form.dataset.edited;
    updated = false;
    revision = 0;
    library = customThemes;
    const current = theme === 'system'
      ? (window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light') : theme;
    editing = library.find(item => item.id === editId);
    activate = !editing || editing.id === theme;
    $('theme-editor-title').textContent = t(editing ? 'Edit theme' : 'Create theme');
    $('theme-override').hidden = !activate || !hasOverride;
    remove.hidden = !editing;
    for (const { label, hex, title } of fields) {
      label.textContent = t(title);
      hex.setAttribute('aria-label', t(title) + ' · ' + t('Hex color'));
    }
    const options = entries.filter(([id]) => id !== 'system' && id !== editing?.id);
    window.ArtemioControls.setOptions(base, options, editing?.base || current);
    name.value = editing?.name || '';
    let suggested = '';
    function selectBase() {
      const id = base.value;
      const source = library.find(item => item.id === id) || getTheme(id) || stock[id];
      if (!editing && name.value === suggested) {
        suggested = copyName(options.find(([key]) => key === id)[1]);
        name.value = suggested;
      }
      seed(source, id === current && !editing ? accent : '');
    }
    base.onchange = () => { selectBase(); changed(); };
    if (editing) seed(editing);
    else selectBase();
    previous = draft();
    dialog.showModal();
    autosave.refresh();
    name.focus();
    name.select?.();
  };
};
