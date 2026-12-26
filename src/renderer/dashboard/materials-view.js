window.createArtemioMaterialsView = function createMaterialsView({ $, act, setOptions, escape, chars, t, getState, getLocale, isVisible, onChange }) {
  let editingText, editingMaterialProfileId = null, editingProfileNameId = null;
  let materialProfileActionPending = false;
  const shortDate = ms => ms ? new Date(ms).toLocaleDateString(getLocale(), { month: 'short', day: 'numeric' }) : '';
  const contextToggle = $('start-use-context');
  contextToggle.onchange = async () => {
    const result = await act('widget-preferences', { systemContext: contextToggle.checked });
    if (!result.ok) contextToggle.checked = getState().preferences.systemContext !== false;
  };

  function materialsForProfile(items, id, s) {
    const globalId = s.materialProfiles[0].id;
    return items.filter(item => (item.profileId ?? globalId) === id);
  }
  function editedMaterialProfile(s = getState()) {
    return s.materialProfiles.find(profile => profile.id === (editingMaterialProfileId || s.materialProfileId)) || s.materialProfiles[0];
  }
  const drafts = new Map();
  const dictionary = $('vocabulary-source');
  const sample = $('vocabulary-sample');
  const output = $('vocabulary-output');
  let sampleRevision = 0;
  function resetSample() {
    sampleRevision++;
    output.textContent = '';
  }
  sample.oninput = resetSample;
  $('vocabulary-check').onsubmit = async event => {
    event.preventDefault();
    resetSample();
    if (!sample.value.trim()) return sample.focus();
    const revision = sampleRevision;
    const result = await act('test-vocabulary', {source:dictionary.value, text:sample.value});
    if (result.ok && revision === sampleRevision) output.textContent = result.value;
  };
  const savedText = (profile, s) => (profile.builtIn ? s.preferences.globalVocabulary : profile.vocabulary) || '';
  function renderVocabulary(profile, s) {
    for (const id of drafts.keys()) if (!s.materialProfiles.some(p => p.id === id)) drafts.delete(id);
    const source = drafts.get(profile.id) ?? savedText(profile, s);
    if (dictionary.dataset.profile !== profile.id) {
      $('vocabulary-status').textContent = '';
      sample.value = '';
      resetSample();
    }
    dictionary.dataset.profile = profile.id;
    if (dictionary.value !== source) dictionary.value = source;
    $('vocabulary-reset').disabled = $('vocabulary-save').disabled = !drafts.has(profile.id) || materialProfileActionPending;
  }
  dictionary.oninput = () => {
    resetSample();
    drafts.set(dictionary.dataset.profile, dictionary.value);
    $('vocabulary-status').textContent = '';
    renderVocabulary(editedMaterialProfile(), getState());
  };
  $('vocabulary-reset').onclick = () => {
    resetSample();
    drafts.delete(dictionary.dataset.profile);
    renderVocabulary(editedMaterialProfile(), getState());
  };
  $('vocabulary-save').onclick = async () => {
    const profileId = dictionary.dataset.profile;
    const source = dictionary.value;
    await changeMaterialProfile('save-vocabulary', { profileId, source }, () => {
      if (drafts.get(profileId) !== source) return;
      drafts.delete(profileId);
      if (profileId === dictionary.dataset.profile) $('vocabulary-status').textContent = t('Dictionary saved');
    });
    renderVocabulary(editedMaterialProfile(), getState());
  };
  function render(s) {
    const profile = editedMaterialProfile(s);
    renderVocabulary(profile, s);
    setOptions($('materials-select'), s.materialProfiles.map(item => [item.id, item.name]), profile.id);
    $('rename-material-profile').hidden = !!profile.builtIn;
    $('delete-material-profile').hidden = !!profile.builtIn;
    $('delete-material-profile').disabled = materialProfileActionPending;
    $('save-material-profile').disabled = materialProfileActionPending;
    const items = materialsForProfile(s.contextItems, profile.id, s);
    renderContext(items);
    renderKnowledge(s, profile.id, materialsForProfile(s.knowledgeDocuments, profile.id, s));
  }
  function startItem(item, disabled) {
    const row = document.createElement('label');
    row.className = 'check';
    const box = materialCheckbox(item);
    box.toggleAttribute('disabled', disabled);
    const description = document.createElement('span');
    const details = document.createElement('small');
    const parts = [t(item.kind === 'file' ? 'File' : 'Text'), chars(item.chars)];
    if (item.missing) parts.push(t('file not found'));
    details.textContent = parts.join(' · ');
    description.textContent = item.name ?? '';
    description.append(details);
    row.append(box, description);
    return row;
  }

  // State updates arrive during recording. Keep the current control in the
  // tab order and update just the checkboxes when the selection changes.
  const materialLists = new WeakMap();
  function renderMaterialList(list, items, disabled, createRow, empty, updateSelection) {
    const key = JSON.stringify([getLocale(), disabled, items.map(({ enabled: _enabled, ...item }) => item)]);
    if (materialLists.get(list) !== key) {
      materialLists.set(list, key);
      if (items.length) list.replaceChildren(...items.map(item => createRow(item, disabled)));
      else list.innerHTML = empty;
      return;
    }
    list.querySelectorAll('[data-toggle]').forEach((box, index) => {
      if (updateSelection) updateSelection(box, items[index]);
      else box.checked = Boolean(items[index].enabled);
    });
  }

  function renderStart(snapshot) {
    const { materialProfiles, materialProfileId, contextItems, modeId, contextChars } = snapshot;
    const profile = materialProfiles.find(entry => entry.id === materialProfileId);
    const items = materialsForProfile(contextItems, materialProfileId, snapshot);
    const plain = modeId === 'plain';
    $('start-material-profile').textContent = t('Materials profile: {name}', { name: profile.name });
    $('start-plain').hidden = !plain;
    contextToggle.hidden = $('start-context-help').hidden = plain || !items.length;
    contextToggle.checked = snapshot.preferences.systemContext !== false;
    $('start-context-off').hidden = contextToggle.hidden || contextToggle.checked;
    const list = $('start-context');
    list.classList.toggle('muted', plain);
    renderMaterialList(list, items, plain, startItem,
      `<p class="empty">${t('No context yet.')} <button class="link" data-goto="materials" data-section="material-files">${t('Add files or text')}</button></p>
       <p class="hint">${t('You can also add files and notes to the knowledge base on the Context page.')}</p>`);
    clearChat.hidden = plain || !items.some(entry => entry.enabled);
    $('start-context-total').textContent = items.length ? t('Ticked: {characters}', { characters: chars(contextChars) }) : '';
  }

  const clearChat = document.querySelector('[data-untick-all="chat"]');
  clearChat.onclick = () => act('untick-all-context', getState().materialProfileId);
  function materialCheckbox(item) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.dataset.toggle = item.id;
    input.toggleAttribute('checked', Boolean(item.enabled));
    return input;
  }

  async function changeSelection(event) {
    const input = event.target.closest('[data-toggle]');
    if (input) {
      const selection = { id: input.dataset.toggle, enabled: input.checked };
      const { ok } = await act('update-context', selection);
      if (!ok) input.checked = !input.checked;
    }
  }
  for (const id of ['start-context', 'context-list']) {
    $(id).addEventListener('change', changeSelection);
  }

  function contextRow(item) {
    const row = document.createElement('div');
    row.className = 'item';
    const box = materialCheckbox(item);
    box.setAttribute('aria-label', t('Include “{name}” in user context', { name: item.name }));

    const body = document.createElement('span');
    body.className = 'item-main';
    const name = document.createElement('strong');
    name.textContent = item.name;
    const details = document.createElement('small');
    const origin = item.kind === 'file' ? item.path : t('Pasted text');
    details.textContent = [origin, chars(item.chars), t('updated {date}', { date: shortDate(item.updatedAt) })].join(' · ');
    if (item.missing) {
      const warning = document.createElement('em');
      warning.textContent = t('file not found, using the last copy');
      details.append(' · ', warning);
    }
    body.append(name, details);
    row.append(box, body);
    function button(action, label) {
      const control = document.createElement('button');
      control.className = 'secondary';
      control.dataset[action] = item.id;
      control.textContent = label;
      row.append(control);
    }
    if (item.kind === 'text') button('edit', t('Edit'));
    button('remove', t('Remove'));
    return row;
  }

  function renderContext(items) {
    const list = $('context-list');
    renderMaterialList(list, items, false, contextRow, `<p class="empty">${t('No context yet.')}</p>`);
    const selected = items.filter(item => item.enabled);
    document.querySelector('[data-untick-all="profile"]').hidden = !selected.length;
    const total = selected.reduce((sum, item) => sum + item.chars, 0);
    $('context-total').textContent = items.length ? t('Checked in this profile: {characters}.', {characters:chars(total)}) : '';
  }

  const knowledgeList = $('knowledge-list');
  const editor = $('knowledge-note-editor');
  const noteName = $('knowledge-note-name');
  const noteBody = $('knowledge-note-body');
  const textEditor = $('text-editor');
  const textName = $('text-name');
  const textBody = $('text-body');
  let editingNote;
  // Keep the original values outside the DOM. Clicking the same action twice
  // should return to the draft, even if an asynchronous read just finished.
  function canReplace(...drafts) {
    return !drafts.some(draft => draft?.changed()) || window.confirm(t('Discard unsaved changes to your materials?'));
  }
  function startDraft(item, title, body, text) {
    // A different chat can become active while this window is in the background.
    editingMaterialProfileId = editedMaterialProfile().id;
    title.value = item?.name || '';
    body.value = text;
    const originalName = title.value;
    const originalText = body.value;
    return {
      id: item?.id, profileId: editingMaterialProfileId,
      changed: () => title.value !== originalName || body.value !== originalText,
    };
  }
  function resumeDraft(draft, item, body) {
    if (!draft) return false;
    if (draft.id !== item?.id && canReplace(draft)) return false;
    body.focus();
    return true;
  }
  function closeNote() {
    editingNote = null;
    editor.hidden = true;
    noteName.value = noteBody.value = '';
  }
  function updateNoteCount() {
    window.ArtemioControls.updateNoteLength(
      noteBody, $('knowledge-note-count'), $('knowledge-note-limit'), $('knowledge-note-save'));
  }
  noteBody.oninput = updateNoteCount;
  function openNote(item, text) {
    if (resumeDraft(editingNote, item, noteBody)) return;
    editingNote = startDraft(item, noteName, noteBody, text);
    editor.hidden = false;
    updateNoteCount();
    noteBody.focus({ preventScroll: true });
    editor.scrollIntoView?.({ block: 'nearest' });
  }
  $('add-knowledge-note').onclick = () => openNote(null, '');
  $('knowledge-note-cancel').onclick = () => {
    const id = editingNote?.id;
    closeNote();
    const edit = [...knowledgeList.querySelectorAll('[data-edit-note]')].find(button => button.dataset.editNote === id);
    (edit || $('add-knowledge-note')).focus();
  };
  editor.onsubmit = async event => {
    event.preventDefault();
    const target = editingNote;
    updateNoteCount();
    if (!target || $('knowledge-note-save').disabled) return;
    noteName.readOnly = noteBody.readOnly = $('knowledge-note-save').disabled = true;
    try {
      const { id, profileId } = target;
      const name = noteName.value, text = noteBody.value;
      const result = await act('save-memory', { id, profileId, name, text });
      if (result.ok && editingNote === target && name === noteName.value && text === noteBody.value) {
        closeNote();
        if (isVisible()) $('add-knowledge-note').focus({ preventScroll: true });
      }
    } finally {
      noteName.readOnly = noteBody.readOnly = false;
      updateNoteCount();
    }
  };
  knowledgeList.onchange = async ({ target }) => {
    const id = target.dataset.toggle;
    if (!id) return;
    const enabled = target.checked;
    const result = await act('set-knowledge-enabled', { id, enabled, profileId: editedMaterialProfile().id });
    if (!result.ok) target.checked = !enabled;
  };
  knowledgeList.onclick = async ({ target }) => {
    const edit = target.closest('[data-edit-note]');
    const remove = target.closest('[data-remove-knowledge]');
    if (!edit && !remove) return;
    const id = edit ? edit.dataset.editNote : remove.dataset.removeKnowledge;
    const item = getState().knowledgeDocuments.find(doc => doc.id === id);
    if (!item) return;
    if (edit) {
      const result = await act('memory-text', id);
      if (result.ok && editedMaterialProfile().id === item.profileId) openNote(item, result.value);
    } else if (window.confirm(t('Remove “{name}” from the knowledge base? Earlier messages will stay unchanged.', { name: item.name }))) {
      await act('remove-knowledge-document', id);
    }
  };

  function updateKnowledgeSelection(box, item, initial = false) {
    const enabled = item.enabled !== false;
    box.checked = enabled;
    if (!initial && box.hasAttribute('checked') === enabled) return;
    box.toggleAttribute('checked', enabled);
    const details = [t(item.memory ? 'Note' : 'File'), chars(item.chars)];
    if (!enabled) details.push(t('Excluded from search'));
    else if (item.memory) details.push(t('updated {date}', { date: shortDate(item.updatedAt) }));
    box.parentElement.querySelector('small').textContent = details.join(' · ');
  }

  function knowledgeRow(item, disabled) {
    const { id, name, memory } = item;
    const key = escape(id);
    const row = document.createElement('div');
    row.className = 'item';
    const box = materialCheckbox(item);
    box.toggleAttribute('disabled', disabled);
    box.title = t('Include “{name}” in knowledge base search', { name });
    box.setAttribute('aria-label', box.title);
    const remove = escape(t('Remove “{name}” from the knowledge base', { name }));
    row.innerHTML = `<span class="item-main"><strong>${memory ? '' : window.ArtemioFileIcon(name)}${escape(name)}</strong><small></small></span>
      ${memory ? `<button type="button" class="secondary" data-edit-note="${key}">${t('Edit')}</button>` : ''}
      <button type="button" class="secondary" data-remove-knowledge="${key}" aria-label="${remove}">${t('Remove')}</button>`;
    row.prepend(box);
    updateKnowledgeSelection(box, item, true);
    return row;
  }

  function renderKnowledge(s, profileId, documents) {
    if (editingNote && (editingNote.profileId !== profileId ||
      (editingNote.id && !documents.some(item => item.id === editingNote.id)))) closeNote();
    $('add-knowledge-files').disabled = $('add-knowledge-note').disabled = !!s.importingKnowledge;
    $('knowledge-import-status').hidden = !s.importingKnowledge;
    $('knowledge-agent').checked = !!s.preferences.knowledgeAgent;
    const status = {
      idle: 'Local search downloads 135 MB when you add materials and another 119 MB on the first semantic document search.',
      downloading: 'Downloading the local semantic model (135 MB). Keyword search is available.',
      indexing: 'Indexing documents for semantic search. Keyword search is available.',
      ready: 'Local search is ready. The first semantic document search downloads a 119 MB model in the background to check matches.',
      unavailable: 'Semantic search is unavailable. Keyword search is still available.',
    }[s.knowledgeIndexStatus || 'idle'];
    const indexStatus = $('knowledge-index-status');
    if (indexStatus.textContent !== t(status)) indexStatus.textContent = t(status);
    $('retry-knowledge-index').hidden = s.knowledgeIndexStatus !== 'unavailable';
    const notes = documents.filter(doc => doc.memory).sort((a, b) => b.updatedAt - a.updatedAt);
    const files = documents.filter(doc => !doc.memory);
    renderMaterialList(knowledgeList, [...notes, ...files], !!s.importingKnowledge, knowledgeRow,
      `<p class="empty">${t('No files or notes in the knowledge base yet.')}</p>`, updateKnowledgeSelection);
  }

  function selectMaterialProfileForEditing(id) {
    editingMaterialProfileId = id;
    $('material-profile-editor').hidden = true;
    closeNote();
    closeTextEditor();
  }
  function openProfileNameEditor(profile) {
    editingProfileNameId = profile?.id ?? null;
    $('material-profile-name').value = profile?.name ?? '';
    $('material-profile-editor').hidden = false;
    $('material-profile-name').focus();
  }
  async function changeMaterialProfile(name, payload, onSuccess) {
    if (materialProfileActionPending) return;
    materialProfileActionPending = true;
    $('save-material-profile').disabled = true;
    $('delete-material-profile').disabled = true;
    try {
      const result = await act(name, payload);
      if (result.ok && result.value) {
        onSuccess(result.value);
        onChange(result.value);
      }
    } finally {
      materialProfileActionPending = false;
      $('save-material-profile').disabled = false;
      $('delete-material-profile').disabled = false;
    }
  }
  $('materials-select').onchange = () => {
    if (!canReplace(editingText, editingNote)) {
      $('materials-select').value = editedMaterialProfile().id;
      return;
    }
    selectMaterialProfileForEditing($('materials-select').value);
    render(getState());
  };
  $('new-material-profile').onclick = () => openProfileNameEditor();
  $('rename-material-profile').onclick = () => openProfileNameEditor(editedMaterialProfile());
  $('delete-material-profile').onclick = () => {
    const profile = editedMaterialProfile();
    if (profile.builtIn) return;
    return changeMaterialProfile('delete-material-profile', profile.id, next => {
      if (!editingMaterialProfileId || editingMaterialProfileId === profile.id) {
        selectMaterialProfileForEditing(next.materialProfiles[0].id);
        if (isVisible()) $('materials-select').focus();
      }
    });
  };
  $('cancel-material-profile').onclick = () => {
    $('material-profile-editor').hidden = true;
    $(editingProfileNameId ? 'rename-material-profile' : 'new-material-profile').focus();
  };
  $('material-profile-editor').onsubmit = event => {
    event.preventDefault();
    const id = editingProfileNameId;
    if (!id && !canReplace(editingText, editingNote)) return;
    return changeMaterialProfile('save-material-profile', { id, name: $('material-profile-name').value },
      next => {
        if (id) $('material-profile-editor').hidden = true;
        else selectMaterialProfileForEditing(next.createdMaterialProfileId);
      });
  };
  // Match pastedText in the main process. Do not silently truncate pasted text.
  const textLimit = 100_000;
  function updateTextCount() {
    const length = textBody.value.trim().length;
    const invalid = length > textLimit;
    $('text-count').textContent = length.toLocaleString(getLocale()) + ' / ' + textLimit.toLocaleString(getLocale());
    textBody.setAttribute('aria-invalid', String(invalid));
    $('text-limit').hidden = !invalid;
    $('text-save').disabled = !length || invalid || textBody.readOnly;
  }
  textBody.oninput = updateTextCount;
  function openTextEditor(item, content = '') {
    if (resumeDraft(editingText, item, textBody)) return;
    editingText = startDraft(item, textName, textBody, content);
    textEditor.hidden = false;
    updateTextCount();
    (item ? textName : textBody).focus({ preventScroll: true });
    textEditor.scrollIntoView?.({ block: 'nearest' });
  }
  function closeTextEditor() {
    editingText = undefined;
    textEditor.hidden = true;
    textBody.value = textName.value = '';
  }

  async function saveText() {
    const target = editingText;
    if (!target || textBody.readOnly) return;
    const { id, profileId } = target;
    const name = textName.value, text = textBody.value;
    textName.readOnly = textBody.readOnly = $('text-save').disabled = true;
    try {
      const result = id
        ? await act('update-context', { id, name, text })
        : await act('add-context-text', { profileId, name, text });
      if (result.ok && editingText === target) {
        closeTextEditor();
        if (isVisible()) $('add-text').focus({ preventScroll: true });
      }
    } finally {
      textName.readOnly = textBody.readOnly = false;
      updateTextCount();
    }
  }

  $('add-files').onclick = () => act('add-context-files', editedMaterialProfile().id);
  $('add-text').onclick = () => openTextEditor();
  $('text-cancel').onclick = () => {
    const edit = [...$('context-list').querySelectorAll('[data-edit]')].find(button => button.dataset.edit === editingText?.id);
    closeTextEditor();
    (edit || $('add-text')).focus();
  };
  $('text-save').onclick = saveText;

  async function editItem(item) {
    const response = await act('context-text', item.id);
    if (!response.ok) return;
    // The user can switch profiles while the main process reads the text.
    const state = getState();
    const profileId = item.profileId ?? state.materialProfiles[0].id;
    if (profileId === editedMaterialProfile(state).id) {
      openTextEditor(item, response.value);
    }
  }

  $('context-list').onclick = async ({ target }) => {
    const edit = target.closest('[data-edit]');
    const remove = target.closest('[data-remove]');
    if (!edit && !remove) return;
    const id = edit ? edit.dataset.edit : remove.dataset.remove;
    const item = getState().contextItems.find(entry => entry.id === id);
    if (!item) return;
    if (edit) return editItem(item);
    const question = item.kind === 'file' ? 'Unlink “{name}” from your context?' : 'Remove “{name}” from your context?';
    if (window.confirm(t(question, { name: item.name }))) await act('remove-context', id);
  };

  // Knowledge base
  $('add-knowledge-files').onclick = () => act('add-knowledge-files', editedMaterialProfile().id);
  $('retry-knowledge-index').onclick = () => act('retry-knowledge-index');
  $('knowledge-agent').onchange = () => act('widget-preferences', {knowledgeAgent:$('knowledge-agent').checked});
  document.querySelector('[data-untick-all="profile"]').onclick = () => act('untick-all-context', editedMaterialProfile().id);

  return {
    render,
    followChatProfile() {
      if ($('material-profile-editor').hidden && $('text-editor').hidden && editor.hidden) editingMaterialProfileId = null;
    },
    resetEditor() {
      if (!editingNote?.changed() && !editingText?.changed()) selectMaterialProfileForEditing(null);
    },
    renderStart,
  };
};
