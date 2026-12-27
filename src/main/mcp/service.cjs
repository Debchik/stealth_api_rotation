const { createMcpStore, destination, record } = require('./config.cjs');
const { openServer, keyOf, validateArguments } = require('./client.cjs');
const { reviewWindow } = require('../review-window.cjs');
const { UiError } = require('../../shared/errors.cjs');
const { prompt } = require('../../prompts/registry.cjs');

const invalid = () => new UiError('Check the MCP server catalog.');
const noSelection = () => new UiError('Choose an MCP tool or specify the arguments.');
const grant = ({ kind, name, digest }) => ({ kind, name, digest });

function createMcp(environment, parts, { BrowserWindow, safeStorage }, {
  store = createMcpStore(environment, safeStorage), open = openServer,
  review = (options, signal, active) => reviewWindow(parts, BrowserWindow, options, signal, active),
} = {}) {
  let config = { enabled: false, servers: [] };
  const catalogs = new Map();
  let current, editing, revision = 0;
  const ui = parts.presentation.ui;
  const quitting = () => parts.lifecycle.state.quitting;
  function changed() {
    revision++;
    parts.presentation.update();
  }
  async function load() {
    try { config = await store.load(); }
    catch (error) { parts.presentation.report(error); }
  }

  function settings() {
    return { enabled: config.enabled, servers: config.servers.map(server => {
      const { id, name, transport, command, args, url, enabled, grants, requiresSecret } = server;
      const catalog = catalogs.get(id);
      return {
        id, name, transport, command, args, url, enabled, requiresSecret, sessionOnly: store.sessionOnly(id),
        needsSecret: !!requiresSecret && !server.encrypted && !store.sessionOnly(id),
        discovered: !!catalog, items: (catalog || grants).map(item => ({
          key: keyOf(server, item), name: item.name, kind: item.kind, description: item.description,
          allowed: grants.some(saved => saved.digest === item.digest),
        })),
      };
    }) };
  }

  function allowed() {
    if (!config.enabled) return [];
    return config.servers.filter(server => server.enabled).flatMap(server =>
      server.grants.map(item => ({ key: keyOf(server, item), name: item.name, kind: item.kind, server: server.name })));
  }

  function describe(key) {
    if (parts.sessions.active()?.incognito || !allowed().some(item => item.key === key)) return;
    const [id, digest] = key.split('/');
    const item = catalogs.get(id)?.find(entry => entry.digest === digest);
    if (item) return { description: item.description, inputSchema: item.inputSchema };
  }

  function mcpSummary() {
    const tools = parts.sessions.active()?.incognito ? [] : allowed();
    return { enabled: config.enabled, tools, revision, running: !!current };
  }

  async function save(next) {
    await store.write(next);
    config = next;
    changed();
  }

  async function edit(input, signal) {
    const { operation, id, enabled } = input;
    if (operation === 'enable' && typeof enabled === 'boolean') {
      await save({ ...config, enabled });
      if (!enabled) catalogs.clear();
      return;
    }
    const servers = config.servers.slice();
    const index = servers.findIndex(s => s.id === id);
    const previous = servers[index];
    if (operation === 'save') {
      if (!config.enabled || (id && !previous) || (!previous && servers.length >= 32)) throw invalid();
      const { server, commit } = await store.prepare(input, previous);
      if (servers.some(s => s !== previous && s.name === server.name)) throw new UiError('Choose another name.');
      const local = server.transport === 'stdio';
      const confirmed = await review({
        title: local ? 'Allow this local MCP program?' : 'Connect to this MCP server?',
        source: server.name, apply: 'Save',
        changes: [
          { name: ui(local ? 'Program and arguments' : 'Server address'), text: destination(server) },
          { name: 'MCP', text: ui(local ? 'Only add programs you trust. This program runs with your user permissions.'
            : 'This address will receive the arguments you approve.') },
        ],
      }, signal, () => !quitting());
      if (!confirmed || signal.aborted) return false;
      if (previous) servers[index] = server;
      else servers.push(server);
      await save({ ...config, servers });
      commit();
      catalogs.delete(server.id);
      return server.id;
    }
    if (!previous) throw invalid();
    if (operation === 'remove') {
      servers.splice(index, 1);
      catalogs.delete(id);
    } else if (operation === 'toggle' && typeof enabled === 'boolean') {
      servers[index] = { ...previous, enabled };
    } else if (config.enabled && previous.enabled && operation === 'refresh') {
      const connection = await open(previous, await store.secret(previous), signal);
      try {
        signal.throwIfAborted();
        const { catalog } = connection;
        // A server changing a definition must obtain permission for the new version.
        const grants = previous.grants.filter(saved => catalog.some(item => item.digest === saved.digest));
        catalogs.set(id, catalog);
        servers[index] = { ...previous, grants };
      } finally { await connection.close(); }
    } else if (config.enabled && previous.enabled && operation === 'allow') {
      const items = catalogs.get(id) || previous.grants;
      const item = items.find(entry => keyOf(previous, entry) === input.key);
      if (!item || typeof enabled !== 'boolean') throw invalid();
      const grants = previous.grants.filter(saved => saved.digest !== item.digest);
      if (enabled) grants.push(grant(item));
      if (grants.length > 128) throw invalid();
      servers[index] = { ...previous, grants };
    } else throw invalid();
    signal.throwIfAborted();
    await save({ ...config, servers });
  }

  async function configure(input) {
    if (!record(input) || quitting()) return false;
    if (input.operation === 'list') return settings();
    if (editing) throw new UiError('Wait for the MCP connection to finish.');
    const controller = editing = new AbortController();
    try {
      cancel();
      parts.backgroundTasks.cancelTools();
      const saved = await edit(input, controller.signal);
      if (saved === false) return false;
      return { ...settings(), saved };
    } finally { editing = undefined; }
  }

  function cancel() {
    if (!current) return false;
    current.abort();
    return true;
  }

  async function plan({ question, operations, results, model, signal, preview }) {
    const text = JSON.stringify({ question, operations, results });
    if (text.length > 120000) throw new UiError('Choose fewer MCP tools for this request.');
    const request = { text, instructions: prompt('system/mcp-select'), model, maxOutput: 16000, incognito: true };
    if (parts.settings.state.preferences.previewRequests && !await preview.confirm(request)) return false;
    signal.throwIfAborted();
    const output = await parts.providers.state.codex.generateText({
      ...request, signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
    });
    let proposal;
    try { proposal = JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')); }
    catch { throw noSelection(); }
    if (record(proposal) && !Object.keys(proposal).length) return;
    if (!record(proposal) || !Number.isSafeInteger(proposal.index) || !operations[proposal.index]) throw noSelection();
    return proposal;
  }

  // Freeze the allowed operations before other preparation, including screenshot transcription.
  function selectOperations(input) {
    if (!record(input) || editing || current || (input.revision !== undefined && input.revision !== revision) ||
        (input.key === 'auto' && input.args !== undefined)) throw noSelection();
    const keys = new Set(allowed().map(item => item.key).filter(key => input.key === 'auto' || input.key === key));
    if (!keys.size) throw noSelection();
    return { keys, revision, key: input.key, args: input.args };
  }

  function agentSelection(keys, version) {
    if (!Array.isArray(keys) || !keys.length || keys.length > 128 || version !== revision || editing) throw noSelection();
    const permitted = new Set(allowed().map(item => item.key));
    if (keys.some(key => !permitted.has(key))) throw noSelection();
    return { keys: new Set(keys), revision };
  }

  async function withOperations(session, selection, signal, run) {
    const providers = parts.providers.state;
    const { selectedProvider: provider, codex } = providers;
    const active = () => !signal.aborted && !quitting() && revision === selection.revision && config.enabled && session === parts.sessions.active() &&
      !session.incognito && !parts.live.liveStatus() && providers.connected && providers.selectedProvider === provider && providers.codex === codex;
    if (!active() || editing) throw noSelection();
    const clients = [];
    const available = [];
    const calls = new Set();
    try {
      for (const server of config.servers) {
        const wanted = server.grants.filter(item => selection.keys.has(keyOf(server, item)));
        if (!wanted.length) continue;
        const connection = await open(server, await store.secret(server), signal);
        clients.push(connection);
        if (!active()) return false;
        for (const entry of wanted) {
          const item = connection.catalog.find(tool => tool.digest === entry.digest);
          if (!item) throw new UiError('MCP tools changed. Refresh the server and review permissions.');
          available.push({ server, item, connection });
        }
        catalogs.set(server.id, connection.catalog);
      }
      const operations = available.map(({ server, item }, index) => ({
        index, server: server.name, kind: item.kind, name: item.name,
        description: item.description, inputSchema: item.inputSchema,
      }));
      async function invoke(proposal) {
        if (!active()) return false;
        if (!Number.isSafeInteger(proposal?.index) || !available[proposal.index]) throw noSelection();
        const { server, item, connection } = available[proposal.index];
        const args = proposal.arguments;
        validateArguments(item, args);
        const call = JSON.stringify([proposal.index, args]);
        if (calls.has(call)) return;
        calls.add(call);
        const kind = { tool: 'Tool', prompt: 'Prompt', resource: 'Resource' }[item.kind];
        const approved = await review({
          title: 'Allow this MCP call?', source: server.name, apply: 'Allow once',
          changes: [
            { name: ui('MCP server'), text: destination(server) },
            { name: ui(kind) + ' · ' + item.name, text: JSON.stringify(args, null, 2)
              .replace(/[\p{Bidi_Control}\u2028\u2029]/gu, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')) },
            { name: ui('Result'), text: ui('The result will be sent to {provider}.', { provider: parts.providers.backendName() }) },
          ],
        }, signal, active);
        if (!approved || !active()) return false;
        const output = await connection.call(item, args);
        if (!active()) return false;
        return { index: proposal.index, server: server.name, name: item.name, kind: item.kind, ...output };
      }
      return await run({ operations, active, invoke });
    } catch (error) {
      if (!active()) return false;
      if (error instanceof UiError) throw error;
      throw new UiError('MCP request failed. Check the server and arguments.');
    } finally {
      await Promise.allSettled(clients.map(client => client.close()));
    }
  }

  async function execute({ session, selection, question, model, preview }) {
    if (current || !question?.trim() || question.length > 32000) throw noSelection();
    current = new AbortController();
    const { signal } = current;
    const stopPreview = () => preview.cancel();
    signal.addEventListener('abort', stopPreview);
    parts.presentation.update();
    try {
      return await withOperations(session, selection, signal, async ({ operations, active, invoke }) => {
        const results = [];
        const manual = selection.args !== undefined;
        for (let step = 0; step < (manual || selection.key !== 'auto' ? 1 : 4); step++) {
          if (!active()) return false;
          const proposal = manual ? { index: 0, arguments: selection.args }
            : await plan({ question, operations, results, model, signal, preview });
          if (proposal === false || !active()) return false;
          if (!proposal) break;
          const output = await invoke(proposal);
          if (output === false) return false;
          if (!output) break;
          results.push(output);
          if (output.failed) break;
        }
        if (!results.length) throw noSelection();
        return { current: active, text: '\n\n' + prompt('system/mcp-results') + '\n' + JSON.stringify(results) };
      });
    } finally {
      signal.removeEventListener('abort', stopPreview);
      current = undefined;
      parts.presentation.update();
    }
  }

  return {
    actions: { 'mcp-settings': configure, 'mcp-describe': describe }, load, mcpSummary, selectOperations, agentSelection, withOperations, execute, cancel,
    close() { editing?.abort(); cancel(); },
  };
}

module.exports = { createMcp };
