window.createArtemioModeEditor = function createModeEditor({ $, act, autosave, setOptions, modeName, t, getState, getLocale, isVisible, onChange }) {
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
    return autosave.pending('mode') || !hasDraft() || window.confirm(t('Discard unsaved changes to this mode?'));
  }

  const modeFields = { 'mode-name': 'name', 'mode-instructions': 'instructions', 'mode-notes-template': 'notesTemplate' };
  const dirty = new Set();

  function renderEditorField(id, value, reset = false) {
    const input = $(id);
    value ??= '';
    const untouched = !dirty.has(id) && document.activeElement !== input &&
      (input.dataset.saved === undefined || input.value === input.dataset.saved);
    if ((reset || untouched) && input.value !== value) {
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
      label.readOnly = prompt.readOnly = !!busy || modeActionPending;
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
    for (const id of ['mode-name', 'mode-instructions', 'mode-notes-template']) $(id).readOnly = !!busy || modeActionPending;
    for (const { key, input, restoring } of sharedFields) {
      input.readOnly = !!busy || modeActionPending;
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

  async function saveMode() {
    const snapshot = new Map(draftFields.filter(field => dirty.has(field.id)).map(field => [field, field.value]));
    if (!snapshot.size) return true;
    const payload = { id: editingModeId };
    for (const [id, key] of Object.entries(modeFields)) {
      if (dirty.has(id)) payload[key] = $(id).value;
    }
    if (actions.some(({ label, prompt }) => dirty.has(label.id) || dirty.has(prompt.id))) {
      payload.quickActions = actions.map(({ label, prompt }) => ({ label: label.value, prompt: prompt.value }));
    }
    const result = await act('save-mode', payload);
    if (!result.ok) return false;
    for (const [field, value] of snapshot) {
      if (field.value !== value) continue;
      dirty.delete(field.id);
      delete field.dataset.saved;
    }
    if (!draftFields.some(field => dirty.has(field.id))) modeStatus = 'Saved';
    if (result.value) onChange(result.value);
    return true;
  }

  // Send only touched fields so localized defaults follow future locale changes.
  async function saveShared() {
    const edited = sharedFields.filter(({ input }) => dirty.has(input.id));
    if (!edited.length) return true;
    const values = Object.fromEntries(edited.map(({ key, input, restoring }) => [key, restoring ? '' : input.value]));
    const result = await act('preferences', values);
    if (!result.ok) return false;
    for (const field of edited) {
      if ((field.restoring ? '' : field.input.value) !== values[field.key]) continue;
      dirty.delete(field.input.id);
      delete field.input.dataset.saved;
      field.restoring = false;
    }
    sharedPromptsStatus = 'Saved';
    if (result.value) onChange(result.value);
    return true;
  }

  for (const input of [...draftFields, ...sharedFields.map(field => field.input)]) {
    input.onblur = () => {
      if (!dirty.has(input.id) && input.dataset.saved !== undefined && input.value !== input.dataset.saved) {
        input.value = input.dataset.saved;
        $('mode-dirty').hidden = !hasDraft();
      }
    };
  }

  async function changeModeSettings(name, payload, onSuccess) {
    if (modeActionPending) return;
    const active = document.activeElement;
    modeActionPending = true;
    render(getState());
    let next;
    try {
      if (autosave.pending('mode') && !await autosave.flush('mode')) return;
      if (!name) {
        onSuccess();
        return;
      }
      const result = await act(name, payload);
      if (result.ok) {
        next = result.value;
        onSuccess(next);
      }
    } finally {
      modeActionPending = false;
      onChange(next || getState());
      if (isVisible() && active && $('page-modes').contains(active) && document.activeElement === document.body) {
        (active.closest('[hidden]') || active.disabled ? $('mode-select') : active).focus();
      }
    }
  }
  $('mode-select').onchange = () => {
    if (!canDiscardDraft()) {
      $('mode-select').value = editingModeId;
      return;
    }
    const id = $('mode-select').value;
    return changeModeSettings(null, null, () => { editingModeId = id; modeStatus = ''; });
  };
  $('mode-preview').ontoggle = updateModePreview;
  for (const field of draftFields) field.oninput = () => {
    dirty.add(field.id);
    autosave.schedule('mode', saveMode);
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
  $('save-mode').onclick = () => {
    for (const field of draftFields) if (field.value !== field.dataset.saved) dirty.add(field.id);
    if (!autosave.pending('mode') && draftFields.some(field => dirty.has(field.id))) autosave.schedule('mode', saveMode);
    return autosave.flush('mode');
  };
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
    let changed = false;
    for (const { key, input, reset, restoring } of sharedFields) {
      // An explicit override can match the current translation but stay pinned across languages.
      const overridden = s.sharedPromptEdits?.includes(key);
      reset.disabled = modeActionPending || !s.sharedPromptDefaults || restoring ||
        (!overridden && input.value === s.sharedPromptDefaults[key]);
      if (input.value !== input.dataset.saved || (restoring && overridden)) changed = true;
    }
    const status = changed ? 'Unsaved changes' : sharedPromptsStatus;
    $('shared-prompts-status').textContent = t(status);
    $('shared-prompts-status').hidden = !status;
  }

  for (const field of sharedFields) {
    field.input.oninput = () => {
      field.restoring = false;
      dirty.add(field.input.id);
      autosave.schedule('shared-prompts', saveShared);
      sharedPromptsStatus = '';
      updateSharedControls(getState());
    };
    field.reset.onclick = () => {
      const state = getState();
      field.restoring = true;
      field.input.value = state.sharedPromptDefaults[field.key];
      field.input.scrollTop = 0;
      dirty.add(field.input.id);
      autosave.schedule('shared-prompts', saveShared);
      sharedPromptsStatus = '';
      updateSharedControls(state);
    };
  }
  $('save-base').onclick = () => {
    for (const { input } of sharedFields) if (input.value !== input.dataset.saved) dirty.add(input.id);
    if (!autosave.pending('shared-prompts') && sharedFields.some(({ input }) => dirty.has(input.id))) autosave.schedule('shared-prompts', saveShared);
    return autosave.flush('shared-prompts');
  };

  return { render };
};
