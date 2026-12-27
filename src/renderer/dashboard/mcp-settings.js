window.createMcpSettings = ({ $, act, t }) => {
  const webhooks = window.createWebhookSettings({ $, act, t, connectMcp: () => connectN8n('n8n · Google Calendar') });
  const page = $('mcp-settings');
  const list = $('mcp-servers');
  const enable = $('mcp-enable');
  const form = $('mcp-form');
  const transport = $('mcp-transport');
  const notice = $('mcp-status');
  const secret = $('mcp-secret');
  let saved, editing, pending = false, locale;

  function status(text = '', error = false) {
    notice.textContent = text;
    notice.hidden = !text;
    notice.classList.toggle('failed', error);
  }
  function button(key, click) {
    const node = document.createElement('button');
    node.className = 'secondary';
    node.type = 'button';
    node.textContent = t(key);
    node.onclick = click;
    return node;
  }
  function check(name, checked, change) {
    const label = document.createElement('label');
    const text = document.createElement('span');
    text.textContent = name;
    const field = document.createElement('input');
    field.type = 'checkbox';
    field.checked = checked;
    field.onchange = () => change(field.checked);
    label.append(field, text);
    return label;
  }

  function draw() {
    if (!saved) return;
    enable.checked = saved.enabled;
    $('mcp-n8n').disabled = $('mcp-add').disabled = !saved.enabled || !form.hidden;
    const cards = saved.servers.map(server => {
      const { id } = server;
      const card = document.createElement('section');
      card.className = 'card';
      const row = document.createElement('div');
      row.className = 'card-head';
      const title = check(server.name, server.enabled, enabled => change({ operation: 'toggle', id, enabled }));
      title.querySelector('input').disabled = !saved.enabled;
      const actions = document.createElement('div');
      actions.className = 'actions';
      const refresh = button('Refresh', () => change({ operation: 'refresh', id }));
      refresh.disabled = !saved.enabled || !server.enabled;
      const edit = button('Edit', () => showEditor(server));
      edit.disabled = !saved.enabled;
      actions.append(refresh, edit, button('Remove', () => change({ operation: 'remove', id })));
      row.append(title, actions);
      const address = document.createElement('p');
      address.className = 'hint';
      address.textContent = server.url || server.command;
      card.append(row, address);
      if (server.sessionOnly || server.needsSecret) {
        const warning = document.createElement('p');
        warning.className = 'hint';
        warning.textContent = t(server.sessionOnly ? 'Credentials are available until you quit.' : 'Re-enter the credentials for this MCP server.');
        card.append(warning);
      }
      const catalog = document.createElement('div');
      catalog.className = 'mcp-catalog';
      const kinds = { tool: 'Tool', prompt: 'Prompt', resource: 'Resource' };
      for (const item of server.items) {
        const label = check(t(kinds[item.kind]) + ' · ' + item.name, item.allowed,
          enabled => change({ operation: 'allow', id, key: item.key, enabled }));
        const field = label.querySelector('input');
        field.dataset.key = item.key;
        field.disabled = !saved.enabled || !server.enabled;
        if (item.description) {
          const hint = document.createElement('small');
          hint.textContent = item.description;
          label.querySelector('span').append(hint);
        }
        catalog.append(label);
      }
      if (!server.discovered || !server.items.length) {
        const hint = document.createElement('p');
        hint.className = 'hint';
        hint.textContent = t(server.discovered ? 'No MCP tools, prompts or resources found.' : 'Refresh to load the full list.');
        card.append(hint);
      }
      card.append(catalog);
      return card;
    });
    list.replaceChildren(...cards);
  }

  async function change(input) {
    if (pending) return;
    pending = true;
    const old = document.activeElement?.dataset?.key ? document.activeElement : undefined;
    const scroll = old?.closest('.mcp-catalog')?.scrollTop;
    page.setAttribute('aria-busy', 'true');
    enable.disabled = true;
    list.inert = true;
    form.inert = true;
    status(input.operation === 'refresh' ? t('Connecting to MCP…') : '');
    const response = await act('mcp-settings', input);
    pending = false;
    enable.disabled = false;
    list.inert = false;
    form.inert = false;
    page.removeAttribute('aria-busy');
    if (response.value) {
      saved = response.value;
      if (input.operation === 'save' || !saved.enabled || (input.operation === 'remove' && editing === input.id)) hideEditor();
    }
    draw();
    if (old) {
      const field = Array.from(list.querySelectorAll('[data-key]')).find(el => el.dataset.key === old.dataset.key);
      if (field) {
        field.closest('.mcp-catalog').scrollTop = scroll;
        field.focus({ preventScroll: true });
      }
    }
    status(response.error, !response.ok);
    if (response.value?.saved) await change({ operation: 'refresh', id: response.value.saved });
  }

  function showFields() {
    const local = transport.value === 'stdio';
    $('mcp-stdio').hidden = !local;
    $('mcp-http').hidden = local;
    $('mcp-command').required = local;
    $('mcp-url').required = !local;
    $('mcp-url').disabled = local;
    $('mcp-secret-title').textContent = t(local ? 'Environment variables (JSON)' : 'Bearer token');
    secret.placeholder = local ? '{"API_KEY":"…"}' : '';
  }
  function hideEditor() {
    editing = undefined;
    form.hidden = true;
    secret.value = '';
    $('mcp-n8n').disabled = $('mcp-add').disabled = !saved?.enabled;
  }
  function showEditor(server, n8n = false) {
    $('mcp-n8n-help').hidden = !n8n;
    status();
    editing = server?.id;
    $('mcp-name').value = server?.name || '';
    transport.value = server?.transport || 'http';
    $('mcp-command').value = server?.command || '';
    $('mcp-args').value = (server?.args || []).join('\n');
    $('mcp-url').value = server?.url || '';
    $('mcp-clear-row').hidden = !server?.requiresSecret;
    $('mcp-clear').checked = false;
    secret.value = '';
    showFields();
    form.hidden = false;
    $('mcp-n8n').disabled = $('mcp-add').disabled = true;
    $(n8n ? 'mcp-url' : 'mcp-name').focus();
  }
  enable.onchange = () => change({ operation: 'enable', enabled: enable.checked });
  $('mcp-add').onclick = () => showEditor();
  function connectN8n(base) {
    if (!saved?.enabled) return enable.focus();
    if (!form.hidden) return $('mcp-name').focus();
    let name = base;
    for (let i = 2; saved.servers.some(s => s.name === name); i++) name = base + ' ' + i;
    showEditor({ name }, true);
  }
  $('mcp-n8n').onclick = () => connectN8n('n8n');
  $('mcp-cancel').onclick = hideEditor;
  transport.onchange = () => { $('mcp-n8n-help').hidden = true; secret.value = ''; showFields(); };
  form.onsubmit = event => {
    event.preventDefault();
    const args = $('mcp-args').value;
    return change({
      operation: 'save', id: editing, name: $('mcp-name').value, transport: transport.value,
      url: $('mcp-url').value, command: $('mcp-command').value, args: args ? args.split(/\r?\n/) : [],
      secret: secret.value.trim(), clearSecret: $('mcp-clear').checked,
    });
  };
  function clearSecret() {
    secret.value = '';
    webhooks.clearSecret();
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearSecret(); });
  return {
    clearSecret,
    open: () => Promise.all([change({ operation: 'list' }), webhooks.open()]),
    render(next, state) {
      webhooks.setBlocked(!!state.session?.incognito || !!state.live);
      if (locale === next) return;
      locale = next;
      webhooks.translate();
      draw();
      if (!form.hidden) showFields();
    },
  };
};
