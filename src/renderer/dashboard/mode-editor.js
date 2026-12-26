window.createArtemioModeEditor = function createModeEditor({ $, act, autosave, setOptions, modeName, t, getState, getLocale, isVisible, onChange }) {
  let editingModeId = null;
  let modeActionPending = false;
  let modeStatus = '';
  let previewKey, previewTimer;
  const modeFields = { 'mode-name': 'name', 'mode-instructions': 'instructions', 'mode-notes-template': 'notesTemplate' };
  const sharedFields = { 'base-instructions': 'baseInstructions', 'transcribe-instructions': 'transcribeInstructions' };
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
    $('mode-name').dataset.mode = mode.id;
    const plain = mode.id === 'plain';
    $('mode-editor').hidden = $('duplicate-mode').hidden = $('mode-preview-help').hidden = plain;
    $('plain-mode-help').hidden = !plain;
    $('activate-mode').hidden = mode.id === s.modeId;
    const builtIn = s.builtinModeIds?.includes(mode.id);
    $('delete-mode').hidden = builtIn !== false;
    $('reset-mode').hidden = plain || !builtIn;
    $('mode-select').disabled = modeActionPending;
    for (const id of ['reset-mode', 'duplicate-mode', 'activate-mode', 'delete-mode', 'new-mode']) $(id).disabled = !!busy || modeActionPending;
    for (const id of [...Object.keys(modeFields), ...Object.keys(sharedFields)]) $(id).readOnly = !!busy || modeActionPending;
    renderEditorField('base-instructions', s.preferences.baseInstructions);
    renderEditorField('transcribe-instructions', s.preferences.transcribeInstructions);
    $('mode-status').textContent = t(modeStatus);
    $('mode-status').hidden = !modeStatus;
    updateModePreview();
  }

  function modeDraft() {
    const name = $('mode-name').value;
    const instructions = $('mode-instructions').value;
    const notesTemplate = $('mode-notes-template').value;
    return { id: editingModeId, name, instructions, notesTemplate };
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

  function bindEditor(key, fields, action) {
    const ids = Object.keys(fields);
    async function save() {
      // Sending untouched localized defaults would pin them to the previous language.
      const edited = ids.filter(id => dirty.has(id));
      if (!edited.length) return true;
      const payload = Object.fromEntries(edited.map(id => [fields[id], $(id).value]));
      if (fields === modeFields) payload.id = editingModeId;
      const result = await act(action, payload);
      if (!result.ok) return false;
      for (const id of edited) {
        if ($(id).value !== payload[fields[id]]) continue;
        dirty.delete(id);
        delete $(id).dataset.saved;
      }
      onChange(result.value);
      return true;
    }
    for (const id of ids) {
      const input = $(id);
      input.oninput = () => {
        dirty.add(id);
        autosave.schedule(key, save);
        if (fields === modeFields) {
          modeStatus = '';
          $('mode-status').hidden = true;
          updateModePreview();
        }
      };
      // Apply trimmed text and restored defaults only once the caret has left.
      input.onblur = () => {
        if (!dirty.has(id) && input.value !== input.dataset.saved) input.value = input.dataset.saved;
      };
    }
  }
  bindEditor('mode', modeFields, 'save-mode');
  bindEditor('shared-prompts', sharedFields, 'preferences');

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
    const id = $('mode-select').value;
    return changeModeSettings(null, null, () => { editingModeId = id; modeStatus = ''; });
  };
  $('mode-preview').ontoggle = updateModePreview;
  $('new-mode').onclick = async () => {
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
  $('reset-mode').onclick = async () => {
    const mode = getState().modes.find(m => m.id === editingModeId);
    if (window.confirm(t('Restore defaults for “{name}”? Changes to the name, instructions and notes template will be lost.', { name: modeName(t, mode) }))) {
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

  return { render };
};
