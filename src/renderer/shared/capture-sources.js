window.ArtemioCaptureSources = (() => {
  function describe(target, displays, t) {
    if (!target) return '';
    if (target.kind === 'window') {
      if (!target.id) return t('Window') + ' · ' + t('Unavailable');
      return [t('Window'), target.name].filter(Boolean).join(' · ');
    }
    const display = displays.find(item => item.id === target.displayId && item.rotation === target.rotation &&
      item.size?.width === target.size?.width && item.size?.height === target.size?.height);
    const name = target.name || t('Screen region');
    if (!display || !target.rect) return name + ' · ' + t('Unavailable');
    const { width, height } = target.rect;
    const monitor = displays.length > 1 ? ' #' + display.index : '';
    return name + monitor + ' · ' + width + ' × ' + height;
  }

  function nameRegion(scope, target, regions, displays, t, act, dismiss = 'Cancel') {
    const dialog = document.createElement('dialog');
    dialog.id = 'region-name';
    dialog.setAttribute('aria-labelledby', 'region-name-title');
    dialog.innerHTML = `
      <form>
        <h2 id="region-name-title"></h2>
        <p id="region-description"></p>
        <input type="text" maxlength="64" required autocomplete="off" dir="auto"
          aria-labelledby="region-name-title" aria-describedby="region-description region-error">
        <p id="region-error" role="alert"></p>
        <div><button type="button"></button><button type="submit"></button></div>
      </form>`;
    const input = dialog.querySelector('input');
    const error = dialog.querySelector('[role=alert]');
    const [cancel, save] = dialog.querySelectorAll('button');
    dialog.querySelector('h2').textContent = t('Region name');
    dialog.querySelector('#region-description').textContent = describe(target, displays, t);
    cancel.textContent = t(dismiss);
    cancel.onclick = () => dialog.close();
    save.textContent = t('Save');
    dialog.onclose = () => dialog.remove();

    const taken = new Set(regions.filter(item => item.id !== target.id).map(item => item.name.toLowerCase()));
    let number = 1;
    const prefix = t('Screen region') + ' ';
    while (taken.has(prefix.toLowerCase() + number)) number++;
    input.value = target.name || prefix + number;
    input.oninput = () => {
      const name = input.value.trim().normalize();
      const duplicate = taken.has(name.toLowerCase());
      error.textContent = duplicate ? t('Choose another name.') : '';
      save.disabled = !name || duplicate;
    };
    dialog.querySelector('form').onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      input.readOnly = save.disabled = true;
      const change = target.id ? { operation: 'rename', id: target.id } : { operation: 'save', source: target };
      const result = await act('saved-region', { ...change, scope, name: input.value.trim() });
      if (!dialog.open) return;
      if (result.ok && result.value) return dialog.close();
      input.readOnly = save.disabled = false;
      error.textContent = result.error || t('The selected region is unavailable. Select a region again.');
      input.focus();
    };
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  }

  function navigateWindows(event) {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const cards = [...event.currentTarget.children];
    const index = cards.indexOf(event.target);
    if (index < 0) return;
    event.preventDefault();
    // The grid uses auto-fill, so resizing the panel can change the row length.
    let columns = 1;
    while (columns < cards.length && cards[columns].offsetTop === cards[0].offsetTop) columns++;
    const right = document.documentElement.dir === 'rtl' ? -1 : 1;
    const next = {
      Home: 0, End: cards.length - 1,
      ArrowLeft: index - right, ArrowRight: index + right,
      ArrowUp: index - columns, ArrowDown: index + columns,
    };
    cards[next[event.key]]?.focus();
  }

  function chooseWindow(scope, target, t, act) {
    const dialog = document.createElement('dialog');
    dialog.id = 'capture-windows';
    dialog.setAttribute('aria-labelledby', 'capture-windows-title');
    const title = document.createElement('h2');
    title.id = 'capture-windows-title';
    title.textContent = t('Choose a window');
    const list = document.createElement('div');
    list.className = 'window-list';
    list.addEventListener('keydown', navigateWindows);
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    message.tabIndex = -1;
    const hint = document.createElement('p');
    hint.textContent = t('Select a window again after restarting Artёmio.');
    const refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.textContent = t('Refresh');
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = t('Cancel');
    cancel.onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    dialog.append(title, refresh, cancel, message, list, hint);
    document.body.append(dialog);
    dialog.showModal();

    refresh.onclick = async () => {
      refresh.disabled = true;
      list.replaceChildren();
      message.textContent = t('Loading');
      message.focus();
      const { ok, value, error } = await act('capture-windows');
      if (!dialog.open) return;
      const restoreFocus = document.activeElement === message;
      refresh.disabled = false;
      message.textContent = !ok ? error : !value.length ? t('No windows available. Open a window and try again.') : '';
      for (const { id, name, preview } of ok ? value : []) {
        const button = document.createElement('button');
        button.type = 'button';
        button.title = name || t('Window');
        if (target?.id === id) button.setAttribute('aria-current', 'true');
        const caption = document.createElement('span');
        caption.textContent = button.title;
        if (preview) {
          const image = document.createElement('img');
          image.src = preview;
          image.alt = '';
          button.append(image);
        }
        button.append(caption);
        button.onclick = () => {
          dialog.close();
          return act('select-capture-target', { scope, kind: 'window', id });
        };
        list.append(button);
      }
      if (restoreFocus) (list.querySelector('[aria-current]') || list.firstElementChild || refresh).focus();
    };
    return refresh.onclick();
  }

  const previewPickers = new WeakSet();
  function bindPreview(select, act) {
    if (previewPickers.has(select)) return;
    previewPickers.add(select);
    let active = false;
    function clear() {
      if (!active) return;
      active = false;
      void act('preview-display', null);
    }
    function preview({ type, target }) {
      if (target.localName !== 'option') return;
      const { value } = target;
      const region = value.startsWith('region:');
      if (region && type === 'click') return clear();
      if (!region && select.id !== 'quick-display') return clear();
      active = region || type === 'pointerover';
      void act('preview-display', type === 'pointerover' ? { hover: value } : value);
    }
    function leave({ target, relatedTarget }) {
      // Reuse the overlay when moving directly between options on the same display.
      if (target.localName === 'option' && relatedTarget?.localName !== 'option') clear();
    }
    for (const event of ['focusin', 'pointerover', 'click']) select.addEventListener(event, preview);
    for (const event of ['focusout', 'pointerout']) select.addEventListener(event, leave);
  }

  function render(select, state, scope, t, act) {
    select.parentElement.hidden = !!state.wayland;
    if (state.wayland) return;
    bindPreview(select, act);
    const context = scope === 'context';
    const { displayId, screenshotTarget, contextTarget, savedRegions = [] } = state.preferences;
    const target = context ? contextTarget : screenshotTarget;
    const displays = state.displays || [];
    const options = [['', t(context ? 'Monitors' : 'Monitor with the Artёmio window')]];
    if (!context) {
      for (const display of displays) options.push([display.id, display.label || t('Monitor {index}', display)]);
      if (displayId && !options.some(([id]) => id === displayId)) options.push([displayId, t('Disconnected monitor')]);
    }
    for (const region of savedRegions) options.push(['region:' + region.id, describe(region, displays, t)]);
    const saved = target?.kind === 'region' && target.id;
    const selected = saved ? 'region:' + target.id : target ? 'current' : context ? '' : displayId || '';
    const label = describe(target, displays, t);
    if (target && !saved) options.push(['current', label]);
    options.push(['region', t('Select a region…')], ['window', t('Choose a window…')]);
    if (target?.kind === 'region') {
      if (saved) options.push(['edit-region', t('Edit region…')]);
      if (target.rect) options.push(['name-region', t(saved ? 'Rename region…' : 'Save region…')]);
      options.push(['delete-region', t('Delete region')]);
    }
    window.ArtemioControls.setOptions(select, options, selected);
    select.title = label || select.selectedOptions?.[0]?.textContent || '';
    select.disabled = !!state.capturing;
    select.onchange = async () => {
      const value = select.value;
      if (value === 'current') return;
      if (value.startsWith('region:')) {
        return act('saved-region', { operation: 'select', scope, id: value.slice('region:'.length) });
      }
      if (value === 'edit-region') {
        select.value = selected;
        return act('select-capture-target', { scope, kind: 'region', id: target.id });
      }
      if (value === 'name-region') {
        select.value = selected;
        return nameRegion(scope, target, savedRegions, displays, t, act);
      }
      if (value === 'delete-region') {
        select.value = selected;
        if (saved) return act('saved-region', { operation: 'delete', scope, id: target.id });
        return act('widget-preferences', context ? { contextDisplays: [] } : { displayId: displayId || '' });
      }
      if (value === 'region' || value === 'window') {
        // Keep the previous source if the picker is cancelled.
        select.value = selected;
        if (value === 'window') return chooseWindow(scope, target, t, act);
        const { ok, value: region } = await act('select-capture-target', { scope, kind: 'region' });
        if (!ok || region?.kind !== 'region') return;
        // The next state update may arrive after the dialog opens. Restore its focus target now.
        select.disabled = false;
        select.focus({ preventScroll: true });
        return nameRegion(scope, region, savedRegions, displays, t, act, 'Skip');
      }
      if (context) return act('widget-preferences', { contextDisplays: [] });
      if (select.id === 'quick-display') void act('preview-display', value);
      return act('widget-preferences', { displayId: value });
    };
  }

  return { render, describe };
})();
