window.ArtemioCaptureSources = (() => {
  function describe(target, displays, t) {
    if (!target) return '';
    if (target.kind === 'window') {
      if (!target.id) return t('Window') + ' · ' + t('Unavailable');
      return [t('Window'), target.name].filter(Boolean).join(' · ');
    }
    const display = displays.find(item => item.id === target.displayId && item.rotation === target.rotation &&
      item.size?.width === target.size?.width && item.size?.height === target.size?.height);
    if (!display || !target.rect) return t('Screen region') + ' · ' + t('Unavailable');
    const { width, height } = target.rect;
    const monitor = displays.length > 1 ? ' #' + display.index : '';
    return t('Screen region') + monitor + ' · ' + width + ' × ' + height;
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

  function render(select, state, scope, t, act) {
    select.parentElement.hidden = !!state.wayland;
    if (state.wayland) return;
    const context = scope === 'context';
    const { displayId, screenshotTarget, contextTarget } = state.preferences;
    const target = context ? contextTarget : screenshotTarget;
    const displays = state.displays || [];
    const options = [['', t(context ? 'Monitors' : 'Monitor with the Artёmio window')]];
    if (!context) {
      for (const display of displays) options.push([display.id, display.label || t('Monitor {index}', display)]);
      if (displayId && !options.some(([id]) => id === displayId)) options.push([displayId, t('Disconnected monitor')]);
    }
    const selected = target ? 'current' : context ? '' : displayId || '';
    const label = describe(target, displays, t);
    if (target) options.push(['current', label]);
    options.push(['region', t('Select a region…')], ['window', t('Choose a window…')]);
    window.ArtemioControls.setOptions(select, options, selected);
    select.title = label || select.selectedOptions?.[0]?.textContent || '';
    select.disabled = !!state.capturing;
    select.onchange = () => {
      const value = select.value;
      if (value === 'current') return;
      if (value === 'region' || value === 'window') {
        // Keep the previous source if the picker is cancelled.
        select.value = selected;
        if (value === 'window') return chooseWindow(scope, target, t, act);
        return act('select-capture-target', { scope, kind: 'region' });
      }
      if (context) return act('widget-preferences', { contextDisplays: [] });
      if (select.id === 'quick-display') void act('preview-display', value);
      return act('widget-preferences', { displayId: value });
    };
  }

  return { render, describe };
})();
