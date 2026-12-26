const fs = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { serverIdentity, clientIdentity, nonce } = require('../speech/browser-microphone-auth.cjs');
const { CliError, QUESTION_LIMIT } = require('./commands.cjs');

// Reuse the native host's mutual authentication with a distinct client name
// and fresh keys for every launch. Never send a question to a stale endpoint.
const CLIENT = 'artemio-cli-v1';
const HANDSHAKE_MS = 5000;
const COMMAND_MS = 10 * 60 * 1000;
const unavailable = 'Artёmio CLI is unavailable. Run artemio-cli launch or start Artёmio with --enable-cli.';
const endpoint = dataDir => path.join(dataDir, 'artemio-cli.json');
function address(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw new CliError(unavailable);
  // A full userData path can exceed the Unix socket path limit on macOS.
  return (process.platform === 'win32' ? '\\\\.\\pipe\\' : '/tmp/') + 'artemio-cli-' + id;
}

const frame = value => JSON.stringify(value) + '\n';

// Peers alternate frames. Reject trailing data, oversized messages and
// incomplete reads. Decode UTF-8 only once the entire line has arrived.
async function receive(socket, limit = 2048) {
  const chunks = [];
  let size = 0;
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) break;
    chunks.push(chunk);
    const end = chunk.indexOf(10);
    if (end < 0) continue;
    if (end !== chunk.length - 1) break;
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  throw new Error('Invalid CLI response.');
}

async function serve(socket, identity, run) {
  const controller = new AbortController();
  socket.once('close', () => controller.abort());
  socket.setTimeout(HANDSHAKE_MS, () => socket.destroy());
  const challenge = nonce();
  socket.write(frame({ challenge }));
  const hello = await receive(socket);
  const signature = hello?.browser === CLIENT && identity.authenticate(challenge, hello);
  if (!signature) return socket.destroy();
  socket.write(frame({ signature }));
  const argv = await receive(socket, 6 * QUESTION_LIMIT + 128);
  socket.setTimeout(COMMAND_MS);
  socket.resume();
  socket.on('data', () => socket.destroy());
  try {
    const result = await run(argv, controller.signal);
    socket.end(frame({ result }));
  } catch (error) {
    socket.end(frame({ error: error instanceof CliError ? error.message : 'The command failed.' }));
  }
}

async function startServer(dataDir, run) {
  const id = nonce();
  const identity = serverIdentity();
  const clients = new Set();
  const server = net.createServer(socket => {
    clients.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => clients.delete(socket));
    serve(socket, identity, run).catch(() => socket.destroy());
  });
  server.maxConnections = 32;
  const file = endpoint(dataDir);
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    server.listen(address(id));
    await once(server, 'listening');
    if (process.platform !== 'win32') await fs.chmod(address(id), 0o600);
    await fs.writeFile(temporary, JSON.stringify({ id, ...identity.configuration }), { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, file);
  } catch (error) {
    if (server.listening) server.close();
    await fs.rm(temporary, { force: true });
    throw error;
  }
  return async () => {
    server.close();
    for (const socket of clients) socket.destroy();
    await fs.rm(file, { force: true });
  };
}

async function request(dataDir, argv) {
  let socket, sent = false;
  try {
    const config = JSON.parse(await fs.readFile(endpoint(dataDir), 'utf8'));
    const identity = clientIdentity(config, CLIENT);
    if (!identity) throw new CliError(unavailable);
    socket = net.createConnection(address(config.id));
    socket.setTimeout(HANDSHAKE_MS, () => socket.destroy());
    const hello = identity.hello((await receive(socket)).challenge);
    if (!hello) throw new CliError(unavailable);
    socket.write(frame(hello));
    if (!identity.accepts((await receive(socket)).signature)) throw new CliError(unavailable);
    sent = true;
    socket.setTimeout(COMMAND_MS);
    socket.write(frame(argv));
    const reply = await receive(socket, 64 * 1024 * 1024);
    if (typeof reply.error === 'string') throw new CliError(reply.error);
    return reply.result;
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(sent ? 'Connection lost. Check status before repeating the command.' : unavailable);
  } finally { socket?.destroy(); }
}

module.exports = { request, startServer };
