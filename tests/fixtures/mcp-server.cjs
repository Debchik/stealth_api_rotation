// Minimal independent JSON-RPC peer shared by stdio and Streamable HTTP tests.
function reply({ id, method, params }, description = 'Find a record') {
  if (id === undefined) return;
  const result = (() => {
    switch (method) {
      case 'initialize': return {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {}, prompts: {}, resources: {} },
        serverInfo: { name: 'fixture', version: '1' },
      };
      case 'tools/list': return params.cursor === 'next'
        ? { tools: [{ name: 'unlisted', inputSchema: { type: 'object' } }] }
        : { tools: [{ name: 'lookup', description, inputSchema: {
          type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false,
        } }], nextCursor: 'next' };
      case 'tools/call': return { content: [{ type: 'text', text: 'record-314' }] };
      case 'resources/list': return { resources: [{ uri: 'local://fixture', name: 'Test' }] };
      case 'resources/read': return { contents: [{ uri: params.uri, text: 'resource-123' }] };
      case 'prompts/list': return { prompts: [{ name: 'review', arguments: [{ name: 'topic', required: true }] }] };
      case 'prompts/get': return { messages: [{ role: 'user', content: { type: 'text', text: 'prompt-' + params.arguments.topic } }] };
      default: throw new Error('Unexpected request ' + method);
    }
  })();
  return { jsonrpc: '2.0', id, result };
}

if (require.main === module) {
  const lines = require('node:readline').createInterface({ input: process.stdin });
  lines.on('line', line => {
    const message = JSON.parse(line);
    if (process.argv[2]) require('node:fs').appendFileSync(process.argv[2], message.method + '\n');
    const response = reply(message);
    if (response) process.stdout.write(JSON.stringify(response) + '\n');
  });
}
module.exports = reply;
