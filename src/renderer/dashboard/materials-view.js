window.createArtemioMaterialsView = function createMaterialsView({ $, act, autosave, setOptions, escape, chars, t, getState, getLocale, isVisible, onChange }) {
  let editingMaterialProfileId = null;
  let materialProfileActionPending = false;
  let quickLook = false;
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
  const dictionaryKey = id => 'vocabulary:' + id;
  function renderVocabulary(profile, s) {
    for (const id of drafts.keys()) if (!s.materialProfiles.some(p => p.id === id)) {
      drafts.delete(id);
      autosave.cancel(dictionaryKey(id));
    }
    const saved = savedText(profile, s);
    const draft = drafts.get(profile.id);
    const source = draft?.source ?? saved;
    if (dictionary.dataset.profile !== profile.id) {
      sample.value = '';
      resetSample();
    }
    dictionary.dataset.profile = profile.id;
    // Saving trims the source. Keep a trailing newline while typing the next rule.
    if (dictionary.value !== source && (draft || document.activeElement !== dictionary || dictionary.value.trim() !== saved)) {
      dictionary.value = source;
    }
    $('vocabulary-status').textContent = draft?.error || '';
    $('vocabulary-reset').hidden = !draft?.error;
  }
  dictionary.oninput = () => {
    resetSample();
    const profileId = dictionary.dataset.profile;
    const draft = { source: dictionary.value };
    drafts.set(profileId, draft);
    renderVocabulary(editedMaterialProfile(), getState());
    autosave.schedule(dictionaryKey(profileId), async () => {
      const result = await act('save-vocabulary', { profileId, source: draft.source });
      if (drafts.get(profileId) === draft) {
        if (result.ok) drafts.delete(profileId);
        else draft.error = result.error || t('Could not save the dictionary.');
      }
      if (result.ok && result.value) onChange(result.value);
      else renderVocabulary(editedMaterialProfile(), getState());
      return result.ok;
    });
  };
  $('vocabulary-save').onclick = () => autosave.flush(dictionaryKey(dictionary.dataset.profile));
  $('vocabulary-reset').onclick = () => {
    resetSample();
    autosave.cancel(dictionaryKey(dictionary.dataset.profile));
    drafts.delete(dictionary.dataset.profile);
    renderVocabulary(editedMaterialProfile(), getState());
  };
  function render(s) {
    const active = document.activeElement;
    quickLook = !s.windows && !s.linux && !s.preferences.contentProtection;
    const profile = editedMaterialProfile(s);
    renderVocabulary(profile, s);
    profileEditor.checkItems(s.materialProfiles);
    setOptions($('materials-select'), s.materialProfiles.map(item => [item.id, item.name]), profile.id);
    $('rename-material-profile').hidden = !!profile.builtIn;
    $('delete-material-profile').hidden = !!profile.builtIn;
    $('delete-material-profile').disabled = materialProfileActionPending;
    const items = materialsForProfile(s.contextItems, profile.id, s);
    textEditor.checkItems(items);
    renderContext(items);
    const documents = materialsForProfile(s.knowledgeDocuments, profile.id, s);
    automaticMemory.checked = profile.automaticMemory === true;
    const memories = documents.filter(doc => doc.memory).sort((a, b) => b.updatedAt - a.updatedAt);
    renderMemories(profile.id, memories);
    renderKnowledge(s, profile.id, [...memories, ...documents.filter(doc => !doc.memory)]);
    if (active && !active.isConnected && isVisible()) restoreRowFocus(active);
  }

  // A refresh may reorder memory entries or replace an entire knowledge tree.
  // Find the same entry by ID. After removal, land on a safe add action.
  function restoreRowFocus(active) {
    const row = active.closest('.item, .knowledge-branch');
    if (!row) return;
    const memory = row.dataset.memoryId;
    const knowledge = row.classList.contains('knowledge-branch') || row.querySelector('[data-remove-knowledge]');
    const list = memory ? $('profile-memory-list') : knowledge ? $('knowledge-list') : $('context-list');
    const key = item => {
      const { toggle, toggleFolder } = item.querySelector('input').dataset;
      return item.dataset.memoryId || toggle || toggleFolder;
    };
    const id = key(row);
    const match = [...list.querySelectorAll('.item, .knowledge-branch')].find(item => key(item) === id);
    const fallback = memory ? 'add-memory' : knowledge ? 'add-knowledge-files' : 'add-text';
    const control = ['summary', '.preview-file', '[data-edit]', '[data-memory-edit]', '[data-edit-note]', '[data-link-file]'].find(selector => active.matches(selector));
    (match?.querySelector(control || 'input') || $(fallback)).focus();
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
  const contextLists = new WeakMap();
  function renderContextList(list, items, disabled, createRow, empty) {
    const key = JSON.stringify([getLocale(), quickLook, disabled, items.map(({ enabled: _enabled, ...item }) => item)]);
    if (contextLists.get(list) !== key) {
      contextLists.set(list, key);
      if (items.length) list.replaceChildren(...items.map(item => createRow(item, disabled)));
      else list.innerHTML = empty;
      return;
    }
    list.querySelectorAll('[data-toggle]').forEach((box, index) => {
      box.checked = Boolean(items[index].enabled);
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
    renderContextList(list, items, plain, startItem,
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

  function previewButton(kind, item, disabled = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'preview-file';
    button.disabled = disabled;
    const name = item.folderPath ? item.folderPath + '/' + item.name : item.name;
    button.title = t('Preview the original file “{name}” in Quick Look', { name });
    button.setAttribute('aria-label', button.title);
    button.onclick = () => act('preview-material', { kind, id: item.id, profileId: editedMaterialProfile().id });
    return button;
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
    if (quickLook && item.kind === 'file' && item.path && !item.missing) row.append(previewButton('context', item));
    if (item.kind === 'text') button('edit', t('Edit'));
    button('remove', t('Remove'));
    return row;
  }

  function renderContext(items) {
    const list = $('context-list');
    renderContextList(list, items, false, contextRow, `<p class="empty">${t('No context yet.')}</p>`);
    const selected = items.filter(item => item.enabled);
    document.querySelector('[data-untick-all="profile"]').hidden = !selected.length;
    const total = selected.reduce((sum, item) => sum + item.chars, 0);
    $('context-total').textContent = items.length ? t('Checked in this profile: {characters}.', {characters:chars(total)}) : '';
  }
  // Use the ID assigned by the first write for every subsequent edit,
  // including keystrokes queued while the first IPC request is in flight.
  function createEditor(key, createdId, write, restoreFocus) {
    const form = $(key + '-editor'), title = $(key + '-name'), body = $(key + '-body');
    const discard = $(key + '-discard'), required = body || title;
    const memory = key === 'profile-memory';
    const pending = () => autosave.pending(key);
    const notice = $(key + '-error');
    let target, originalId, loading, writing;
    function updateCount() {
      if (key === 'text') {
        const length = body.value.trim().length;
        const limit = 100_000;
        $('text-count').textContent = length.toLocaleString(getLocale()) + ' / ' + limit.toLocaleString(getLocale());
        body.setAttribute('aria-invalid', String(length > limit));
        $('text-limit').hidden = length <= limit;
        $('text-save').disabled = !length || length > limit;
      }
      if (memory) $('profile-memory-count').textContent = body.value.length + ' / 1200';
    }
    function open(item, text = '') {
      loading = null;
      editingMaterialProfileId = editedMaterialProfile().id;
      // An autosave can assign a new ID while the editor is open.
      originalId = item?.id;
      target = { profileId: editingMaterialProfileId, id: originalId };
      title.value = item?.name || '';
      if (memory && title.value === text.split('\n', 1)[0].slice(0, 80)) title.value = '';
      if (body) body.value = text;
      updateCount();
      discard.hidden = true;
      notice.textContent = '';
      required.setCustomValidity?.('');
      form.hidden = false;
      (memory ? body : title).focus();
      form.scrollIntoView?.({ block: 'nearest' });
    }
    function close(restore = false) {
      loading = target = null;
      form.hidden = true;
      title.value = '';
      if (body) body.value = '';
      if (restore && isVisible()) restoreFocus(originalId).focus();
    }
    function validationError() {
      if (!body) return title.value.trim() ? '' : 'Enter a profile name.';
      const length = body.value.trim().length;
      if (memory) return length && length <= 1200 ? '' : 'Enter a memory of up to 1,200 characters.';
      if (!length) return target.id ? 'The text cannot be empty. Remove the item if you no longer need it.' : 'Paste some text first.';
      return length > 100000 ? 'Use a shorter excerpt of up to 100,000 characters.' : '';
    }
    function change() {
      if (!target) return;
      loading = null;
      updateCount();
      const current = target;
      const name = title.value, text = body?.value;
      const error = validationError();
      required.setCustomValidity?.(error ? t(error) : '');
      discard.hidden = false;
      notice.textContent = '';
      if (!current.id && !writing && !name.trim() && !text?.trim()) {
        discard.hidden = true;
        autosave.cancel(key);
        return;
      }
      autosave.schedule(key, async () => {
        if (error) {
          discard.hidden = false;
          notice.textContent = t(error);
          return false;
        }
        let result;
        discard.hidden = true;
        writing = true;
        try { result = await write(current, name, text); }
        finally { writing = false; }
        if (result.ok) {
          current.id ??= result.value?.[createdId];
          if (!body && current === target) editingMaterialProfileId = current.id;
          if (result.value) onChange(result.value);
        }
        if (current === target && title.value === name && body?.value === text) {
          discard.hidden = result.ok;
          notice.textContent = result.ok ? '' : result.error || t('Changes not saved');
        }
        return result.ok;
      });
    }
    async function flush() {
      const ok = await autosave.flush(key);
      if (!ok) required.reportValidity?.();
      return ok;
    }
    async function edit(item, read) {
      if (target && (target.id === item?.id || originalId === item?.id)) {
        required.focus();
        return;
      }
      if (pending() && !await flush()) return;
      if (!item) return open();
      const request = loading = {};
      const result = await act(read, item.id);
      const profileId = item.profileId ?? getState().materialProfiles[0].id;
      if (result.ok && request === loading && editedMaterialProfile().id === profileId) open(item, result.value);
    }
    title.oninput = change;
    if (body) body.oninput = change;
    form.onsubmit = async event => {
      event.preventDefault();
      const current = target;
      if (pending() && !await flush()) return;
      if (current === target) close(form.contains(document.activeElement) || document.activeElement === document.body);
    };
    discard.onclick = () => {
      autosave.cancel(key);
      close(true);
    };
    function checkItems(items) {
      if (target?.id && !pending() && !items.some(item => item.id === target.id)) close();
    }
    return { open, edit, close, pending, flush, checkItems, editing: id => !!target && target.id === id };
  }
  const automaticMemory = $('automatic-memory');
  automaticMemory.onchange = async () => {
    const enabled = automaticMemory.checked;
    automaticMemory.disabled = true;
    try {
      if (profileEditor.pending() && !await profileEditor.flush()) {
        automaticMemory.checked = editedMaterialProfile().automaticMemory === true;
        return;
      }
      const profileId = editedMaterialProfile().id;
      const result = await act('automatic-memory', { profileId, enabled });
      if (result.ok && result.value) onChange(result.value);
      if (!result.ok && editedMaterialProfile().id === profileId) automaticMemory.checked = !enabled;
    } finally {
      automaticMemory.disabled = false;
    }
  };
  const memoryList = $('profile-memory-list');
  const memoryEditor = createEditor('profile-memory', 'createdMemoryId', (target, name, text) =>
    act('save-memory', { ...target, name, text }), id => {
    const row = [...memoryList.children].find(item => item.dataset.memoryId === id);
    return row?.querySelector('[data-memory-edit]') || $('add-memory');
  });
  function renderMemories(profileId, memories) {
    memoryEditor.checkItems(memories);
    const signature = JSON.stringify([getLocale(), profileId, memories]);
    if (memoryList.dataset.signature === signature) return;
    memoryList.dataset.signature = signature;
    memoryList.innerHTML = memories.map(item => {
      const { id, name, chars: length, updatedAt, enabled } = item;
      const label = escape(t('Use memory “{name}”', { name }));
      return `<div class="item" data-memory-id="${escape(id)}">
        <input type="checkbox" aria-label="${label}" ${enabled ? 'checked' : ''}>
        <span class="item-main"><strong>${escape(name)}</strong><small>${item.automatic ? t('Saved automatically') + ' · ' : ''}${chars(length)} · ${t('updated {date}', {date: shortDate(updatedAt)})}</small></span>
        <button type="button" class="secondary" data-memory-edit>${t('Edit')}</button>
        <button type="button" class="secondary" data-memory-remove>${t('Remove')}</button>
      </div>`;
    }).join('');
  }
  $('add-memory').onclick = async () => {
    if (profileEditor.pending() && !await profileEditor.flush()) return;
    return memoryEditor.edit();
  };
  memoryList.onchange = async ({ target }) => {
    const id = target.closest('[data-memory-id]')?.dataset.memoryId;
    if (!id) return;
    const enabled = target.checked, profileId = editedMaterialProfile().id;
    if (memoryEditor.pending() && !await memoryEditor.flush()) {
      target.checked = !enabled;
      return;
    }
    const result = await act('save-memory', { id, enabled, profileId });
    if (!result.ok) target.checked = !enabled;
  };
  memoryList.onclick = async ({ target }) => {
    const id = target.closest('[data-memory-id]')?.dataset.memoryId;
    const item = getState().knowledgeDocuments.find(doc => doc.memory && doc.id === id);
    if (!item) return;
    if (!target.closest('[data-memory-edit], [data-memory-remove]')) return;
    if (editingNote?.id === id) {
      if (!canReplace(editingNote)) return;
      closeNote();
    }
    if (target.closest('[data-memory-edit]')) {
      return memoryEditor.edit(item, 'memory-text');
    } else if (target.closest('[data-memory-remove]') && window.confirm(t('Forget “{name}” in this profile?', {name:item.name}))) {
      if (memoryEditor.pending() && !await memoryEditor.flush()) return;
      await act('remove-knowledge-document', id);
    }
  };
  const knowledgeList = $('knowledge-list');
  const editor = $('knowledge-note-editor');
  const noteName = $('knowledge-note-name');
  const noteBody = $('knowledge-note-body');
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
  $('add-knowledge-note').onclick = async () => {
    if (profileEditor.pending() && !await profileEditor.flush()) return;
    openNote(null, '');
  };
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

  function updateKnowledgeSelection(box, item) {
    const enabled = item.enabled !== false;
    box.checked = enabled;
    box.toggleAttribute('checked', enabled);
    const details = [t(item.memory || item.obsidian ? 'Note' : 'File'), chars(item.chars)];
    if (!enabled) details.push(t('Excluded from search'));
    else if (item.memory) details.push(t('updated {date}', { date: shortDate(item.updatedAt) }));
    box.parentElement.querySelector('small').textContent = details.join(' · ');
  }

  function knowledgeRow(item, disabled) {
    const row = document.createElement('div');
    row.className = 'item';
    const name = item.folderPath ? item.folderPath + '/' + item.name : item.name;
    const remove = t('Remove knowledge base document “{name}”', { name });
    const box = materialCheckbox(item);
    box.disabled = disabled;
    box.setAttribute('aria-label', t('Include “{name}” in knowledge base search', { name }));
    box.title = box.getAttribute('aria-label');
    row.innerHTML = `${item.memory ? '' : window.ArtemioFileIcon(item.name)}
      <span class="item-main"><strong>${escape(item.name)}</strong><small></small></span>
      ${item.memory ? `<button type="button" class="secondary" data-edit-note="${escape(item.id)}">${t('Edit')}</button>` : ''}
      <button type="button" class="secondary" data-remove-knowledge="${escape(item.id)}" aria-label="${escape(remove)}">${t('Remove')}</button>`;
    row.prepend(box);
    updateKnowledgeSelection(box, item);
    for (const button of row.querySelectorAll('button')) button.disabled = disabled;
    if (quickLook && item.linked && !item.unavailable) {
      row.querySelector('[data-remove-knowledge]').before(previewButton('knowledge', item, disabled));
    }
    return row;
  }

  let treeSignature, importingProfile, treeSelection;
  function updateFolderSelection(list) {
    for (const box of list.querySelectorAll('[data-toggle-folder]')) {
      const files = box.parentElement.querySelectorAll('[data-toggle]');
      const active = [...files].filter(file => file.checked).length;
      box.checked = files.length > 0 && active === files.length;
      box.indeterminate = active > 0 && active < files.length;
    }
  }

  async function toggleFolder(box) {
    const change = { profileId: editedMaterialProfile().id, folderPath: box.dataset.toggleFolder, enabled: box.checked };
    const result = await act('set-knowledge-folder-enabled', change);
    if (!result.ok) updateFolderSelection($('knowledge-list'));
  }

  function renderKnowledgeTree(list, files, disabled, empty) {
    const { id:profile, obsidianVaults = [] } = editedMaterialProfile();
    // Progress updates can arrive many times a second for large imports.
    // Keep the previous tree in place until the batch finishes.
    const importing = disabled ? JSON.stringify([profile, getLocale(), quickLook]) : null;
    if (importing && importingProfile === importing) return;
    importingProfile = importing;
    const signature = JSON.stringify([getLocale(), profile, obsidianVaults, quickLook, disabled, files.map(({enabled: _enabled, ...file}) => file)]);
    const selection = files.map(file => file.enabled === false ? '0' : '1').join('');
    if (signature === treeSignature) {
      if (selection === treeSelection) return;
      const byId = new Map(files.map(file => [file.id, file]));
      for (const box of list.querySelectorAll('[data-toggle]')) {
        const file = byId.get(box.dataset.toggle);
        if (box.checked !== (file.enabled !== false) || box.hasAttribute('checked') !== (file.enabled !== false)) {
          updateKnowledgeSelection(box, file);
        }
      }
      updateFolderSelection(list);
      treeSelection = selection;
      return;
    }
    treeSignature = signature;
    treeSelection = selection;
    const sync = $('knowledge-sync-status');
    const messages = [];
    if (files.some(file => file.linked)) messages.push(t('Artёmio updates linked files automatically and adds new files from all subfolders.'));
    if (files.some(file => file.folderPath && !file.linked && !file.obsidian)) {
      messages.push(t('To enable updates for previously imported folders, use “Add folder…” to select each original folder once.'));
    }
    if (files.some(file => file.obsidian && !file.linked)) {
      messages.push(t('To resume updates, use “Connect Obsidian…” and select the same folder.'));
    }
    sync.hidden = !messages.length;
    sync.textContent = messages.join(' ');
    if (!files.length && !obsidianVaults.length) {
      list.innerHTML = `<p class="empty">${empty}</p>`;
      return;
    }
    const open = new Set([...list.querySelectorAll('details[open]')].map(element => element.dataset.folder));
    const branch = () => ({ folders: new Map(), files: [], count: 0 });
    const root = branch();
    for (const vault of obsidianVaults) root.folders.set(vault.name, { ...branch(), obsidian:true });
    for (const file of files) {
      let node = root;
      for (const name of file.folderPath?.split('/') || []) {
        if (!node.folders.has(name)) node.folders.set(name, branch());
        if (node === root && file.obsidian) node.folders.get(name).obsidian = true;
        node = node.folders.get(name);
        node.count++;
      }
      node.files.push(file);
    }
    const sort = new Intl.Collator(getLocale(), { numeric: true });
    function populate(parent, node, prefix) {
      for (const [name, child] of [...node.folders].sort(([a], [b]) => sort.compare(a, b))) {
        const path = prefix + name;
        const group = document.createElement('div');
        group.className = 'knowledge-branch';
        const details = document.createElement('details');
        details.dataset.folder = path;
        details.toggleAttribute('open', open.has(path));
        const summary = document.createElement('summary');
        summary.innerHTML = `<strong>${escape(name)}</strong><span>${ArtemioI18n.count(getLocale(), child.count, 'files')}</span>`;
        if (child.obsidian) {
          summary.className = 'obsidian-vault';
          summary.querySelector('span').prepend('Obsidian · ');
        }
        details.append(summary);
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.disabled = disabled || !child.count;
        box.dataset.toggleFolder = path;
        box.title = t('Include the folder “{name}” in knowledge base search', { name: path });
        box.setAttribute('aria-label', box.title);
        box.onchange = () => toggleFolder(box);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'secondary';
        remove.dataset.removeFolder = path;
        remove.disabled = disabled;
        remove.textContent = t('Remove');
        remove.setAttribute('aria-label', t('Remove folder “{name}” from the knowledge base', { name: path }));
        group.append(box, details, remove);
        parent.append(group);
        populate(details, child, path + '/');
      }
      for (const file of node.files) {
        const row = knowledgeRow(file, disabled);
        if (file.unavailable) {
          const message = document.createElement('small');
          message.textContent = t(file.obsidian ? 'Note unavailable. Excluded from search.' : 'Original unavailable. Using the last saved copy.');
          row.querySelector('.item-main').append(message);
        }
        if (!file.folderPath && !file.memory && (!file.linked || file.unavailable)) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'secondary';
          button.disabled = disabled;
          button.dataset.linkFile = file.id;
          button.textContent = t('Link original…');
          button.setAttribute('aria-label', t('Link “{name}” to the original file for automatic updates', { name: file.name }));
          button.onclick = () => act('link-knowledge-file', { profileId: profile, id: file.id });
          row.querySelector('[data-remove-knowledge]').before(button);
        }
        parent.append(row);
      }
    }
    list.replaceChildren();
    populate(list, root, '');
    updateFolderSelection(list);
    for (const button of list.querySelectorAll('.knowledge-branch button[aria-label]')) {
      button.title = button.getAttribute('aria-label');
    }
  }

  const importActions = ['add-knowledge-files', 'add-knowledge-folder', 'connect-obsidian'];
  const meetingVault = $('obsidian-meeting-vault');
  const taskNotes = $('obsidian-task-notes');
  const generateNotes = $('obsidian-auto-notes');
  for (const kind of ['notes', 'tasks']) {
    const changeFolder = reset => act('obsidian-meeting-folder', {
      profileId: editedMaterialProfile().id, vaultId: meetingVault.value, kind, reset,
    });
    $('choose-obsidian-' + kind).onclick = () => changeFolder(false);
    $('reset-obsidian-' + kind).onclick = () => changeFolder(true);
  }
  function renderMeetingVault(s) {
    const vaults = (editedMaterialProfile(s).obsidianVaults || []).filter(vault => !vault.paused);
    $('obsidian-saving').hidden = !vaults.length;
    const selected = vaults.find(vault => vault.saveMeetings);
    setOptions(meetingVault, [['', t('Disabled')], ...vaults.map(vault => [vault.id, vault.name])], selected?.id || '');
    meetingVault.disabled = !!s.importingKnowledge;
    $('obsidian-generation').hidden = !selected;
    taskNotes.checked = !!selected?.individualTasks;
    taskNotes.disabled = !selected || meetingVault.disabled;
    const sameFolder = taskNotes.checked ? t('Same folder as meeting notes') : t('With meeting notes');
    const folderName = relative => relative === '' ? t('Vault root') : relative;
    $('obsidian-notes-folder').textContent = folderName(selected?.notesFolder) ?? '';
    $('obsidian-tasks-folder').textContent = folderName(selected?.tasksFolder) ?? sameFolder;
    $('reset-obsidian-tasks').textContent = sameFolder;
    $('reset-obsidian-notes').hidden = !selected?.customNotesFolder;
    $('reset-obsidian-tasks').hidden = selected?.tasksFolder === undefined;
    for (const button of $('obsidian-generation').querySelectorAll('button')) button.disabled = meetingVault.disabled;
    generateNotes.checked = !!s.preferences.autoNotes;
  }
  meetingVault.onchange = async () => {
    const result = await act('obsidian-meeting-vault', { profileId: editedMaterialProfile().id, vaultId: meetingVault.value });
    if (!result.ok) renderMeetingVault(getState());
  };
  taskNotes.onchange = async () => {
    const result = await act('obsidian-task-notes', {
      profileId: editedMaterialProfile().id, vaultId: meetingVault.value, enabled: taskNotes.checked,
    });
    if (!result.ok) renderMeetingVault(getState());
  };
  generateNotes.onchange = async () => {
    const result = await act('preferences', { autoNotes:generateNotes.checked });
    if (!result.ok) renderMeetingVault(getState());
  };

  function renderKnowledgeImport(s) {
    for (const id of importActions) $(id).disabled = !!s.importingKnowledge;
    const progress = s.knowledgeImport;
    const stop = $('stop-knowledge-import');
    stop.hidden = !progress;
    stop.disabled = !!progress?.stopping;
    const status = $('knowledge-import-status');
    status.hidden = !progress;
    if (!progress) return;
    const label = progress.stopping ? t('Stopping import…') : progress.total === null ? t('Scanning folder…')
      : t('Files processed: {done} of {total}', { done: progress.processed, total: progress.total });
    if (status.textContent !== label) status.textContent = label;
  }

  function renderKnowledge(s, profileId, documents) {
    if (editingNote && (editingNote.profileId !== profileId ||
      (editingNote.id && !documents.some(item => item.id === editingNote.id)))) closeNote();
    $('add-knowledge-note').disabled = !!s.importingKnowledge;
    renderKnowledgeImport(s);
    renderMeetingVault(s);
    $('knowledge-agent').checked = !!s.preferences.knowledgeAgent;
    const verification = {
      downloading: 'Downloading the model to check matches (119 MB). Semantic search is available.',
      ready: 'Semantic search and match verification are ready.',
      unavailable: 'Semantic search is working. Match verification is unavailable and will retry automatically.',
    }[s.knowledgeRerankerStatus];
    const status = {
      idle: 'Local search downloads 135 MB when you add materials and another 119 MB on the first semantic document search.',
      downloading: 'Downloading the local semantic model (135 MB). Keyword search is available.',
      indexing: 'Indexing documents for semantic search. Keyword search is available.',
      ready: verification || 'Local search is ready. The first semantic document search downloads a 119 MB model in the background to check matches.',
      partial: 'Some documents could not be indexed or saved. You can still search available documents.',
      unavailable: 'Semantic search is unavailable. Keyword search is still available.',
    }[s.knowledgeIndexStatus || 'idle'];
    const indexStatus = $('knowledge-index-status');
    if (indexStatus.textContent !== t(status)) indexStatus.textContent = t(status);
    $('retry-knowledge-index').hidden = !['partial', 'unavailable'].includes(s.knowledgeIndexStatus);
    renderKnowledgeTree($('knowledge-list'), documents, !!s.importingKnowledge, t('No files or notes in the knowledge base yet.'));
  }

  const profileEditor = createEditor('material-profile', 'createdMaterialProfileId', ({ id }, name) =>
    act('save-material-profile', { id, name }), id => $(id ? 'rename-material-profile' : 'new-material-profile'));
  const textEditor = createEditor('text', 'createdContextId', ({ id, profileId }, name, text) =>
    id ? act('update-context', { id, name: name.trim() || t('Untitled text'), text })
      : act('add-context-text', { profileId, name, text }),
    id => [...$('context-list').querySelectorAll('[data-edit]')].find(item => item.dataset.edit === id) || $('add-text'));
  const editors = [profileEditor, textEditor, memoryEditor];

  // Finish writes for the old profile before replacing its editors. A failed
  // write leaves the form open so it can be corrected or discarded.
  async function leaveProfile() {
    for (const editor of editors) {
      if (editor.pending() && !await editor.flush()) return false;
    }
    return true;
  }
  async function selectMaterialProfileForEditing(id) {
    if (!canReplace(editingNote) || (editors.some(editor => editor.pending()) && !await leaveProfile())) {
      render(getState());
      return;
    }
    const previous = editedMaterialProfile().id;
    if (autosave.pending(dictionaryKey(previous))) void autosave.flush(dictionaryKey(previous));
    for (const editor of editors) editor.close();
    closeNote();
    editingMaterialProfileId = id;
    render(getState());
  }
  $('materials-select').onchange = () => selectMaterialProfileForEditing($('materials-select').value);
  $('new-material-profile').onclick = async () => {
    if (!canReplace(editingNote) || (editors.some(editor => editor.pending()) && !await leaveProfile())) return;
    textEditor.close();
    memoryEditor.close();
    closeNote();
    profileEditor.open();
  };
  $('rename-material-profile').onclick = async () => {
    if (profileEditor.pending() && !await profileEditor.flush()) return;
    profileEditor.open(editedMaterialProfile());
  };
  $('delete-material-profile').onclick = async () => {
    if (materialProfileActionPending) return;
    if (!canReplace(editingNote) || (editors.some(editor => editor.pending()) && !await leaveProfile())) return;
    const profile = editedMaterialProfile();
    if (profile.builtIn) return;
    materialProfileActionPending = true;
    $('delete-material-profile').disabled = true;
    try {
      const result = await act('delete-material-profile', profile.id);
      if (!result.ok || !result.value) return;
      if (!editingMaterialProfileId || editingMaterialProfileId === profile.id) {
        for (const editor of editors) editor.close();
        editingMaterialProfileId = result.value.materialProfiles[0].id;
        if (isVisible()) $('materials-select').focus();
      }
      onChange(result.value);
    } finally {
      materialProfileActionPending = false;
      $('delete-material-profile').disabled = false;
    }
  };

  $('add-files').onclick = async () => {
    if (profileEditor.pending() && !await profileEditor.flush()) return;
    return act('add-context-files', editedMaterialProfile().id);
  };
  $('add-text').onclick = async () => {
    if (profileEditor.pending() && !await profileEditor.flush()) return;
    return textEditor.edit();
  };

  $('context-list').onclick = async ({ target }) => {
    const edit = target.closest('[data-edit]');
    const remove = target.closest('[data-remove]');
    if (!edit && !remove) return;
    const id = edit ? edit.dataset.edit : remove.dataset.remove;
    const item = getState().contextItems.find(entry => entry.id === id);
    if (!item) return;
    if (edit) return textEditor.edit(item, 'context-text');
    const question = item.kind === 'file' ? 'Unlink “{name}” from your context?' : 'Remove “{name}” from your context?';
    if (window.confirm(t(question, { name: item.name }))) {
      if (textEditor.pending() && !await textEditor.flush()) return;
      await act('remove-context', id);
    }
  };

  // Knowledge base
  for (const id of importActions) {
    $(id).onclick = async () => {
      if (profileEditor.pending() && !await profileEditor.flush()) return;
      if (memoryEditor.pending() && !await memoryEditor.flush()) return;
      return act(id, editedMaterialProfile().id);
    };
  }
  $('stop-knowledge-import').onclick = () => act('stop-knowledge-import');
  $('retry-knowledge-index').onclick = () => act('retry-knowledge-index');
  $('knowledge-agent').onchange = () => act('widget-preferences', {knowledgeAgent:$('knowledge-agent').checked});
  $('knowledge-list').onchange = async ({ target }) => {
    const id = target.dataset.toggle;
    if (!id) return;
    const enabled = target.checked;
    const result = await act('set-knowledge-enabled', { id, enabled, profileId: editedMaterialProfile().id });
    if (!result.ok) target.checked = !enabled;
  };
  $('knowledge-list').onclick = async event => {
    const id = event.target.closest('[data-edit-note]')?.dataset.editNote;
    if (id) {
      const item = getState().knowledgeDocuments.find(doc => doc.id === id && doc.memory);
      if (!item) return;
      if (memoryEditor.editing(id)) {
        if (memoryEditor.pending() && !await memoryEditor.flush()) return;
        memoryEditor.close();
      }
      const result = await act('memory-text', id);
      if (result.ok && editedMaterialProfile().id === item.profileId) openNote(item, result.value);
      return;
    }
    const folderPath = event.target.closest('[data-remove-folder]')?.dataset.removeFolder;
    if (folderPath) {
      const question = 'Remove “{name}” and all its files from the knowledge base? The originals will stay on your device.';
      if (window.confirm(t(question, { name: folderPath }))) await act('remove-knowledge-folder', { folderPath, profileId: editedMaterialProfile().id });
      return;
    }
    const button = event.target.closest('[data-remove-knowledge]');
    const document = getState()?.knowledgeDocuments?.find(item => item.id === button?.dataset.removeKnowledge);
    if (!document) return;
    const name = document.folderPath ? document.folderPath + '/' + document.name : document.name;
    if (window.confirm(t('Remove “{name}” from the knowledge base?', { name }))) {
      if (editingNote?.id === document.id && !canReplace(editingNote)) return;
      if (document.memory && memoryEditor.pending() && !await memoryEditor.flush()) return;
      await act('remove-knowledge-document', document.id);
    }
  };
  document.querySelector('[data-untick-all="profile"]').onclick = () => act('untick-all-context', editedMaterialProfile().id);

  return {
    render,
    resetEditor: () => selectMaterialProfileForEditing(null),
    renderStart,
  };
};
