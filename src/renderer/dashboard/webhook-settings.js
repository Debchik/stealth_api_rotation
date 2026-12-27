window.createWebhookSettings = ({ $, act, t, connectMcp }) => {
  const form = $('webhook-form');
  const select = $('webhook-event');
  const eventLabels = new Map(Array.from(select.options, option => [option.value, option.textContent]));
  const target = $('webhook-target');
  const url = $('webhook-url');
  const token = $('webhook-secret');
  const clear = $('webhook-clear');
  const enable = $('webhook-enable');
  const hints = {
    'notes.created': 'Generate or update the session notes.',
    'summary.created': 'Use Recap in General mode or Summarize in Team meeting mode.',
    'action_items.created': 'Use the built-in Tasks action in Team meeting mode.',
    'answer.shared': 'Choose Send via webhook in the menu under a reply.',
    'session.ended': 'Only the event ID and time are shared.',
  };
  let saved = [], templates = [], pending = false, blocked = false;
  const selected = () => saved.find(s => s.template === target.value);

  function destinations(file) {
    const options = templates.filter(row => row.event === select.value).map(row => {
      const option = document.createElement('option');
      option.value = row.file;
      option.textContent = row.extra ? row.service : t('Default') + ' · ' + row.service;
      return option;
    });
    target.replaceChildren(...options);
    if (options.some(option => option.value === file)) target.value = file;
    $('webhook-target-row').hidden = options.length < 2;
  }

  function status(id, text, failed = false) {
    const notice = $(id);
    notice.textContent = text || '';
    notice.hidden = !text;
    notice.classList.toggle('failed', failed);
  }
  function controls() {
    const server = selected();
    const dirty = url.value !== (server?.url || '') || !!token.value || clear.checked;
    $('webhook-test').disabled = blocked || dirty || !server?.enabled || server.needsSecret;
    enable.disabled = dirty;
    $('webhook-remove').disabled = dirty;
    clear.disabled = !!token.value;
  }
  function labels() {
    const server = selected();
    $('webhook-hint').textContent = t(hints[select.value]) + ' · ' + select.value;
    status('webhook-warning', server?.sessionOnly ? t('Credentials are available until you quit.')
      : server?.needsSecret ? t('Re-enter the webhook token.') : '');
  }
  function draw() {
    const server = selected();
    url.value = server?.url || '';
    token.value = '';
    clear.checked = false;
    enable.checked = !!server?.enabled;
    $('webhook-remove').hidden = $('webhook-enable-row').hidden = !server;
    $('webhook-clear-row').hidden = !server?.requiresSecret;
    status('webhook-status');
    labels();
    controls();
  }
  async function change(operation) {
    if (pending) return;
    form.inert = pending = true;
    const event = select.value;
    const fields = operation === 'save' ? { url: url.value.trim(), secret: token.value.trim(), clearSecret: clear.checked }
      : operation === 'toggle' ? { enabled: enable.checked } : {};
    status('webhook-status');
    const result = await act('webhook-settings', { operation, event, template: target.value, ...fields });
    form.inert = pending = false;
    if (operation === 'catalog' && result.value) {
      ({ templates, servers: saved } = result.value);
      translate();
      draw();
    } else if (Array.isArray(result.value)) {
      saved = result.value;
      draw();
    } else enable.checked = !!selected()?.enabled;
    if (!result.ok) status('webhook-status', result.error, true);
    else if (result.value && operation === 'test') status('webhook-status', t('Webhook accepted'));
    else if (operation === 'save' && result.value) status('webhook-status', t('Saved'));
  }
  function translate() {
    status('webhook-status');
    status('webhook-export-status');
    destinations(target.value);
    const rows = templates.map(({ event, file, service }) => {
      const row = document.createElement('div');
      row.className = 'row';
      const text = document.createElement('span');
      text.textContent = t(event ? eventLabels.get(event) : 'Schedule a meeting') + ' → ' + service;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = t('Save JSON…');
      button.setAttribute('aria-label', button.textContent + ' ' + service);
      button.onclick = async () => {
        button.disabled = true;
        const result = await act('webhook-settings', { operation: 'export', event, template: file });
        button.disabled = false;
        status('webhook-export-status', result.error || (result.value ? t('Saved') : ''), !result.ok);
        if (result.value && !event) connectMcp();
        else if (result.value) {
          select.value = event;
          destinations(file);
          draw();
          url.focus();
        }
      };
      row.append(text, button);
      return row;
    });
    $('webhook-templates').replaceChildren(...rows);
    labels();
  }
  form.onsubmit = e => { e.preventDefault(); return change('save'); };
  select.onchange = () => { destinations(); draw(); };
  target.onchange = draw;
  url.oninput = clear.onchange = controls;
  token.oninput = () => { if (token.value) clear.checked = false; controls(); };
  enable.onchange = () => change('toggle');
  $('webhook-test').onclick = () => change('test');
  $('webhook-remove').onclick = () => change('remove');
  return {
    open: () => change('catalog'), translate,
    clearSecret() { token.value = ''; controls(); },
    setBlocked(value) {
      if (value === blocked) return;
      blocked = value;
      controls();
    },
  };
};
