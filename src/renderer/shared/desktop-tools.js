window.createArtemioDesktopTools = ({ act, t, getState, saveWorkspace, menu }) => {
  const dialog = document.createElement('dialog');
  dialog.id = 'desktop-tools';
  dialog.setAttribute('aria-labelledby', 'desktop-title');
  dialog.innerHTML = `
    <div class="tools-row"><h2 id="desktop-title"></h2><button type="button" class="dismiss">×</button></div>
    <p class="hint"></p>
    <form>
      <input type="text" maxlength="64" autocomplete="off">
      <textarea maxlength="16000" rows="3"></textarea>
      <section class="task-access" hidden>
        <div class="tools-row"><button type="button" class="attach"></button><input type="file" multiple hidden>
          <button type="button" class="clear-files" hidden></button></div>
        <p class="filenames"></p>
        <label><input type="checkbox" class="saved"> <span></span></label>
        <label><input type="checkbox" class="parallel"> <span></span></label>
        <fieldset hidden><legend></legend><section class="task-tools"></section></fieldset>
      </section>
      <div class="tools-row"><span class="model"></span><button type="submit"></button></div>
    </form>
    <p role="alert" hidden></p>
    <div class="entries"></div>`;
  document.body.append(dialog);
  const find = selector => dialog.querySelector(selector);
  const dismiss = find('.dismiss');
  const input = find('input'), text = find('textarea'), submit = find('[type="submit"]');
  const entries = find('.entries'), notice = find('[role="alert"]');
  const picker = find('[type="file"]');
  const catalog = find('.task-tools');
  let toolRevision, files = [], reading = false, batch = 0;
  function resetAccess() {
    batch++;
    reading = false;
    files = [];
    find('.saved').checked = false;
    find('.parallel').checked = true;
    picker.value = '';
    find('.filenames').textContent = '';
    find('.clear-files').hidden = true;
    catalog.replaceChildren();
    toolRevision = undefined;
  }
  function drawAccess(state) {
    if (!tasks || toolRevision === state.mcp?.revision) return;
    toolRevision = state.mcp?.revision;
    const tools = state.mcp?.tools || [];
    find('fieldset').hidden = !tools.length;
    find('legend').textContent = t('MCP for this task · approve each call');
    catalog.replaceChildren(...tools.map(item => {
      const row = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.value = item.key;
      const kind = { tool: 'Tool', prompt: 'Prompt', resource: 'Resource' }[item.kind];
      row.append(check, [item.server, t(kind), item.name].join(' · '));
      return row;
    }));
  }
  find('.attach').onclick = () => picker.click();
  find('.clear-files').onclick = () => { picker.value = ''; void picker.onchange(); };
  picker.onchange = async () => {
    const id = ++batch;
    const selected = Array.from(picker.files);
    reading = true;
    updateSubmit();
    showError('');
    files = [];
    try {
      if (selected.length > 6 || selected.reduce((size, file) => size + file.size, 0) > 64000) throw new Error();
      const documents = await Promise.all(selected.map(async file => {
        const value = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
        if (value.includes('\0')) throw new Error();
        return { name: file.name, text: value };
      }));
      if (batch === id) files = documents;
    } catch {
      if (batch === id) showError(t('Choose up to six text files totaling 64 KB.'));
    } finally {
      if (batch === id) {
        reading = false;
        find('.filenames').textContent = files.length ? t('Selected files go to the model.') + ' ' + files.map(file => file.name).join(' · ') : '';
        find('.clear-files').hidden = !files.length;
        updateSubmit();
      }
    }
  };
  let tasks, sessionId, last, generation = 0, pending = false, full = false;
  const model = state => state.selectedModel || state.session.codexTarget?.model;
  const canOpen = () => getState()?.session && !getState().session.incognito && !getState().permissionsOnboarding;
  const request = (operation, fields) => act('background-task', { operation, sessionId, ...fields });
  const workspace = (operation, name) => act('named-workspace', { operation, name });
  const close = () => dialog.close();
  dismiss.onclick = close;
  dialog.onclose = () => {
    generation++;
    entries.replaceChildren();
    resetAccess();
    input.value = text.value = '';
  };

  function showError(message) {
    notice.hidden = !message;
    notice.textContent = message || '';
  }
  function updateSubmit() {
    const s = getState();
    const name = input.value.trim();
    const duplicate = s.preferences.workspaces?.some(item => item.name === name);
    submit.disabled = pending || reading || full || (tasks ? !text.value.trim() || !s.connected : !name || duplicate);
    find('.model').textContent = full ? t('Remove an item to add another.') : tasks ?
      (s.connected ? [s.providers?.find(p => p.id === s.selectedProvider)?.name || s.selectedProvider, model(s)].filter(Boolean).join(' · ') :
        t('Choose answer provider')) : duplicate ? t('Choose another name.') : '';
  }
  input.oninput = text.oninput = updateSubmit;

  async function change(operation, fields) {
    if (pending) return;
    pending = true;
    showError('');
    updateSubmit();
    const result = await (tasks ? request(operation, fields) : workspace(operation, fields.name));
    pending = false;
    if (!dialog.open) return;
    if (!result.value) showError(result.error || t('Something went wrong. Try again.'));
    else if (operation === 'apply') return close();
    else if (operation === 'save') input.value = '';
    else if (operation === 'start') {
      text.value = '';
      resetAccess();
      drawAccess(getState());
    }
    updateSubmit();
  }
  find('form').onsubmit = event => {
    event.preventDefault();
    if (submit.disabled) return;
    const state = getState();
    if (!tasks) saveWorkspace();
    const tools = Array.from(catalog.querySelectorAll('input:checked'), item => item.value);
    void change(tasks ? 'start' : 'save', tasks ?
      { text: text.value, saved: find('.saved').checked, parallel: find('.parallel').checked, provider: state.selectedProvider, model: model(state),
        ...(files.length && { files }), ...(tools.length && { tools, revision: toolRevision }) } : { name: input.value.trim() });
  };

  function button(label, click) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = t(label);
    element.onclick = click;
    return element;
  }
  function row(title) {
    const line = document.createElement('div');
    line.className = 'tools-row';
    const label = document.createElement('strong');
    label.textContent = title;
    line.append(label);
    return line;
  }
  function drawWorkspaces(list) {
    full = list.length >= 32;
    entries.replaceChildren(...list.map(({ name }) => {
      const line = row(name);
      line.append(button('Apply', () => change('apply', { name })), button('Delete', () => change('delete', { name })));
      return line;
    }));
  }
  async function drawTasks() {
    const token = ++generation;
    const { value, error } = await request('list');
    if (!dialog.open || token !== generation) return;
    if (!Array.isArray(value)) return showError(error || t('Something went wrong. Try again.'));
    full = value.length >= 12;
    updateSubmit();
    const labels = { paused: 'Paused', queued: 'Queued', working: 'Working…', preview: 'Review request', cancelled: 'Cancelled', done: 'Done', failed: 'Task failed' };
    const expanded = new Set(Array.from(entries.querySelectorAll('details[open]'), item => item.dataset.id));
    entries.replaceChildren(...value.reverse().map(item => {
      const { id, status, step, next, preview, result } = item;
      const card = document.createElement('div');
      const line = row(item.text.slice(0, 130));
      line.title = item.text;
      if (item.saved && ['paused', 'failed'].includes(status) && item.sameSession) {
        line.append(button('Resume task', () => {
          if (item.uncertain && !window.confirm(t('Check the last MCP call before continuing.') + '\n' + item.uncertain)) return;
          return change('resume', { id, revision: getState().mcp?.revision, checked: true });
        }));
      }
      if (item.saved && ['working', 'queued', 'preview'].includes(status)) line.append(button('Pause', () => change('pause', { id })));
      if (preview) line.append(button('Send', () => change('approve', { id, step })));
      if (['working', 'queued', 'preview'].includes(status)) line.append(button('Cancel', () => change('cancel', { id })));
      else {
        if (result) line.append(button('Copy', async event => {
          const target = event.currentTarget;
          try { await navigator.clipboard.writeText(result); target.textContent = t('Done'); }
          catch { showError(t('Could not copy to the clipboard. Try again.')); }
        }));
        line.append(button('Remove', () => change('remove', { id })));
      }
      card.append(line);
      const info = document.createElement('p');
      info.setAttribute('role', 'status');
      info.textContent = [item.model || item.provider, t(labels[status]), step && step + '/' + item.turns, status === 'paused' && !item.sameSession && t('Open the original chat to resume.'), status === 'working' && next, item.error].filter(Boolean).join(' · ');
      card.append(info);
      if (item.calls?.length) {
        const history = document.createElement('p');
        history.textContent = item.calls.join(' → ');
        card.append(history);
      }
      if (preview || result) {
        const details = document.createElement('details');
        details.dataset.id = id;
        details.open = !!preview || expanded.has(id) || value.length === 1;
        const summary = document.createElement('summary');
        summary.textContent = t(preview ? 'Review request' : 'Result');
        const body = document.createElement('div');
        body.textContent = preview || result;
        details.append(summary, body);
        card.append(details);
      }
      return card;
    }));
  }

  function render() {
    const state = getState();
    menu.toggleAttribute('data-tasks', !!state.backgroundTasks?.pending);
    if (!dialog.open) return;
    if (!canOpen() || sessionId !== state.session.id) return close();
    drawAccess(state);
    const list = state.preferences.workspaces || [];
    const key = tasks ? state.backgroundTasks?.revision : JSON.stringify(list.map(item => item.name));
    if (key !== last) {
      last = key;
      if (tasks) void drawTasks();
      else drawWorkspaces(list);
    }
    updateSubmit();
  }
  function open(kind) {
    if (!canOpen() || document.querySelector('dialog[open]')) return;
    tasks = kind === 'tasks';
    sessionId = getState().session.id;
    full = false;
    last = null;
    generation++;
    dialog.classList.toggle('tasks', tasks);
    find('h2').textContent = t(tasks ? 'Background tasks' : 'Workspaces');
    find('.saved + span').textContent = t('Long task · up to 24 requests. Save progress, files and results on this device.');
    find('.parallel + span').textContent = t('Run in parallel (up to 3)');
    find('.hint').textContent = t(tasks ?
      'Standard tasks use up to four requests and expire when you quit.' :
      'Save the current window positions, sizes and tabs.');
    dismiss.title = t('Close');
    dismiss.setAttribute('aria-label', dismiss.title);
    resetAccess();
    find('.task-access').hidden = !tasks;
    find('.attach').textContent = t('Attach text files');
    find('.clear-files').textContent = t('Remove');
    input.hidden = tasks;
    text.hidden = !tasks;
    const editor = tasks ? text : input;
    editor.placeholder = t(tasks ? 'Describe a task…' : 'Workspace name');
    editor.setAttribute('aria-label', editor.placeholder);
    submit.textContent = t(tasks ? 'Start task' : 'Save');
    showError('');
    dialog.showModal();
    render();
    editor.focus();
  }
  function commands() {
    return canOpen() ? [['Workspaces', () => open('workspaces')], ['Background tasks', () => open('tasks')]] : [];
  }
  return { render, open, commands };
};
