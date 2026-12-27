const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
const { URL } = require('node:url');
const { UiError } = require('../../shared/errors.cjs');

const header = Buffer.from('artemio-history-v1\0');
const MAX_BYTES = 64 * 1024 * 1024;
const invalid = () => new UiError('Check the server address, access token and sync key.');
const failed = () => new UiError('Could not sync history. Check the connection and access token.');
const damaged = () => new UiError('Could not decrypt history. Check the sync key.');
const tooLarge = () => new UiError('The encrypted history exceeds 64 MB.');

function credentials({ url, token, key, scopes }) {
  let endpoint;
  try { endpoint = new URL(url); } catch { throw invalid(); }
  if (endpoint.href.length > 2048 || endpoint.href.includes('?') || endpoint.href.includes('#') ||
      endpoint.username || endpoint.password || (endpoint.protocol !== 'https:' &&
      !(endpoint.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname))) ||
      typeof token !== 'string' || !/^[\x21-\x7e]{24,4096}$/.test(token) ||
      typeof key !== 'string' || !/^[\w-]{43}$/.test(key) || Buffer.from(key, 'base64url').toString('base64url') !== key ||
      key === token) throw invalid();
  const selected = ['attachments', 'settings', 'materials', 'workspaces'].filter(name => scopes?.[name] === true);
  return { url: endpoint.href, token, key, scopes: Object.fromEntries(selected.map(name => [name, true])) };
}

function seal(data, key) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), nonce);
  cipher.setAAD(header);
  const plaintext = Buffer.from(JSON.stringify(data));
  if (plaintext.length + header.length + 28 > MAX_BYTES) throw tooLarge();
  return Buffer.concat([header, nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

function unseal(bytes, key) {
  if (bytes.length > MAX_BYTES) throw tooLarge();
  if (bytes.length <= header.length + 28 || !bytes.subarray(0, header.length).equals(header)) throw damaged();
  try {
    const start = header.length + 12;
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), bytes.subarray(header.length, start));
    decipher.setAAD(header);
    decipher.setAuthTag(bytes.subarray(-16));
    const text = Buffer.concat([decipher.update(bytes.subarray(start, -16)), decipher.final()]);
    return JSON.parse(text.toString('utf8'));
  } catch { throw damaged(); }
}

function remoteStore(auth, signal) {
  async function send(method, headers, body) {
    try {
      return await fetch(auth.url, {
        method, redirect: 'error', body, cache: 'no-store',
        headers: { authorization: 'Bearer ' + auth.token, ...headers },
        signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
      });
    } catch { throw failed(); }
  }
  async function read(known) {
    const res = await send('GET', known ? { 'If-None-Match': known } : {});
    if (known && res.status === 304) return { unchanged: true };
    if (res.status === 204) return { records: [] };
    const tag = res.headers.get('etag');
    if (res.status !== 200 || !/^"[a-f0-9]{64}"$/.test(tag)) {
      await res.body?.cancel();
      throw failed();
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MAX_BYTES) throw tooLarge();
      chunks.push(chunk);
    }
    return { tag, records: unseal(Buffer.concat(chunks), auth.key) };
  }
  async function write(records, previous) {
    const condition = previous ? { 'If-Match': previous } : { 'If-None-Match': '*' };
    const res = await send('PUT', { ...condition, 'Content-Type': 'application/octet-stream' }, seal(records, auth.key));
    await res.body?.cancel();
    if (res.status === 412) return false;
    const tag = res.headers.get('etag');
    if (!res.ok || !/^"[a-f0-9]{64}"$/.test(tag)) throw failed();
    return tag;
  }
  return { read, write };
}

module.exports = { credentials, seal, unseal, remoteStore, MAX_BYTES, failed };
