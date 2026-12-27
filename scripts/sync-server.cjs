// One encrypted history per instance. Run behind an HTTPS reverse proxy for remote access.
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID, timingSafeEqual } = require('node:crypto');
const MAX_BYTES = 64 * 1024 * 1024;

function syncServer(file, token) {
  if (typeof token !== 'string' || !/^[\x21-\x7e]{24,4096}$/.test(token)) throw new Error('Set ARTEMIO_SYNC_TOKEN to a random token with at least 24 characters.');
  const expected = Buffer.from('Bearer ' + token);
  const etag = bytes => '"' + createHash('sha256').update(bytes).digest('hex') + '"';
  let queue = Promise.resolve();
  async function handle(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    const end = (status, data) => response.writeHead(status).end(data);
    if (request.url !== '/sync') return end(404);
    const auth = Buffer.from(request.headers.authorization || '');
    if (expected.length !== auth.length || !timingSafeEqual(auth, expected)) return end(401);
    if (!['GET', 'PUT'].includes(request.method)) return end(405);
    const writing = request.method === 'PUT';
    const chunks = [];
    if (writing) {
      if (request.headers['content-type'] !== 'application/octet-stream') return end(415);
      let length = 0;
      for await (const chunk of request) {
        if ((length += chunk.length) > MAX_BYTES) return end(413);
        chunks.push(chunk);
      }
      if (!length) return end(400);
    }
    // Serialize the condition check and atomic replacement for all writers.
    async function commit() {
      const current = await fs.readFile(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
      const tag = current && etag(current);
      if (!writing) {
        if (!current) return end(204);
        response.setHeader('ETag', tag);
        if (request.headers['if-none-match'] === tag) return end(304);
        response.setHeader('Content-Type', 'application/octet-stream');
        return end(200, current);
      }
      if (tag ? request.headers['if-match'] !== tag : request.headers['if-none-match'] !== '*') return end(412);
      const bytes = Buffer.concat(chunks);
      const temporary = file + '.' + randomUUID();
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      try {
        await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
        await fs.rename(temporary, file);
      } finally { await fs.rm(temporary, { force: true }); }
      response.setHeader('ETag', etag(bytes));
      return end(204);
    }
    const result = queue.then(commit);
    queue = result.catch(() => {});
    await result;
  }
  return http.createServer({ requestTimeout: 45000, headersTimeout: 10000 }, (req, res) => {
    void handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500).end(); });
  });
}

if (require.main === module) {
  const file = path.resolve(process.env.ARTEMIO_SYNC_FILE || path.join(require('node:os').homedir(), '.artemio-sync', 'history.enc'));
  syncServer(file, process.env.ARTEMIO_SYNC_TOKEN).listen(Number(process.env.PORT || 8790),
    process.env.ARTEMIO_SYNC_HOST || '127.0.0.1', () => console.log('Artёmio sync server ready at /sync'));
}
module.exports = { syncServer };
