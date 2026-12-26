window.createArtemioThemeTransfer = ({ $, act, t, getCurrent, onImport }) => {
  const dialog = $('theme-transfer'), options = $('theme-transfer-options');
  const confirm = $('theme-transfer-confirm'), cancel = $('theme-transfer-cancel');
  const all = $('theme-transfer-all'), error = $('theme-transfer-error');
  const status = $('theme-transfer-status');
  const open = $('import-themes'), save = $('export-themes');
  let current, busy = false;

  function report(message = '', failed = false) {
    status.hidden = !message;
    status.classList.toggle('failed', failed);
    status.textContent = message;
  }

  function option(theme, checked) {
    const row = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = theme.id;
    box.checked = checked;
    box.disabled = !!theme.existing;
    const info = document.createElement('span');
    info.className = 'theme-file-info';
    const title = document.createElement('strong');
    title.textContent = theme.targetName || theme.name;
    const detail = document.createElement('small');
    const base = globalThis.ArtemioThemes.getTheme(theme.base)?.name || t(theme.base === 'dark' ? 'Dark' : 'Light');
    detail.textContent = theme.existing ? t('Already in My themes') : base;
    info.append(title, detail);

    const colors = document.createElement('span');
    colors.className = 'theme-file-colors';
    for (const [label, color] of [
      ['Background', theme.bg], ['Panel', theme.panel], ['Text', theme.ink], ['Accent color', theme.accent],
    ]) {
      const chip = document.createElement('span');
      chip.title = t(label) + ' · ' + color.toUpperCase();
      chip.style.backgroundColor = color;
      colors.append(chip);
    }
    row.append(box, info, colors);
    options.append(row);
    return box;
  }

  function update() {
    const { boxes } = current;
    const count = boxes.filter(box => box.checked).length;
    $('theme-transfer-count').textContent = t('Selected {count}', { count });
    all.hidden = boxes.length < 2;
    all.textContent = t(count === boxes.length ? 'Deselect all' : 'Select all');
    confirm.disabled = busy || !count;
    all.disabled = cancel.disabled = options.inert = busy;
  }

  function show(themes, token) {
    const active = getCurrent().theme;
    const initial = themes.find(item => item.id === active) || themes[0];
    options.replaceChildren();
    const boxes = themes.map(item => option(item, token ? !item.existing : item === initial))
      .filter(box => !box.disabled);
    current = { token, boxes, existing: themes.length - boxes.length };
    $('theme-transfer-title').textContent = t(token ? 'Import themes' : 'Export themes');
    $('theme-transfer-help').textContent = t(!token
      ? 'Choose themes to save in one JSON file. Only theme names, base palettes and colors are included.'
      : boxes.length ? 'Choose themes to add to My themes. Existing themes will stay unchanged.'
        : 'These themes are already in My themes.');
    confirm.textContent = t(token ? 'Import selected' : 'Export selected');
    error.hidden = true;
    update();
    dialog.showModal();
    options.scrollTop = 0;
    const selected = boxes.find(box => box.checked);
    (selected || cancel).focus();
  }

  function close() {
    current = undefined;
    dialog.close();
    options.replaceChildren();
  }
  async function dismiss() {
    if (busy || !current) return;
    const { token } = current;
    close();
    if (token) await act('cancel-theme-import', token);
  }
  dialog.oncancel = event => { event.preventDefault(); return dismiss(); };
  cancel.onclick = dismiss;
  options.onchange = update;
  all.onclick = () => {
    const checked = current.boxes.some(box => !box.checked);
    for (const box of current.boxes) box.checked = checked;
    update();
  };

  save.onclick = () => {
    const { customThemes } = getCurrent();
    if (busy || current || !customThemes.length) return;
    report();
    show(customThemes);
  };
  open.onclick = async () => {
    if (busy || current) return;
    report();
    busy = true;
    const result = await act('preview-theme-import');
    busy = false;
    if (!result.ok) report(result.error, true);
    else if (result.value) show(result.value.themes, result.value.token);
  };

  confirm.onclick = async () => {
    if (busy || !current || confirm.disabled) return;
    const { boxes, token, existing } = current;
    const ids = boxes.filter(box => box.checked).map(box => box.value);
    busy = true;
    error.hidden = true;
    update();
    const result = token ? await act('import-themes', { token, ids }) : await act('export-themes', { ids });
    busy = false;
    update();
    if (!result.ok) {
      error.textContent = result.error;
      error.hidden = false;
      return;
    }
    if (!result.value) return confirm.focus(); // Keep the selection when the save dialog is cancelled.
    close();
    if (!token) return report(t('Themes exported to JSON.'));
    const { added, skipped, snapshot } = result.value;
    const messages = [added ? t('Themes added · {count}', { count: added }) : t('These themes are already in My themes.')];
    if (added && skipped + existing) messages.push(t('Already added · {count}', { count: skipped + existing }));
    onImport(snapshot);
    report(messages.join('  /  '));
  };
  return { clearStatus: () => report() };
};
