const { selectedAnswer } = require('./answer-versions.cjs');

function canBranchAt(session, index) {
  if (!Number.isSafeInteger(index) || index < 0) return false;
  const message = selectedAnswer(session.messages[index]);
  return !!message && !message.transcriptQuote && (message.role === 'user' ||
    (message.role === 'assistant' && (!message.state || message.state === 'completed')));
}

function branchMessages(messages, index) {
  // Freeze the displayed answers. Timings and transcript links belong to the
  // source chat, while prompts and sent images are needed to replay the prefix.
  return structuredClone(messages.slice(0, index + 1).map(message => {
    const {
      answerVersions: _versions, selectedAnswerVersion: _selected,
      responseTiming: _timing, usage: _usage, transcriptEntry: _entry, ...copy
    } = selectedAnswer(message);
    return copy;
  }));
}

// Each chat holds its own messages. A missing parent simply makes the
// remaining subtree independent, including after a partial import.
function branchFamily(sessions, current) {
  if (!current || (!current.branch && !sessions.some(s => s.branch?.sessionId === current.id))) return [];
  const byId = new Map();
  const children = new Map();
  for (const chat of sessions) {
    byId.set(chat.id, chat);
    if (!chat.branch) continue;
    const parent = chat.branch.sessionId;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(chat);
  }
  let root = current;
  const seen = new Set();
  while (root.branch && byId.has(root.branch.sessionId)) {
    if (seen.has(root.id)) return [];
    seen.add(root.id);
    root = byId.get(root.branch.sessionId);
  }
  if (!children.has(root.id)) return [];
  const family = [];
  const stack = [{ chat: root, depth: 0 }];
  while (stack.length) {
    const item = stack.pop();
    family.push(item);
    for (const chat of children.get(item.chat.id) || []) stack.push({ chat, depth: item.depth + 1 });
  }
  return family;
}

module.exports = { canBranchAt, branchMessages, branchFamily };
