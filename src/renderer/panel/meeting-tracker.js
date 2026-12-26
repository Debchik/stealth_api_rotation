window.createArtemioMeetingTracker = function createMeetingTracker({ $, act, t, showEntry }) {
  const draft = $('tracker-plan');
  const stages = $('tracker-stages');
  const error = $('tracker-error');
  let sessionId, editing, state, signature;
  let lineIds = [], previousText = '';

  function edit(open, selected) {
    error.hidden = true;
    const lines = [];
    lineIds = [];
    let stage = '';
    for (const item of state.session?.agenda || []) {
      if (item.stage !== stage) {
        stage = item.stage;
        lines.push('# ' + stage);
        lineIds.push(null);
      }
      lines.push(item.text);
      lineIds.push(item.id);
    }
    previousText = draft.value = lines.join('\n');
    editing = open;
    render(state);
    if (open) {
      draft.focus();
      const line = selected && lineIds.indexOf(selected);
      if (line >= 0) {
        const start = lines.slice(0, line).reduce((offset, text) => offset + text.length + 1, 0);
        draft.setSelectionRange?.(start, start + lines[line].length);
      }
    }
    else $('tracker-edit').focus();
  }
  $('tracker-edit').onclick = () => edit(true);
  $('tracker-cancel').onclick = () => edit(false);
  function updateSave() {
    const save = $('tracker-save');
    const empty = !draft.value.trim();
    const clearing = empty && !!state.session?.agenda?.length;
    save.disabled = !sessionId || (empty && !clearing);
    save.classList.toggle('clearing', clearing);
    const label = t(clearing ? 'Clear plan' : 'Save plan');
    if (save.textContent !== label) save.textContent = label;
  }
  function syncLineIds() {
    if (draft.value === previousText) return;
    const before = previousText.split('\n'), after = draft.value.split('\n');
    // Keep an edited row's identity even when its entire title is erased
    // before typing the replacement. Inserted rows start without an ID.
    let start = 0, end = 0;
    while (start < before.length && before[start] === after[start]) start++;
    while (end < Math.min(before.length, after.length) - start && before.at(-1 - end) === after.at(-1 - end)) end++;
    const changed = after.length - start - end;
    const ids = lineIds.slice(start, start + Math.min(changed, before.length - start - end));
    while (ids.length < changed) ids.push(null);
    lineIds.splice(start, before.length - start - end, ...ids);
    previousText = draft.value;
  }
  draft.oninput = () => {
    syncLineIds();
    error.hidden = true;
    updateSave();
  };
  const picker = $('tracker-file');
  $('tracker-import').onclick = () => picker.click();
  picker.onchange = async () => {
    const file = picker.files?.[0];
    picker.value = '';
    if (!file) return;
    const id = sessionId, before = draft.value;
    error.hidden = true;
    try {
      if (file.size > 80000 || !/\.(txt|md|markdown)$/i.test(file.name)) throw new Error();
      const raw = await file.text();
      if (id !== sessionId || draft.value !== before || $('tracker-editor').hidden) return;
      const text = raw.replace(/^\uFEFF/, '').split(/\r\n?|\n/)
        .map(line => line.trim().replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, ''))
        .filter(Boolean).join('\n');
      if (!text || text.includes('\0') || text.length > 20000) throw new Error();
      previousText = draft.value = text;
      lineIds = [];
      updateSave();
      draft.focus();
    } catch {
      if (sessionId !== id) return;
      error.hidden = false;
      error.textContent = t('Choose a TXT or Markdown plan of up to 20,000 characters.');
    }
  };
  $('tracker-save').onclick = async () => {
    const id = sessionId;
    const text = draft.value;
    if (!text.trim() && state.session?.agenda?.length &&
        !window.confirm(t('Clear the meeting plan and all its checkmarks?'))) return;
    syncLineIds();
    const result = await act('tracker-plan', { sessionId, text, lineIds: lineIds.slice() });
    if (sessionId === id && result?.value && draft.value === text) {
      const restoreFocus = $('tracker-editor').contains(document.activeElement);
      editing = false;
      render(state);
      if (restoreFocus) ($('tracker-edit').hidden ? draft : $('tracker-edit')).focus();
    }
  };
  $('tracker-auto').onchange = event => act('tracker-auto', { sessionId, enabled: event.target.checked });
  $('tracker-check').onclick = () => act('tracker-check', sessionId);

  function selectSource(row, target, source) {
    // Materialize the transcript once, when an item is being linked.
    stages.querySelector('.tracker-source')?.remove();
    const select = document.createElement('select');
    select.className = 'tracker-source';
    select.setAttribute('aria-label', t('Link utterance'));
    const add = (value, label) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      option.selected = value === source;
      select.append(option);
    };
    add('', t('No source'));
    const entries = state.session.transcript;
    for (let i = entries.length - 1; i >= 0; i--) {
      const { id, at, source: speaker, text, duringVoicePlayback } = entries[i];
      if (!duringVoicePlayback) add(id || JSON.stringify([at, speaker, text]), (i + 1) + '. ' + speaker + ' — ' + text.slice(0, 150));
    }
    select.onchange = () => act('tracker-mark', { ...target, done: true, source: select.value || null });
    row.append(select);
    select.focus();
  }

  function renderItems(items) {
    const key = JSON.stringify([sessionId, items, !!state.session?.transcript?.length, t('Source utterance')]);
    if (key === signature) return;
    signature = key;
    const collapsed = new Set([...stages.querySelectorAll('details')].filter(el => !el.open).map(el => el.dataset.stage));
    const focused = document.activeElement?.dataset?.topicId;
    stages.replaceChildren();
    let group, stage, heading, done, count;
    items.forEach(({ id, stage: name, text, done: checked, source }, index) => {
      if (stage !== name || !group) {
        stage = name;
        group = stages;
        if (name) {
          group = document.createElement('details');
          group.dataset.stage = name;
          group.open = !collapsed.has(name);
          heading = document.createElement('summary');
          group.append(heading);
          stages.append(group);
          done = count = 0;
        }
      }
      if (name) {
        if (checked) done++;
        heading.textContent = name + ' · ' + done + '/' + (++count);
      }
      const row = document.createElement('div');
      row.className = 'tracker-item';
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = checked;
      box.dataset.topic = String(index);
      box.dataset.topicId = id || String(index);
      const target = id ? { sessionId, id } : { sessionId, index };
      box.onchange = () => act('tracker-mark', { ...target, done: box.checked });
      label.append(box, text);
      row.append(label);
      if (source) {
        const link = document.createElement('button');
        link.type = 'button';
        link.textContent = t('Source utterance');
        link.onclick = () => showEntry(source);
        row.append(link);
      }
      if (checked && state.session.transcript?.length) {
        const bind = document.createElement('button');
        bind.type = 'button';
        bind.textContent = t(source ? 'Change source' : 'Link utterance');
        bind.onclick = () => selectSource(row, target, source);
        row.append(bind);
      }
      const rename = document.createElement('button');
      rename.type = 'button';
      rename.textContent = t('Rename topic');
      rename.onclick = () => edit(true, id);
      row.append(rename);
      group.append(row);
      if (focused === box.dataset.topicId) box.focus({ preventScroll: true });
    });
  }

  function render(s) {
    state = s;
    if (sessionId !== s.session?.id) {
      sessionId = s.session?.id;
      previousText = draft.value = '';
      lineIds = [];
      error.hidden = true;
      editing = false;
      stages.replaceChildren();
      signature = undefined;
    }
    const items = s.session?.agenda || [];
    const done = items.filter(item => item.done).length;
    const showEditor = editing || !items.length;
    $('tracker-percent').textContent = items.length ? Math.round(done / items.length * 100) + '%' : '';
    $('tracker-count').textContent = items.length ? done + ' / ' + items.length : '';
    $('tracker-edit').hidden = $('tracker-progress').hidden = showEditor;
    $('tracker-editor').hidden = !showEditor;
    draft.placeholder = t('# Project launch\nAgree on a date\nAssign owners');
    updateSave();
    $('tracker-cancel').hidden = !items.length;
    if (showEditor) return;
    $('tracker-bar').max = items.length;
    $('tracker-bar').value = done;
    $('tracker-auto').checked = !!s.tracker?.automatic;
    $('tracker-auto').disabled = !!s.preferences.previewRequests || !s.connected || !!s.connecting;
    $('tracker-auto').title = s.preferences.previewRequests ? t('Automatic checks require request previews to be off.') : '';
    $('tracker-check').disabled = !!(s.tracker?.checking || s.busy || s.requesting || s.live ||
      !s.connected || !s.session.transcript?.length || !items.some(item => !item.done && !item.manual));
    $('tracker-check').textContent = t(s.tracker?.checking ? 'Checking…' : 'Check now');
    const status = $('tracker-status');
    const note = !s.connected || s.connecting ? t('Connect an answer provider to check the plan.')
      : s.preferences.previewRequests ? $('tracker-auto').title
      : !s.session.transcript?.length && done < items.length ? t('Checks will be available once there is a transcript.') : '';
    status.hidden = !note;
    if (status.textContent !== note) status.textContent = note;
    renderItems(items);
  }
  return { render };
};
