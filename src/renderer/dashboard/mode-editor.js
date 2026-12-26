window.createArtemioModeEditor = function createModeEditor({ $, act, setOptions, modeName, t, getState, getLocale, isVisible, onChange }) {
  let editingModeId = null;
  let modeActionPending = false;
  let modeStatus = '', sharedPromptsStatus = '';
  let previewKey, previewTimer;
  const draftFields = ['mode-name', 'mode-instructions', 'mode-notes-template'].map($);
  const sharedFields = ['base', 'transcribe', 'fulfill'].map(name => ({
    key: name + 'Instructions',
    input: $(name + '-instructions'),
    reset: $('reset-' + name + '-instructions'),
    restoring: false,
  }));
  const editor = $('mode-editor');
  const save = $('save-mode');

  const actions = Array.from({ length: 9 }, (_, i) => {
    const row = document.createElement('div');
    const slot = document.createElement('span');
    slot.textContent = String(i + 1);
    const label = document.createElement('input');
    const prompt = document.createElement('textarea');
    label.id = 'mode-action-label-' + i;
    prompt.id = 'mode-action-prompt-' + i;
    label.maxLength = 60;
    prompt.maxLength = 4000;
    prompt.rows = 2;
    prompt.addEventListener('input', () => updateLabel(getState(), i));
    draftFields.push(label, prompt);
    row.append(slot, label, prompt);
    $('mode-action-rows').append(row);
    return { label, prompt };
  });

  function updateLabel(s, i) {
    const { label, prompt } = actions[i];
    const custom = prompt.value.trim() || s.preferences.quickReplies?.[i]?.trim();
    label.placeholder = window.ArtemioControls.quickActionLabel(t, i, custom, s.modeActionDefaults?.[editingModeId]?.[i]);
  }

  function hasDraft() {
    return draftFields.some(field => field.value !== field.dataset.saved);
  }

  function canDiscardDraft() {
    return !hasDraft() || window.confirm(t('Discard unsaved changes to this mode?'));
  }

  function renderEditorField(id, value, reset = false) {
    const input = $(id);
    value ??= '';
    if ((reset || input.dataset.saved === undefined || input.value === input.dataset.saved) && input.value !== value) {
      input.value = value;
    }
    input.dataset.saved = value;
  }
  function render(s) {
    const busy = s.busy || s.requesting;
    const findMode = id => s.modes.find(entry => entry.id === id);
    const mode = findMode(editingModeId) ?? findMode(s.modeId) ?? s.modes[0];
    if (!mode) return;
    editingModeId = mode.id;
    setOptions($('mode-select'), s.modes.map(m => [m.id, m.id === s.modeId ? t('{mode} (active)', {mode:modeName(t,m)}) : modeName(t,m)]), mode.id);
    const reset = $('mode-name').dataset.mode !== mode.id;
    renderEditorField('mode-name', modeName(t, mode), reset);
    renderEditorField('mode-instructions', mode.instructions, reset);
    renderEditorField('mode-notes-template', mode.notesTemplate, reset);
    actions.forEach(({ label, prompt }, i) => {
      const row = mode.quickActions?.[i];
      const preset = s.modeActionDefaults?.[mode.id]?.[i];
      const shared = s.preferences.quickReplies?.[i];
      renderEditorField(label.id, row?.label, reset);
      renderEditorField(prompt.id, row?.prompt, reset);
      label.setAttribute('aria-label', t('Button label {n}', { n: i + 1 }));
      prompt.setAttribute('aria-label', t('Action prompt {n}', { n: i + 1 }));
      updateLabel(s, i);
      prompt.placeholder = shared || preset?.prompt || s.quickReplyDefaults?.[i] || '';
      label.readOnly = prompt.readOnly = modeActionPending;
    });
    $('mode-dirty').hidden = !hasDraft();
    $('mode-name').dataset.mode = mode.id;
    const plain = mode.id === 'plain';
    editor.hidden = $('mode-buttons').hidden = $('duplicate-mode').hidden = $('mode-preview-help').hidden = plain;
    save.querySelector('kbd').textContent = ArtemioI18n.formatShortcut('CommandOrControl+S', s);
    $('plain-mode-help').hidden = !plain;
    $('activate-mode').hidden = mode.id === s.modeId;
    const builtIn = s.builtinModeIds?.includes(mode.id);
    $('delete-mode').hidden = builtIn !== false;
    $('reset-mode').hidden = plain || !builtIn;
    $('mode-select').disabled = modeActionPending;
    for (const id of ['save-mode', 'reset-mode', 'duplicate-mode', 'activate-mode', 'delete-mode', 'new-mode', 'save-base']) $(id).disabled = !!busy || modeActionPending;
    for (const id of ['mode-name', 'mode-instructions', 'mode-notes-template']) $(id).readOnly = modeActionPending;
    for (const { key, input, restoring } of sharedFields) {
      input.readOnly = modeActionPending;
      renderEditorField(input.id, s.preferences[key]);
      if (restoring && s.sharedPromptDefaults && input.value !== s.sharedPromptDefaults[key]) input.value = s.sharedPromptDefaults[key];
    }
    $('mode-status').textContent = t(modeStatus);
    $('mode-status').hidden = !modeStatus;
    updateSharedControls(s);
    updateModePreview();
  }

  function modeDraft() {
    const name = $('mode-name').value;
    const instructions = $('mode-instructions').value;
    const notesTemplate = $('mode-notes-template').value;
    const draft = { id: editingModeId, name, instructions, notesTemplate };
    if (actions.some(({ label, prompt }) => label.value || prompt.value || label.dataset.saved || prompt.dataset.saved)) {
      draft.quickActions = actions.map(({ label, prompt }) => ({ label: label.value, prompt: prompt.value }));
    }
    return draft;
  }

  function updateModePreview() {
    const state = getState();
    if (!state || !isVisible() || !$('mode-preview').open) return;
    const { id, name, instructions } = modeDraft();
    const draft = { id, name, instructions };
    const { baseInstructions, language, smart, systemContext } = state.preferences;
    const context = systemContext ? state.contextItems.filter(item => item.enabled) : [];
    const key = JSON.stringify([draft, baseInstructions, language, getLocale(), smart, context]);
    if (previewKey === key) return;
    previewKey = key;
    clearTimeout(previewTimer);
    $('mode-preview-text').value = '';
    previewTimer = setTimeout(async () => {
      const result = await act('preview-mode', draft);
      if (previewKey !== key) return;
      if (result.ok) $('mode-preview-text').value = result.value;
      else previewKey = undefined;
    }, 120);
  }

  async function changeModeSettings(name, payload, onSuccess) {
    if (modeActionPending) return;
    modeActionPending = true;
    render(getState());
    let next;
    try {
      const result = await act(name, payload);
      if (result.ok) {
        next = result.value;
        onSuccess(next);
      }
    } finally {
      modeActionPending = false;
      onChange(next || getState());
    }
  }
  $('mode-select').onchange = () => {
    if (!canDiscardDraft()) {
      $('mode-select').value = editingModeId;
      return;
    }
    editingModeId = $('mode-select').value;
    modeStatus = '';
    render(getState());
  };
  $('mode-preview').ontoggle = updateModePreview;
  for (const field of draftFields) field.oninput = () => {
    const firstEdit = $('mode-dirty').hidden;
    $('mode-dirty').hidden = !hasDraft();
    modeStatus = '';
    $('mode-status').hidden = true;
    if (firstEdit && !$('mode-dirty').hidden) field.scrollIntoView?.({ block: 'nearest' });
    updateModePreview();
  };
  // Keep the shared prompt editor's independent save action separate.
  editor.addEventListener('keydown', event => {
    if (event.isComposing || event.defaultPrevented || event.altKey || event.shiftKey ||
        !(event.metaKey || event.ctrlKey) || event.code !== 'KeyS') return;
    event.preventDefault();
    if (!save.disabled && hasDraft()) save.click();
  });
  $('new-mode').onclick = async () => {
    if (!canDiscardDraft()) return;
    await changeModeSettings('new-mode', undefined, s => { editingModeId = s.modeId; modeStatus = ''; });
    $('mode-name').focus();
  };
  $('duplicate-mode').onclick = async () => {
    await changeModeSettings('duplicate-mode', modeDraft(), s => {
      editingModeId = s.createdModeId;
      modeStatus = 'Copy created. Make it active to use it in chat.';
    });
    $('mode-name').focus();
  };
  $('save-mode').onclick = () => changeModeSettings('save-mode', modeDraft(), () => {
    delete $('mode-name').dataset.mode;
    modeStatus = 'Saved';
  });
  $('reset-mode').onclick = async () => {
    const mode = getState().modes.find(m => m.id === editingModeId);
    if (window.confirm(t('Restore defaults for “{name}”? Changes to the name, instructions, quick actions and notes template will be lost.', { name: modeName(t, mode) }))) {
      await changeModeSettings('reset-mode', mode.id, () => {
        delete $('mode-name').dataset.mode;
        modeStatus = 'Mode defaults restored.';
      });
    }
  };
  $('activate-mode').onclick = () => changeModeSettings('mode', editingModeId, () => { modeStatus = 'Active mode changed'; });
  $('delete-mode').onclick = async () => {
    const mode = getState().modes.find(m => m.id === editingModeId);
    if (window.confirm(t('Delete the mode “{name}”?',{name:modeName(t,mode)}))) {
      await changeModeSettings('delete-mode', mode.id, () => { editingModeId = null; modeStatus = ''; });
    }
  };
  function updateSharedControls(s) {
    let dirty = false;
    for (const { key, input, reset, restoring } of sharedFields) {
      // An explicit override can match the current translation but stay pinned across languages.
      const overridden = s.sharedPromptEdits?.includes(key);
      reset.disabled = modeActionPending || !s.sharedPromptDefaults || restoring ||
        (!overridden && input.value === s.sharedPromptDefaults[key]);
      if (input.value !== input.dataset.saved || (restoring && overridden)) dirty = true;
    }
    const status = dirty ? 'Unsaved changes' : sharedPromptsStatus;
    $('shared-prompts-status').textContent = t(status);
    $('shared-prompts-status').hidden = !status;
  }

  for (const field of sharedFields) {
    field.input.oninput = () => {
      field.restoring = false;
      sharedPromptsStatus = '';
      updateSharedControls(getState());
    };
    field.reset.onclick = () => {
      const state = getState();
      field.restoring = true;
      field.input.value = state.sharedPromptDefaults[field.key];
      field.input.scrollTop = 0;
      sharedPromptsStatus = '';
      updateSharedControls(state);
    };
  }
  $('save-base').onclick = () => {
    // Reset by clearing the override, so future translations and defaults still apply.
    const values = Object.fromEntries(sharedFields.map(({ key, input, restoring }) => [key, restoring ? '' : input.value]));
    return changeModeSettings('preferences', values, () => {
      for (const field of sharedFields) {
        delete field.input.dataset.saved;
        field.restoring = false;
      }
      sharedPromptsStatus = 'Saved';
    });
  };

  return { render };
};
