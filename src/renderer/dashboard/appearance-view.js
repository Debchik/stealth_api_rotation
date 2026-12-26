window.createArtemioAppearanceView = ({ $, act, autosave, t }) => {
  const { THEMES, stock, getTheme, themeSource, themeVariables, isAccent, accentOverride } = globalThis.ArtemioThemes;
  const builtins = { system: 'Same as system', light: 'Light', dark: 'Dark' };
  const presets = [
    ['Blue', '#7aa2f7'], ['Violet', '#c4a2ff'], ['Pink', '#f694cf'],
    ['Coral', '#ff887d'], ['Orange', '#ffa55f'], ['Yellow', '#ffce55'],
    ['Green', '#9dcd72'], ['Teal', '#62ceae'], ['Cyan', '#64d2f3'],
  ];
  const picker = $('accent-color'), hex = $('accent-hex'), hint = $('accent-hint');
  const system = $('accent-system');
  const gallery = $('theme-gallery'), search = $('theme-search');
  let scheme = 'all';
  let customThemes = [], choices = [], entries, lastLibrary;
  let currentColor, displayedColor, useSystem, lastLocale, lastTheme;

  // Render the actual palette in each miniature, independent of the current override.
  function preview(id) {
    const p = getTheme(id, customThemes) || stock[id];
    const sample = document.createElement('span');
    sample.className = 'theme-preview';
    sample.setAttribute('aria-hidden', 'true');
    const colors = themeVariables({ theme: id, customThemes });
    for (const [key, color] of Object.entries({
      bg: p.bg, panel: p.panel, ink: p.ink, accent: colors['--accent'] || p.accent,
      keyword: colors['--code-keyword'] || p.ink, string: colors['--code-string'] || p.ink,
    })) sample.style.setProperty('--sample-' + key, color);
    sample.innerHTML = '<span class="sample-nav"></span><span class="sample-answer"></span>';
    return sample;
  }

  function makeChoice(id) {
    const label = document.createElement('label');
    label.className = 'theme-choice';
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'palette';
    input.value = id;
    input.onchange = () => act('theme', id);
    const caption = document.createElement('span');
    caption.className = 'theme-name';
    label.append(input, preview(id === 'system' ? 'dark' : id));
    if (id === 'system') label.append(preview('light'));
    label.append(caption);
    gallery.append(label);
    return { id, input, label, caption, custom: !THEMES.includes(id), source: themeSource(id, customThemes) };
  }
  const filters = $('theme-filters').querySelectorAll('button');
  // Match "rose pine", "frappe" and both spellings of Artёmio.
  const normalize = value => value.toLowerCase().replaceAll('ё', 'e').normalize('NFD')
    .replace(/[\p{Mark}\s’'·-]/gu, '');
  function filterThemes() {
    const query = normalize(search.value);
    for (const button of filters) button.setAttribute('aria-pressed', String(button.dataset.filter === scheme));
    let found = false;
    for (const { id, label, caption, custom, source } of choices) {
      label.hidden = (scheme === 'custom' ? !custom : scheme !== 'all' && source !== scheme)
        || (!normalize(caption.textContent).includes(query) && (custom || !normalize(id).includes(query)));
      if (!label.hidden) found = true;
    }
    $('no-themes').hidden = found;
  }
  function resetFilters() {
    scheme = 'all';
    search.value = '';
    filterThemes();
  }
  function showResults() {
    transfer.clearStatus();
    filterThemes();
    if (gallery.getBoundingClientRect?.().top < search.getBoundingClientRect?.().bottom) {
      gallery.scrollIntoView?.({ block: 'start' });
    }
  }
  for (const button of filters) button.onclick = () => {
    scheme = button.dataset.filter;
    showResults();
  };
  search.oninput = showResults;
  function revealSelected() {
    transfer.clearStatus();
    resetFilters();
    const selected = choices.find(item => item.id === lastTheme);
    selected.label.scrollIntoView?.({ block: 'center' });
    selected.input.focus({ preventScroll: true });
  }
  $('current-theme').onclick = revealSelected;
  $('theme').onchange = () => act('theme', $('theme').value);
  const transfer = window.createArtemioThemeTransfer({
    $, act, t, getCurrent: () => ({ customThemes, theme: lastTheme }),
    onImport(snapshot) {
      render(snapshot.preferences, lastLocale);
      scheme = 'custom';
      search.value = '';
      showResults();
      $('theme-filters').querySelector('[data-filter=custom]').focus({ preventScroll: true });
    },
  });
  const editor = window.createArtemioThemeEditor({ $, act, t, autosave, onClosed: revealSelected, onSaved(snapshot) {
    // Update the palette immediately, but keep focus in the editor until it closes.
    if (snapshot?.preferences) render(snapshot.preferences, lastLocale);
  } });
  function openEditor(edit) {
    transfer.clearStatus();
    editor({ theme: lastTheme, customThemes, entries, edit, accent: currentColor, hasOverride: useSystem || !!currentColor });
  }
  $('create-theme').onclick = () => openEditor(false);
  $('edit-theme').onclick = () => openEditor(true);

  const swatches = presets.map(([name, color]) => {
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'accent';
    input.value = color;
    input.style.setProperty('--swatch', color);
    input.onchange = () => setAccent(color);
    $('accent-presets').append(input);
    return { name, input };
  });

  function showColor(restore = false) {
    const color = currentColor || displayedColor;
    picker.value = color;
    if (restore || document.activeElement !== hex) hex.value = color.toUpperCase();
    hex.removeAttribute('aria-invalid');
    if (useSystem && !currentColor) hint.textContent = t('The system accent color is unavailable. Using the theme color.');
    else hint.textContent = currentColor && currentColor !== displayedColor
      ? t('For better contrast, this theme displays {color}.', { color: displayedColor.toUpperCase() }) : '';
    $('accent-reset').disabled = !useSystem && !currentColor;
    $('accent-reset').setAttribute('aria-pressed', String(!useSystem && !currentColor));
    for (const { input } of swatches) input.checked = !useSystem && currentColor === input.value;
  }
  const apply = window.createArtemioAppearance(color => {
    displayedColor = color;
    showColor();
  });

  // Share the queue so a late hex edit can never overwrite a later swatch.
  function setAccent(color, immediate = true) {
    autosave.schedule('accent', async () => (await act('accent-color', color)).ok);
    if (immediate) return autosave.flush('accent');
  }
  system.onclick = () => setAccent('system');
  $('accent-reset').onclick = () => setAccent('');
  picker.onchange = () => setAccent(picker.value);
  const typedColor = () => '#' + hex.value.trim().replace(/^#/, '').toLowerCase();
  hex.oninput = () => {
    const color = typedColor();
    if (!isAccent(color)) return autosave.cancel('accent');
    hex.removeAttribute('aria-invalid');
    hint.textContent = '';
    setAccent(color, false);
  };
  hex.onchange = () => {
    const color = typedColor();
    if (!isAccent(color)) {
      hex.setAttribute('aria-invalid', 'true');
      hint.textContent = t('Enter a six-digit hex color, such as #7AA2F7.');
      return;
    }
    if (autosave.pending('accent')) return autosave.flush('accent');
    if (color === currentColor && !useSystem) return showColor(true);
    return setAccent(color);
  };
  hex.onkeydown = event => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) hex.onchange();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      autosave.cancel('accent');
      showColor(true);
    }
  };

  const sliders = [
    ['panel-opacity', 'panelOpacity', 100, '%'],
    ['answer-size', 'answerFontSize', 14, ' px'],
  ].map(([id, key, fallback, unit]) => {
    const input = $(id);
    input.oninput = () => { $(id + '-value').textContent = input.value + unit; };
    input.onchange = () => act('widget-preferences', { [key]: Number(input.value) });
    return { input, key, fallback };
  });

  function render(prefs = {}, locale) {
    const { theme = 'dark', accentColor = '' } = prefs;
    const localeChanged = lastLocale !== locale;
    if (localeChanged || lastTheme !== theme) transfer.clearStatus();
    const library = JSON.stringify(prefs.customThemes || []);
    const libraryChanged = lastLibrary !== library;
    if (libraryChanged) {
      customThemes = prefs.customThemes || [];
      lastLibrary = library;
      gallery.replaceChildren();
      choices = [...customThemes.map(item => item.id), ...THEMES].map(makeChoice);
      $('theme-filters').querySelector('[data-filter=custom]').hidden = !customThemes.length;
      $('export-themes').disabled = !customThemes.length;
      if (!customThemes.length && scheme === 'custom') scheme = 'all';
    }
    if (localeChanged || libraryChanged) {
      entries = choices.map(({ id, caption }) => {
        caption.textContent = getTheme(id, customThemes)?.name || t(builtins[id]);
        return [id, caption.textContent];
      });
      window.ArtemioControls.setOptions($('theme'), entries, theme);
      for (const { input, name } of swatches) window.ArtemioControls.labelButton(input, t(name));
      filterThemes();
      lastLocale = locale;
    }
    if (lastTheme !== theme || localeChanged || libraryChanged) {
      $('theme').value = theme;
      $('edit-theme').hidden = !customThemes.some(item => item.id === theme);
      for (const { id, input, label, caption } of choices) {
        input.checked = theme === id;
        if (!input.checked) continue;
        $('current-theme').textContent = caption.textContent;
        if (lastTheme !== theme && label.hidden) resetFilters();
      }
      lastTheme = theme;
    }
    const sourceChanged = useSystem !== (accentColor === 'system');
    useSystem = accentColor === 'system';
    system.hidden = !useSystem && !prefs.systemAccentColor;
    system.disabled = useSystem;
    system.setAttribute('aria-pressed', String(useSystem));
    currentColor = accentOverride(prefs);
    if ((localeChanged || sourceChanged) && displayedColor) showColor();
    apply(prefs);
    for (const slider of sliders) {
      const { input, key, fallback } = slider;
      const value = prefs[key] || fallback;
      if (slider.saved === value) continue;
      slider.saved = value;
      input.value = value;
      input.oninput();
    }
  }
  return { render };
};
