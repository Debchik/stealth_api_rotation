window.createSyncSettings = ({ $, act, t }) => {
  const form = $('sync-form'), error = $('sync-error'), status = $('sync-status');
  const key = $('sync-key'), token = $('sync-token'), saved = $('sync-saved');
  const setup = $('sync-setup'), now = $('sync-now'), disable = $('sync-disable');
  const scopes = Array.from($('sync-scopes').querySelectorAll('input'));
  const labelOf = key => scopes.find(input => input.value === key)?.previousElementSibling.textContent;
  let pending = false;
  function showError(text) {
    error.hidden = !text;
    error.textContent = text || '';
  }
  function reset() {
    form.hidden = true;
    for (const input of scopes) input.checked = false;
    saved.checked = false;
    key.value = token.value = '';
    key.oninput();
    setup.hidden = false;
  }
  function render(sync, locale) {
    if (!sync) return;
    if (sync.enabled && !sync.busy && !form.hidden) reset();
    setup.hidden = sync.enabled || !form.hidden;
    now.hidden = !sync.enabled || !form.hidden;
    disable.hidden = !form.hidden || (!sync.enabled && !sync.restoreProblem);
    now.disabled = setup.disabled = sync.busy;
    const label = sync.busy ? t('Syncing…') : !sync.enabled ? t('Sync is off.') :
      sync.lastSync ? t('Last sync · {time}', { time: new Date(sync.lastSync).toLocaleString(locale) }) : t('Sync is on.');
    if (sync.error || sync.enabled) showError('');
    $('sync-review').replaceChildren(...(sync.pending || []).map(key => {
      const row = document.createElement('section');
      const message = document.createElement('p');
      message.textContent = labelOf(key) + ' · ' + t('Choose which version to keep on both devices.');
      row.append(message);
      for (const side of ['local', 'remote']) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary';
        button.textContent = t(side === 'local' ? 'Keep local version' : 'Use synced version');
        button.disabled = sync.busy;
        button.onclick = () => {
          if (window.confirm(message.textContent + '\n' + button.textContent)) void change('resolve', { side, key });
        };
        row.append(button);
      }
      return row;
    }));
    status.textContent = [label, sync.scopes?.map(labelOf).join(' · '), sync.sessionOnly && t('Credentials are available until you quit.'),
      sync.deferred && t('Switch chats to apply remote changes.'),
      sync.conflicts && t('Both versions of a changed chat were saved.'), sync.error].filter(Boolean).join(' ');
  }
  async function change(operation, fields) {
    if (pending) return;
    pending = true;
    form.inert = true;
    showError('');
    const response = await act('history-sync', { operation, ...fields });
    form.inert = false;
    pending = false;
    if (!response.ok && !status.textContent.includes(response.error)) showError(response.error);
    return response.value;
  }
  setup.onclick = () => {
    setup.hidden = true;
    form.hidden = false;
    showError('');
    $('sync-url').focus();
  };
  $('sync-cancel').onclick = () => { reset(); showError(''); };
  $('sync-generate').onclick = async () => {
    if (key.value) return;
    const generated = await change('generate');
    if (!generated || form.hidden) return;
    key.value = generated;
    key.oninput();
  };
  key.oninput = () => {
    saved.checked = false;
    $('sync-generate').disabled = !!key.value;
    $('sync-copy').textContent = t('Copy key');
  };
  $('sync-copy').onclick = async () => {
    if (!key.value) return key.focus();
    try {
      await navigator.clipboard.writeText(key.value);
      $('sync-copy').textContent = t('Copied');
    } catch { showError(t('Could not copy to the clipboard. Try again.')); }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (!saved.checked) return;
    const ok = await change('enable', { scopes: Object.fromEntries(scopes.map(input => [input.value, input.checked])), url: $('sync-url').value.trim(), token: token.value.trim(), key: key.value.trim() });
    if (ok) { reset(); setup.hidden = true; }
  };
  now.onclick = () => act('history-sync', { operation: 'now' });
  disable.onclick = async () => {
    if (await change('disable')) { reset(); now.hidden = disable.hidden = true; }
  };
  function clearSecret() {
    if (!form.hidden) reset();
    showError('');
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearSecret(); });
  return { render, clearSecret };
};
