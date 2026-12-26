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

  function setPressed(button, pressed, inactiveIcon, activeIcon) {
    button.setAttribute('aria-pressed', String(pressed));
    inactiveIcon.toggleAttribute('hidden', pressed);
    activeIcon.toggleAttribute('hidden', !pressed);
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

  return { bindActions, bindNavigation, bindSelections, escapeHtml, labelButton, quickActionLabel, setOptions, setPressed, updateNoteLength };
})();
