const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { createConnectionStore } = require('../mcp/config.cjs');
const { reviewWindow } = require('../review-window.cjs');
const { selectedAnswer } = require('../../conversation/answer-versions.cjs');
const { UiError } = require('../../shared/errors.cjs');

// Keep the original event keys on disk, including URLs for custom workflows.
// Additional destinations have their own settings and credentials.
const templates = [
  { event: 'notes.created', file: 'notes-google-docs', service: 'Google Docs' },
  { event: 'notes.created', file: 'notes-notion', service: 'Notion', extra: true },
  { event: 'notes.created', file: 'notes-confluence', service: 'Confluence', extra: true },
  { event: 'notes.created', file: 'notes-google-drive', service: 'Google Drive', extra: true },
  { event: 'summary.created', file: 'summary-telegram', service: 'Telegram' },
  { event: 'summary.created', file: 'summary-teams', service: 'Microsoft Teams', extra: true },
  { event: 'summary.created', file: 'summary-discord', service: 'Discord', extra: true },
  { event: 'summary.created', file: 'summary-airtable', service: 'Airtable', extra: true },
  { event: 'action_items.created', file: 'tasks-github', service: 'GitHub' },
  { event: 'action_items.created', file: 'tasks-jira', service: 'Jira', extra: true },
  { event: 'action_items.created', file: 'tasks-linear', service: 'Linear', extra: true },
  { event: 'action_items.created', file: 'tasks-trello', service: 'Trello', extra: true },
  { event: 'action_items.created', file: 'tasks-asana', service: 'Asana', extra: true },
  { event: 'action_items.created', file: 'tasks-clickup', service: 'ClickUp', extra: true },
  { event: 'action_items.created', file: 'tasks-todoist', service: 'Todoist', extra: true },
  { event: 'answer.shared', file: 'answer-slack', service: 'Slack + MCP' },
  { event: 'answer.shared', file: 'answer-outlook', service: 'Outlook + MCP', extra: true },
  { event: 'answer.shared', file: 'answer-gmail', service: 'Gmail + MCP', extra: true },
  { event: 'session.ended', file: 'session-google-sheets', service: 'Google Sheets' },
  { file: 'meeting-google-calendar', service: 'Google Calendar · MCP' },
];
const key = template => template.extra ? template.file : template.event;
const destinations = new Map(templates.filter(t => t.event).map(t => [key(t), t]));
const eventFor = server => destinations.get(server.name).event;
const invalid = () => new UiError('Check the webhook URL and token.');
const missing = 'Re-enter the webhook token.';

function createWebhookStore(environment, safeStorage) {
  return createConnectionStore(environment, safeStorage, {
    filename: 'webhooks.json', readError: 'Could not read the local webhook settings.', credentialError: missing, invalidInput: invalid,
    validate(servers) {
      if (new Set(servers.map(s => s.name)).size !== servers.length ||
          servers.some(s => s.transport !== 'http' || !destinations.has(s.name))) throw invalid();
    },
  });
}

