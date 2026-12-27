const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { UiError } = require('../../shared/errors.cjs');

const invalid = () => new UiError('Check the MCP server name, address and arguments.');
const clean = (value, limit) => typeof value === 'string' && value.length <= limit && !/[\p{Cc}\p{Bidi_Control}]/u.test(value);
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const destination = server => server.transport === 'stdio'
  ? JSON.stringify([server.command, ...server.args]) : server.url;

function connection(input) {
  const name = input?.name?.trim?.();
  const transport = input?.transport;
  if (!name || !clean(name, 70)) throw invalid();
  if (transport === 'stdio') {
    const command = input.command?.trim?.();
    const args = input.args;
    if (!command || !clean(command, 1024) || !Array.isArray(args) || args.length > 64 ||
        !args.every(arg => clean(arg, 2048)) || JSON.stringify(args).length > 8192) throw invalid();
    return { name, transport, command, args };
  }
  if (transport !== 'http' || !clean(input.url, 2048)) throw invalid();
  let url;
  try { url = new URL(input.url); } catch { throw invalid(); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.href.includes('#') || url.href.includes('?')) throw invalid();
  return { name, transport, url: url.href };
}

function parseSecret(server, text) {
  if (!text) return;
  if (typeof text !== 'string' || text.length > 16384) throw invalid();
  if (server.transport === 'http') {
    if (!/^[\x21-\x7e]+$/.test(text)) throw invalid();
    return text;
  }
  let env;
  try { env = JSON.parse(text); } catch { throw invalid(); }
  if (!record(env) || !Object.entries(env).every(([key, value]) =>
    /^[a-z_][a-z0-9_]*$/i.test(key) && typeof value === 'string' && !value.includes('\0'))) throw invalid();
  return env;
}

function savedServer(row) {
  const endpoint = connection(row);
  if (!/^[a-f0-9-]{36}$/.test(row.id) || !Array.isArray(row.grants) || row.grants.length > 128 ||
      !row.grants.every(item => clean(item.name, 2048) && ['tool', 'resource', 'prompt'].includes(item.kind) &&
        /^[a-f0-9]{64}$/.test(item.digest))) throw invalid();
  return {
    ...endpoint, id: row.id, enabled: row.enabled === true, grants: row.grants,
    encrypted: typeof row.encrypted === 'string' ? row.encrypted : undefined, requiresSecret: row.requiresSecret === true,
  };
}

// A local-only file, never part of history, profile transfer or normal renderer snapshots.
function createConnectionStore({ dataDir, linux }, safeStorage, {
  filename, readError, credentialError, validate = () => {}, invalidInput = invalid,
}) {
  const file = path.join(dataDir, filename);
  const temporary = new Map();
  let unreadable = false;

  async function load() {
    try {
      const data = JSON.parse(await fs.readFile(file, 'utf8'));
      if (data.version !== 1 || !Array.isArray(data.servers) || data.servers.length > 32) throw invalid();
      const servers = data.servers.map(savedServer);
      if (new Set(servers.map(server => server.id)).size !== servers.length) throw invalid();
      validate(servers);
      return { enabled: data.enabled === true, servers };
    } catch (error) {
      if (error.code !== 'ENOENT') {
        unreadable = true;
        throw new UiError(readError);
      }
      return { enabled: false, servers: [] };
    }
  }

  async function write(config) {
    if (unreadable) throw new UiError(readError);
    const temp = file + '.' + randomUUID();
    try {
      await fs.writeFile(temp, JSON.stringify({ version: 1, ...config }), { flag: 'wx', mode: 0o600 });
      await fs.rename(temp, file);
    } catch {
      await fs.unlink(temp).catch(() => {});
      throw new UiError('Could not save connection settings.');
    }
    for (const id of temporary.keys()) if (!config.servers.some(s => s.id === id)) temporary.delete(id);
  }

  async function secure() {
    if (!safeStorage || (linux && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))) return false;
    return safeStorage.isAsyncEncryptionAvailable();
  }

  async function secret(server) {
    if (!server.requiresSecret) return;
    if (temporary.has(server.id)) return temporary.get(server.id);
    try {
      if (!server.encrypted || !await secure()) throw invalid();
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(server.encrypted, 'base64'));
      const saved = JSON.parse(result);
      if (saved.id !== server.id || saved.target !== destination(server) || !saved.value) throw invalid();
      return parseSecret(server, saved.value);
    } catch {
      throw new UiError(credentialError);
    }
  }

  async function prepare(input, previous) {
    let endpoint, value;
    try {
      endpoint = connection(input);
      value = parseSecret(endpoint, input.secret);
    } catch { throw invalidInput(); }
    const server = { ...endpoint, id: previous?.id || randomUUID(), enabled: true, grants: [] };
    const unchanged = previous && destination(previous) === destination(server) && !input.clearSecret && !input.secret;
    if (unchanged) {
      server.requiresSecret = previous.requiresSecret;
      server.encrypted = previous.encrypted;
    }
    let memory;
    if (input.secret) {
      server.requiresSecret = true;
      try {
        if (await secure()) {
          const sealed = JSON.stringify({ id: server.id, target: destination(server), value: input.secret });
          server.encrypted = (await safeStorage.encryptStringAsync(sealed)).toString('base64');
        } else memory = value;
      } catch { throw new UiError('Could not save the API key in the system credential store.'); }
    }
    return { server, commit() {
      if (!unchanged) temporary.delete(server.id);
      if (memory) temporary.set(server.id, memory);
    } };
  }
  return { load, write, prepare, secret, sessionOnly: id => temporary.has(id) };
}

function createMcpStore(environment, safeStorage) {
  return createConnectionStore(environment, safeStorage, {
    filename: 'mcp.json', readError: 'Could not read the local MCP settings.',
    credentialError: 'Re-enter the credentials for this MCP server.',
  });
}

module.exports = { createConnectionStore, createMcpStore, destination, connection, record };
