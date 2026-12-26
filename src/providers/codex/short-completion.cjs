const { EventEmitter, once } = require('node:events');
const { codexImageInput } = require('../image-attachment.cjs');

async function openThread(rpc, { cwd, threadConfig }, { instructions, baseInstructions, model }) {
  return rpc.request('thread/start', {
    ephemeral: true, model, cwd, approvalPolicy: 'never', sandbox: 'read-only',
    config: { ...threadConfig, web_search: 'disabled',
      features: { ...threadConfig?.features, shell_tool: false, unified_exec: false, multi_agent: false } },
    baseInstructions,
    developerInstructions: instructions,
  }, 3500);
}

function release(rpc, threadId) {
  if (!rpc.closed) void rpc.request('thread/unsubscribe', { threadId }, 3000).catch(() => {});
}

// Overlap local thread creation with speech recognition. No audio, text or
// model turn is submitted during preparation, and threads are single-use.
function prepareShortCompletion(rpc, config, options) {
  if (!rpc || rpc.closed) return;
  const pending = openThread(rpc, config, options).catch(() => undefined);
  let available = true;
  const timer = setTimeout(discard, 6000);
  timer.unref();
  function discard() {
    if (!available) return;
    available = false;
    clearTimeout(timer);
    void pending.then(result => { if (result) release(rpc, result.thread.id); });
  }
  function take(active, request) {
    if (!available) return;
    if (active !== rpc || ['model', 'instructions', 'baseInstructions'].some(key => options[key] !== request[key])) {
      discard();
      return;
    }
    available = false;
    clearTimeout(timer);
    return pending;
  }
  return { take, discard };
}

async function runShortCompletion(rpc, config, request) {
  const { text, images = [], effort, signal, maxOutput, onDelta, prepared } = request;
  if (!rpc || rpc.closed) throw new Error('Connect to Codex first.');
  signal.throwIfAborted();
  const ready = prepared && await prepared.take(rpc, request);
  if (!ready) signal.throwIfAborted();
  const { thread } = ready || await openThread(rpc, config, request);
  const events = new EventEmitter();
  let turnId;
  let finished = false;
  let output = '';
  const onNotification = ({ method, params }) => {
    if (params?.threadId !== thread.id) return;
    if (method === 'turn/started') turnId = params.turn.id;
    if (method === 'item/agentMessage/delta') {
      output = (output + params.delta).slice(0, maxOutput);
      onDelta?.(params.delta);
    }
    if (method === 'item/completed' && !output && params.item?.type === 'agentMessage') {
      output = params.item.text?.slice(0, maxOutput) || '';
      if (output) onDelta?.(output);
    }
    if (method === 'turn/completed') {
      finished = true;
      events.emit('done', params.turn.status === 'completed' ? output : '');
    }
  };
  const onDisconnect = () => events.emit('done', '');
  rpc.on('notification', onNotification);
  rpc.on('disconnected', onDisconnect);
  try {
    const done = once(events, 'done', { signal });
    void done.catch(() => {});
    signal.throwIfAborted();
    const started = await rpc.request('turn/start', {
      threadId: thread.id, input: [{ type: 'text', text }, ...images.map(codexImageInput)],
      ...(effort ? { effort } : {}),
    }, 4500);
    turnId = started.turn.id;
    const [result] = await done;
    return result;
  } finally {
    rpc.off('notification', onNotification);
    rpc.off('disconnected', onDisconnect);
    if (!finished && turnId) void rpc.request('turn/interrupt', { threadId: thread.id, turnId }, 3000).catch(() => {});
    release(rpc, thread.id);
  }
}

module.exports = { runShortCompletion, prepareShortCompletion };