function createWebhooks(environment, parts, { BrowserWindow, safeStorage, dialog }, {
  store = createWebhookStore(environment, safeStorage),
  review = (options, signal, active) => reviewWindow(parts, BrowserWindow, options, signal, active),
  post = fetch,
} = {}) {
  const { ui } = parts.presentation;
  let servers = [], editing = false;
  let controller = new AbortController();
  let queue = Promise.resolve();
  let notice, timer;
  const quitting = () => parts.lifecycle.state.quitting;
  const available = s => s && !s.incognito && s === parts.sessions.active() && !quitting() && !parts.live.liveStatus();
  const lookup = name => servers.find(server => server.name === name);
  const ready = server => server?.enabled && (!server.requiresSecret || server.encrypted || store.sessionOnly(server.id));

  async function load() {
    try { ({ servers } = await store.load()); }
    catch (error) { parts.presentation.report(error); }
  }

  function settings() {
    return servers.map(({ name, id, url, enabled, requiresSecret, encrypted }) => ({
      event: destinations.get(name).event, template: destinations.get(name).file,
      url, enabled, requiresSecret, sessionOnly: store.sessionOnly(id),
      needsSecret: !!requiresSecret && !encrypted && !store.sessionOnly(id),
    }));
  }

  function reset() {
    controller.abort();
    controller = new AbortController();
    clearTimeout(timer);
    notice = undefined;
  }

  function status() {
    if (!available(parts.sessions.active())) return;
    return { events: [...new Set(servers.filter(ready).map(eventFor))], notice };
  }

  // Capture an immutable, minimal body before queuing. Never queue a transcript,
  // user question, chat title (which may quote speech), or attachment metadata.
  function dispatch(session, event, text, testTarget) {
    if (!available(session) || editing) return false;
    const test = testTarget !== undefined;
    const targets = servers.filter(s => ready(s) && (test ? s.name === testTarget : eventFor(s) === event));
    if (!targets.length) return false;
    const { signal } = controller;
    const data = event === 'session.ended' ? {} : { text: text?.trim() };
    if (event !== 'session.ended' && !data.text) return false;
    const at = event === 'session.ended' && !test ? session.endedAt : Date.now();
    const id = randomUUID();
    const payload = { version: 1, id, event, at: new Date(at).toISOString(), test, data };
    const send = async server => {
      const active = () => !signal.aborted && available(session) && lookup(server.name) === server && !!ready(server);
      if (!active()) return false;
      if (data.text?.length > 100000) throw new UiError('Webhook text exceeds 100,000 characters.');
      const token = await store.secret(server);
      if (!active()) return false;
      const approved = await review({
        title: test ? 'Send a test event?' : 'Send this event?', apply: 'Send',
        source: server.name === event ? event : event + ' · ' + destinations.get(server.name).service,
        changes: [
          { name: ui('Webhook URL'), text: server.url },
          { name: 'JSON', text: JSON.stringify(payload, null, 2).replace(/[\p{Bidi_Control}\u2028\u2029]/gu,
            c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) },
        ],
      }, signal, active);
      if (!approved || !active()) return false;
      try {
        const response = await post(server.url, {
          method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id,
            ...(token && { Authorization: 'Bearer ' + token }) },
          body: JSON.stringify(payload),
        });
        // Do not display, store or feed the remote response to a model.
        await response.body?.cancel();
        if (!response.ok) throw new UiError('The server returned HTTP {code}.', { code: response.status });
      } catch (error) {
        if (!active()) return false;
        if (error instanceof UiError) throw error;
        throw new UiError('Could not confirm webhook delivery. Check n8n before retrying.');
      }
      if (!test && active()) {
        notice = 'Webhook accepted';
        clearTimeout(timer);
        timer = setTimeout(() => { notice = undefined; parts.presentation.update(); }, 4000);
        timer.unref();
        parts.presentation.update();
      }
      return true;
    };
    // Review each destination separately, even if an earlier delivery failed.
    const results = targets.map(server => {
      const result = queue.then(() => send(server));
      queue = result.catch(() => {});
      return result;
    });
    return Promise.all(results).then(delivered => delivered.some(Boolean));
  }

  function publish(session, event, text) {
    const result = dispatch(session, event, text);
    if (result) void result.catch(error => parts.presentation.report(error));
  }

  async function configure(input) {
    if (quitting()) return false;
    const { operation, event, template } = input || {};
    if (operation === 'list') return settings();
    if (operation === 'catalog') return { templates, servers: settings() };
    const workflow = template === undefined ? destinations.get(event) : templates.find(t => t.file === template);
    if (!workflow || workflow.event !== event) throw invalid();
    if (operation === 'export') {
      const file = workflow.file + '.json';
      const { canceled, filePath } = await dialog.showSaveDialog(parts.windows.dialogParent(), {
        defaultPath: 'artemio-' + file, filters: [{ name: 'n8n', extensions: ['json'] }],
      });
      if (canceled || !filePath || quitting()) return false;
      await parts.transfer.writeExport(filePath, await readFile(path.join(__dirname, 'workflows', file), 'utf8'));
      return true;
    }
    if (!event || editing) throw invalid();
    const name = key(workflow);
    const previous = lookup(name);
    if (operation === 'test') return dispatch(parts.sessions.active(), event, 'Artёmio webhook test', name);
    editing = true;
    try {
      const next = servers.filter(server => server !== previous);
      let commit;
      if (operation === 'save') {
        const prepared = await store.prepare({ name, transport: 'http', url: input.url,
          secret: input.secret, clearSecret: input.clearSecret === true }, previous);
        if (next.some(s => eventFor(s) === event && s.url === prepared.server.url)) {
          throw new UiError('This URL is already in use for this event.');
        }
        next.push(prepared.server);
        commit = prepared.commit;
      } else if (previous && operation === 'toggle' && typeof input.enabled === 'boolean') {
        next.push({ ...previous, enabled: input.enabled });
      } else if (!previous || operation !== 'remove') throw invalid();
      reset();
      await store.write({ servers: next });
      commit?.();
      servers = next;
      parts.presentation.update();
      return settings();
    } finally { editing = false; }
  }

  function share(input) {
    const s = parts.sessions.active();
    if (!available(s) || input?.sessionId !== s.id || !Number.isSafeInteger(input.index)) return false;
    const answer = selectedAnswer(s.messages[input.index]);
    if (answer?.role !== 'assistant' || answer.state !== 'completed' || answer.live) return false;
    return dispatch(s, 'answer.shared', answer.text);
  }

  return { actions: { 'webhook-settings': configure, 'share-answer': share }, load, status, publish, reset };
}

module.exports = { createWebhooks, createWebhookStore };
