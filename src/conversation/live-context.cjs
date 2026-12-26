const { prompt } = require('../prompts/registry.cjs');
const { historyMessage } = require('./answer-versions.cjs');

// V3 initialItems accepts at most 128 entries and 8192 estimated tokens.
// Bound by UTF-8 bytes as well as item count, keeping the newest exchanges.
function fit(text, budget) {
  if (Buffer.byteLength(text) <= budget) return text;
  const bytes = Buffer.from(text);
  let start = bytes.length - budget + 3;
  while ((bytes[start] & 0xc0) === 0x80) start++;
  return '…' + bytes.subarray(start).toString();
}

function liveContext(messages, instructions, externalTurns = []) {
  const role = prompt('system/live');
  // Mode instructions come first, and the language rule follows any reference material.
  let context = instructions;
  if (Buffer.byteLength(context) > 7800) {
    const bytes = Buffer.from(context);
    let end = 6000;
    while ((bytes[end] & 0xc0) === 0x80) end--;
    context = bytes.subarray(0, end).toString() + '\n' + fit(context, 1700);
  }
  const setup = { role: 'developer', text: role + '\n\n' + context };
  const history = [];
  const locals = { user: new Set(), assistant: new Set() };
  let budget = 30000 - Buffer.byteLength(setup.text);
  function add(role, content, external = false) {
    const value = content?.trim();
    if (!value || (role !== 'user' && role !== 'assistant')) return;
    // Compare the original messages before fit() shortens them for Live.
    if (external && locals[role].has(value)) return;
    if (!external && externalTurns.length) locals[role].add(value);
    const text = fit(value, Math.min(budget, 8000));
    history.push({ role, text });
    budget -= Buffer.byteLength(text) + 8;
  }
  const full = () => history.length >= 127 || budget < 64;
  for (let i = messages.length - 1; i >= 0 && !full(); i--) {
    const message = historyMessage(messages, i, { keepPartialLive: true });
    if (!message) continue;
    add(message.role, message.prompt || message.text);
  }
  // Imported Codex chats also contain turns that predate the local overlay.
  for (let i = externalTurns.length - 1; i >= 0 && !full(); i--) {
    const { status, items } = externalTurns[i];
    // Older threads may omit status. Never restore a rejected turn via the remote history.
    if (!items || (status && status !== 'completed')) continue;
    for (let j = items.length - 1; j >= 0 && !full(); j--) {
      const item = items[j];
      if (!['userMessage', 'agentMessage'].includes(item.type)) continue;
      const user = item.type === 'userMessage';
      const text = user ? item.content.filter(part => part.type === 'text').map(part => part.text).join('\n') : item.text;
      add(user ? 'user' : 'assistant', text, true);
    }
  }
  return [setup, ...history.reverse()];
}

module.exports = { liveContext };
