window.ArtemioControls = (() => {
  const entities = new Map([
    ['&', '&amp;'], ['<', '&lt;'], ['>', '&gt;'], ['"', '&quot;'], ["'", '&#39;'],
  ]);

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, symbol => entities.get(symbol));
  }

  function setOptions(select, entries, selected, asText = value => value ?? '') {
    const key = JSON.stringify(entries);
    if (key !== select.dataset.options) {
      const fragment = document.createDocumentFragment();
      for (const [value, label] of entries) {
        const option = document.createElement('option');
        option.setAttribute('value', asText(value));
        option.textContent = asText(label);
        fragment.append(option);
      }
      // A customizable select may also own a button and selectedcontent.
      for (const old of select.querySelectorAll('option')) old.remove();
      select.append(fragment);
      select.dataset.options = key;
    }
    select.value = selected;
  }

  function bindActions(act, commands) {
    for (const [id, command] of Object.entries(commands)) {
      document.getElementById(id).onclick = () => act(command);
    }
  }

  // Read at dispatch time: rendering may replace a select's options or the select itself.
  function bindSelections(act, command, fields) {
    for (const [id, field] of Object.entries(fields)) {
      document.getElementById(id).onchange = () => {
        const { value } = document.getElementById(id);
        return act(command, { [field]: value });
      };
    }
  }

  function labelButton(button, text) {
    button.setAttribute('aria-label', text);
    button.title = text;
  }

  // Match saveMemory's trimmed length. A native maxlength would discard
  // the end of a paste before the user has a chance to edit it.
  function updateNoteLength(input, counter, warning, save) {
    const limit = 1200;
    const length = input.value.trim().length;
    const over = length > limit;
    counter.textContent = length + ' / ' + limit;
    input.setAttribute('aria-invalid', String(over));
    warning.hidden = !over;
    save.disabled = !length || over || input.readOnly;
  }

  function renderHideWindowsButton(state) {
    const button = document.getElementById('hide-windows');
    const shortcut = ArtemioI18n.formatShortcut(state.preferences.shortcuts?.hideWindows, state);
    button.title = [button.getAttribute('aria-label'), shortcut].filter(Boolean).join(' · ');
  }

  function setPressed(button, pressed, inactiveIcon, activeIcon) {
    button.setAttribute('aria-pressed', String(pressed));
    inactiveIcon.toggleAttribute('hidden', pressed);
    activeIcon.toggleAttribute('hidden', !pressed);
  }

  function renderScreenControls(state, t, act, rowClass) {
    const group = document.getElementById('context-displays');
    group.hidden = !!state.wayland;
    if (group.hidden) return;
    const ids = state.preferences.contextDisplays || [];
    const target = state.preferences.contextTarget;
    const total = target ? 1 : ids.length;
    const displays = state.displays || [];
    const list = group.querySelector('.context-options');
    window.ArtemioCaptureSources.render(document.getElementById('context-source'), state, 'context', t, act);
    list.hidden = !!target;
    const text = document.getElementById('window-text-options');
    text.hidden = target?.kind !== 'window' || !target.id;
    const paused = !!state.session?.incognito || state.modeId === 'plain' || !!state.preferences.transcribeMode;
    document.getElementById('window-text-paused').hidden = !paused;
    for (const field of ['selection', 'document']) {
      const input = document.getElementById('window-' + field);
      input.checked = !text.hidden && !!target.text?.[field];
      input.disabled = text.hidden || !!state.capturing || (paused && !input.checked);
      input.setAttribute('aria-describedby', paused ? 'window-text-paused' : 'window-text-help');
      input.onchange = text.hidden ? null : () => act('window-text', { id:target.id, field, enabled:input.checked });
    }
    const active = state.screenContext?.active || 0;
    const summary = group.querySelector('summary');
    const status = total ? t(target ? 'Active sources: {active} of {total}' : 'Active monitors: {active} of {total}', { active, total }) : t('Screen context off');
    summary.textContent = t('Always use screen context') + ' · ' + status;
    const warn = group.querySelector('[role=status]');
    warn.hidden = !total || (active === total && !state.preferences.transcribeMode);
    const unavailable = target?.kind === 'window' && !target.id;
    warn.textContent = t(unavailable ? 'The selected window is unavailable. Choose a window again.'
      : active !== total ? 'Waiting for frames. Check the selected source and screen recording permission.'
        : 'Screen context stays local while screenshot transcription is on.');
    const history = document.getElementById('screen-history');
    const duration = document.getElementById('screen-history-value');
    const showDuration = () => {
      const label = t('{seconds} s', {seconds:history.value});
      duration.textContent = label;
      history.setAttribute('aria-valuetext', label);
    };
    if (!history.dataset.editing) history.value = String(state.preferences.screenHistorySeconds ?? 30);
    showDuration();
    history.oninput = () => { history.dataset.editing = 'true'; showDuration(); };
    history.onchange = () => {
      delete history.dataset.editing;
      return act('widget-preferences', {screenHistorySeconds:Number(history.value)});
    };
    const searchStatus = document.getElementById('screen-search-status');
    const message = {
      downloading: 'Downloading the local model. Keyword search is available.',
      keywords: 'The local model is unavailable. Searching by keyword.',
      unavailable: 'Screen text recognition is unavailable. Selecting frames by time.',
      tesseract: 'Install Tesseract to search screen text. Frames are selected by time.',
    }[state.screenContext?.search];
    searchStatus.hidden = !total || !message;
    searchStatus.textContent = message ? t(message) : '';
    const stop = group.querySelector('button');
    stop.hidden = !total;
    stop.onclick = () => act('widget-preferences', {contextDisplays:[]});
    const options = displays.map(({id, index, label}) => [id, [t('Monitor {index}',{index}),label].filter(Boolean).join(' · ')]);
    for (const id of ids) {
      if (!displays.some(d => d.id === id)) options.push([id,t('Disconnected monitor')]);
    }
    const key = JSON.stringify(options);
    if (list.dataset.key !== key) {
      list.replaceChildren();
      for (const [id,label] of options) {
        const row = document.createElement('label');
        row.className = rowClass;
        const caption = document.createElement('span');
        caption.textContent = label;
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = id;
        input.setAttribute('aria-describedby', 'context-help');
        input.onchange = () => act('widget-preferences', {
          contextDisplays: [...list.querySelectorAll('input')].filter(item => item.checked).map(item => item.value),
        });
        if (rowClass === 'quick-row' && displays.some(d => d.id === id)) {
          input.onfocus = row.onpointerenter = () => act('preview-display', id);
          input.onblur = row.onpointerleave = () => act('preview-display', null);
        }
        row.append(caption, input);
        list.append(row);
      }
      list.dataset.key = key;
    }
    for (const input of list.querySelectorAll('input')) input.checked = ids.includes(input.value);
  }

  // The mode editor previews the very same caption as the chat action strip.
  const quickLabels = ['Answer', 'Shorter', 'Explain', 'Example', 'Questions', 'Recap', 'Fact check', 'Next steps', 'Missing details'];
  function quickActionLabel(t, index, customPrompt, preset) {
    return customPrompt || preset?.label || t(quickLabels[index]);
  }

  // Keep the normal Tab order. Arrows are an additional way to move within a group.
  function bindNavigation(group, vertical = false) {
    const previous = vertical ? 'ArrowUp' : 'ArrowLeft';
    const next = vertical ? 'ArrowDown' : 'ArrowRight';
    group.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
          ![previous, next, 'Home', 'End'].includes(event.key)) return;
      const buttons = [...group.querySelectorAll('button:not([hidden]):not(:disabled)')];
      const from = buttons.indexOf(event.target);
      if (from < 0) return;
      event.preventDefault();
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (from + (event.key === previous ? -1 : 1) + buttons.length) % buttons.length;
      if (index === from) return;
      buttons[index].focus();
      buttons[index].click();
    });
  }

  return { bindActions, bindNavigation, quickActionLabel, updateNoteLength, bindSelections, escapeHtml, labelButton, setOptions, setPressed, renderHideWindowsButton, renderScreenControls };
})();
