const { createHash } = require('node:crypto');
const { URL } = require('node:url');
const { TransformStream } = require('node:stream/web');
const { APP_ID, APP_VERSION } = require('../../shared/branding.cjs');
const { UiError } = require('../../shared/errors.cjs');
const { record } = require('./config.cjs');

const invalidArguments = () => new UiError('Enter MCP arguments as a JSON object.');
const limit = 2 * 1024 * 1024;
const keyOf = (server, item) => server.id + '/' + item.digest;

function describe(kind, item) {
  const name = kind === 'resource' ? item.uri : item.name;
  if (!name || name.length > 2048 || /[\p{Cc}\p{Bidi_Control}]/u.test(name)) return;
  const description = String(item.description || item.title || (kind === 'resource' ? item.name : '')).slice(0, 2048);
  const inputSchema = kind === 'tool' ? item.inputSchema : kind === 'prompt' ? {
    type: 'object', additionalProperties: false,
    properties: Object.fromEntries((item.arguments || []).map(arg => [arg.name, { type: 'string', description: arg.description }])),
    required: (item.arguments || []).filter(arg => arg.required).map(arg => arg.name),
  } : { type: 'object', additionalProperties: false };
  if (item.execution?.taskSupport === 'required') return;
  const definition = { kind, name, description, inputSchema };
  // Include all permission-relevant metadata, even if the UI shortens the description.
  const raw = JSON.stringify({ ...definition, description: item.description, title: item.title,
    outputSchema: item.outputSchema, annotations: item.annotations, execution: item.execution });
  if (raw.length > 48000) return;
  return { ...definition, digest: createHash('sha256').update(raw).digest('hex') };
}

async function discover(client, options) {
  const capabilities = client.getServerCapabilities();
  const catalog = [];
  let size = 0;
  for (const [kind, method] of [['tool', 'listTools'], ['prompt', 'listPrompts'], ['resource', 'listResources']]) {
    const field = kind + 's';
    if (!capabilities?.[field]) continue;
    const names = new Set();
    let cursor, pages = 0;
    do {
      const result = await client[method](cursor ? { cursor } : {}, options);
      for (const entry of result[field]) {
        const item = describe(kind, entry);
        if (!item) continue;
        size += JSON.stringify(item).length;
        if (names.has(item.name) || catalog.length >= 1000 || size > limit) throw new UiError('Check the MCP server catalog.');
        names.add(item.name);
        catalog.push(item);
      }
      cursor = result.nextCursor;
      if (++pages > 64) throw new UiError('Check the MCP server catalog.');
    } while (cursor);
  }
  return catalog;
}

function validateArguments(item, args) {
  if (!record(args) || JSON.stringify(args).length > 16000) throw invalidArguments();
  if (item.kind === 'resource' && Object.keys(args).length) throw invalidArguments();
  if (item.kind === 'prompt' && Object.values(args).some(value => typeof value !== 'string')) throw invalidArguments();
  const schema = item.inputSchema;
  if (Array.isArray(schema.required) && schema.required.some(key => !Object.hasOwn(args, key))) throw invalidArguments();
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties || {}, key)) {
      if (schema.additionalProperties === false && !schema.patternProperties) throw invalidArguments();
      continue;
    }
    const type = schema.properties[key]?.type;
    if (!type) continue;
    const types = Array.isArray(type) ? type : [type];
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    if (!types.includes(actual) && !(types.includes('integer') && Number.isInteger(value))) throw invalidArguments();
  }
}

async function invoke(client, item, args, signal) {
  validateArguments(item, args);
  const options = { signal, timeout: 90000 };
  let content, structured, failed;
  if (item.kind === 'resource') {
    content = (await client.readResource({ uri: item.name }, options)).contents;
  } else if (item.kind === 'prompt') {
    const result = await client.getPrompt({ name: item.name, arguments: args }, options);
    content = result.messages.map(message => message.content);
  } else {
    const result = await client.callTool({ name: item.name, arguments: args }, undefined, options);
    content = result.content;
    failed = !!result.isError;
    structured = result.structuredContent;
  }
  // No automatic URL fetches, binary data, returned roles or server instructions.
  const text = content.map(part => part.text ?? part.resource?.text ??
    (part.type === 'resource_link' ? part.uri : '[binary]')).join('\n');
  const data = structured ? JSON.stringify(structured) : text;
  return { failed: !!failed, data: data.slice(0, 16000), truncated: data.length > 16000 };
}

async function openServer(server, secret, signal) {
  // Loading the SDK and launching a process are both deferred until an explicit request.
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
  const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const client = new Client({ name: APP_ID, version: APP_VERSION }, { capabilities: {} });
  const discovery = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
  let connecting = true;
  const transport = server.transport === 'stdio'
    ? new StdioClientTransport({ command: server.command, args: server.args, env: secret, stderr: 'ignore', maxBufferSize: limit })
    : new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: secret ? { headers: { Authorization: 'Bearer ' + secret } } : {},
      fetch: async (url, init) => {
        if (new URL(url).href !== server.url) throw new Error('Unexpected MCP destination');
        const signals = [signal, init.signal].filter(Boolean);
        if (init.method === 'DELETE') signals.push(AbortSignal.timeout(1500));
        else if (init.method === 'POST') signals.push(connecting ? discovery : AbortSignal.timeout(90000));
        const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.any(signals) });
        if (!response.body) return response;
        // Bound decoded JSON as well as streamed events before the SDK buffers them.
        let bytes = 0;
        const body = response.body.pipeThrough(new TransformStream({
          transform(chunk, controller) {
            bytes += chunk.byteLength;
            if (bytes > limit) throw new Error('MCP response too large');
            controller.enqueue(chunk);
          },
        }));
        return new Response(body, { status: response.status, headers: response.headers });
      },
    });
  let closing;
  const close = () => closing ??= (async () => {
    signal.removeEventListener('abort', close);
    if (!signal.aborted && transport.sessionId) await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  })();
  signal.throwIfAborted();
  signal.addEventListener('abort', close, { once: true });
  try {
    const options = { signal: discovery, timeout: 20000 };
    await client.connect(transport, options);
    const catalog = await discover(client, options);
    connecting = false;
    return { catalog, close, call: (item, args) => invoke(client, item, args, signal) };
  } catch (error) {
    await close();
    if (error instanceof UiError) throw error;
    throw new UiError('Could not connect to the MCP server. Check its address and credentials.');
  }
}

module.exports = { openServer, keyOf, validateArguments };
