const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { randomUUID } = require('node:crypto');
const { prompt } = require('../prompts/registry.cjs');
const { errorNotice, UiError } = require('../shared/errors.cjs');
const { AntigravityClient } = require('../providers/antigravity/client.cjs');

const { checkpoints } = require('./task-checkpoints.cjs');
const turns = 4, longTurns = 24;
const limit = task => task.saved ? longTurns : turns;
const active = task => ['queued', 'working', 'preview'].includes(task.status);

function createBackgroundTasks({ dataDir }, parts) {
  const providers = parts.providers.state;
  const tasks = new Map();
  const running = new Map(), store = checkpoints(dataDir);
  let revision = 0, closed = false;
  const save = task => task.saved ? store.save(tasks) : undefined;
  async function loadTasks() {
    for (const task of await store.load()) tasks.set(task.id, task);
    if (tasks.size) revision++;
  }
  const changed = () => {
    revision++;
    if (!parts.lifecycle.state.quitting) parts.presentation.update();
  };

  function cancel(task, pause = false) {
    if (!active(task)) return;
    task.status = pause && task.saved ? 'paused' : 'cancelled';
    if (task.status === 'cancelled') delete task.files;
    delete task.preview;
    task.controller.abort();
    task.approval?.resolve();
    if (task.saved) void save(task).catch(parts.presentation.report);
    changed();
  }

  function cancelAll() {
    for (const task of tasks.values()) cancel(task, true);
  }

  async function perform(task) {
    const { signal } = task.controller;
    const { provider, model } = task;
    // Antigravity owns a single foreground turn per client. Keep its process
    // and cancellation independent of the chat and the other short requests.
    const separate = provider === 'antigravity' && new AntigravityClient(path.join(dataDir, 'workspace', 'tasks', task.id));
    const client = separate || providers.codex;
    const work = task.work;
    try {
      if (task.saved) await save(task);
      signal.throwIfAborted();
      if (separate) await client.connect(providers.connectedAntigravityHome);
      const run = async tools => {
        for (let remaining = limit(task) - work.length; remaining > 0; remaining--) {
          signal.throwIfAborted();
          const operations = tools && remaining > 1 ? tools.operations : undefined;
          const history = work.slice();
          const request = {
            instructions: prompt(operations ? 'system/agent-tools' : 'system/background-task'), model, maxOutput: 12000,
            text: JSON.stringify({ task: task.text, files: task.files, operations, work: history, remaining, uncertain: task.uncertain }),
          };
          while (request.text.length > 160000 && history.length > 1) {
            history.shift();
            request.text = JSON.stringify({ task: task.text, files: task.files, operations, work: history, remaining, uncertain: task.uncertain });
          }
          if (request.text.length > 160000) throw new UiError('Choose fewer MCP tools for this request.');
          task.step = limit(task) - remaining + 1;
          if (parts.settings.state.preferences.previewRequests) {
            task.preview = request.instructions + '\n\n' + request.text;
            task.approval = Promise.withResolvers();
            task.status = 'preview';
            changed();
            await task.approval.promise;
            delete task.approval;
            delete task.preview;
            signal.throwIfAborted();
          }
          if ((tools && !tools.active()) || !providers.connected || providers.selectedProvider !== provider || parts.lifecycle.state.quitting) return cancel(task);
          task.status = 'working';
          changed();
          const combined = AbortSignal.any([signal, AbortSignal.timeout(task.saved ? 900000 : 180000)]);
          const output = await client.generateText({ ...request, signal: combined, incognito: true });
          combined.throwIfAborted();
          const result = output?.trim().slice(0, request.maxOutput);
          if (!result) throw new Error('Something went wrong. Try again.');
          if (tools && !tools.active()) return cancel(task);
          if (operations) {
            let proposal;
            try { proposal = JSON.parse(result.replace(/^```(?:json)?\s*|\s*```$/gi, '')); }
            catch { throw new UiError('Choose an MCP tool or specify the arguments.'); }
            if (typeof proposal?.answer === 'string' && proposal.answer.trim()) {
              task.result = proposal.answer;
              task.status = 'done';
              break;
            }
            if (task.saved) {
              const op = operations[proposal?.index];
              if (!op) throw new UiError('Choose an MCP tool or specify the arguments.');
              const call = JSON.stringify([op.server, op.name, proposal.arguments]);
              if ([task.uncertain, ...task.finishedCalls].some(previous =>
                previous && isDeepStrictEqual(JSON.parse(previous), JSON.parse(call)))) throw new UiError('Check the last MCP call before continuing.');
              task.uncertain = call;
              await save(task);
              signal.throwIfAborted();
            }
            const outcome = await tools.invoke(proposal);
            if (outcome === false) return cancel(task);
            if (!outcome) throw new UiError('Choose an MCP tool or specify the arguments.');
            if (task.uncertain) task.finishedCalls.push(task.uncertain);
            delete task.uncertain;
            task.calls.push(outcome.server + ' · ' + outcome.name);
            work.push(outcome);
            if (task.saved) await save(task);
            changed();
            continue;
          }
          const next = remaining > 1 && /^NEXT:[ \t]*([^\r\n]{1,240})\r?\n/.exec(result);
          if (!next) {
            task.result = result;
            task.status = 'done';
            break;
          }
          task.next = next[1].trim();
          work.push({ result: result.slice(next[0].length), next: task.next });
          if (task.saved) await save(task);
        }
      };
      if (task.selection) {
        if (task.sessionId !== parts.sessions.active()?.id) return cancel(task);
        const result = await parts.mcp.withOperations(parts.sessions.active(), task.selection, signal, run);
        if (result === false) cancel(task);
      } else await run();
    } catch (error) {
      if (!signal.aborted) {
        task.status = 'failed';
        task.error = errorNotice(error);
      }
    } finally {
      if (!task.saved || task.status === 'done') {
        delete task.files;
        task.work = [];
        task.finishedCalls = [];
      }
      if (task.saved) await save(task).catch(parts.presentation.report);
      if (separate) await separate.disconnect().catch(parts.presentation.report);
      changed();
    }
  }

  function runQueue() {
    if (closed || parts.lifecycle.state.quitting) return;
    for (const task of tasks.values()) {
      if (running.size >= 3 || Array.from(running.keys()).some(id => !tasks.get(id)?.parallel)) break;
      if (task.status !== 'queued' || running.has(task.id) || (!task.parallel && running.size)) continue;
      task.status = 'working';
      // Do not wait on I/O before reserving this slot.
      running.set(task.id, undefined);
      running.set(task.id, perform(task).finally(() => { running.delete(task.id); runQueue(); changed(); }));
    }
  }

  function action(input) {
    const session = parts.sessions.active();
    if (closed || !session || session.incognito || session.id !== input?.sessionId || parts.lifecycle.state.quitting) return false;
    const task = tasks.get(input.id);
    switch (input.operation) {
      case 'start': {
        const text = typeof input.text === 'string' && input.text.trim();
        if (!providers.connected || !text || text.length > 16000 || tasks.size >= 12 ||
            providers.selectedProvider !== input.provider) return false;
        const model = parts.providers.answerSettings(session).selectedModel || session.codexTarget?.model;
        if (model !== input.model) return false;
        let files;
        if (input.files !== undefined) {
          if (!Array.isArray(input.files) || input.files.length > 6) return false;
          let total = 0;
          files = input.files.map(file => {
            if (typeof file?.name !== 'string' || file.name.length > 255 || typeof file.text !== 'string' ||
                file.text.includes('\0') || (total += Buffer.byteLength(file.text)) > 64000) throw new UiError('Choose up to six text files totaling 64 KB.');
            return { name: file.name, text: file.text };
          });
        }
        const selection = input.tools !== undefined ? parts.mcp.agentSelection(input.tools, input.revision) : undefined;
        const id = randomUUID();
        tasks.set(id, { id, text, files, selection, keys: selection && [...selection.keys], calls: [], work: [], finishedCalls: [],
          parallel: input.parallel === true, saved: input.saved === true, sessionId: session.id, provider: input.provider, model, status: 'queued', controller: new AbortController() });
        runQueue();
        if (input.saved === true && !running.has(id)) void save(tasks.get(id)).catch(parts.presentation.report);
        changed();
        return true;
      }
      case 'pause':
        if (!task?.saved || !active(task)) return false;
        cancel(task, true);
        return true;
      case 'resume': {
        if (!task?.saved || !['failed', 'paused'].includes(task.status) || running.has(task.id) ||
            !providers.connected || providers.selectedProvider !== task.provider ||
            (parts.providers.answerSettings(session).selectedModel || session.codexTarget?.model) !== task.model ||
            (task.uncertain && !input.checked)) return false;
        if (task.keys) {
          if (session.id !== task.sessionId) return false;
          task.selection = parts.mcp.agentSelection(task.keys, input.revision);
        }
        task.controller = new AbortController();
        task.status = 'queued';
        delete task.error;
        runQueue();
        changed();
        return true;
      }
      case 'cancel':
        if (!task || !active(task)) return false;
        cancel(task);
        return true;
      case 'approve':
        if (task?.status !== 'preview' || task.step !== input.step) return false;
        task.approval.resolve();
        return true;
      case 'remove':
        if (!task || active(task)) return false;
        tasks.delete(task.id);
        if (task.saved) void save(task).catch(parts.presentation.report);
        changed();
        return true;
      case 'list':
        return Array.from(tasks.values(), ({ id, text, model, provider, status, step, next, result, error, preview, calls, saved, uncertain, sessionId, keys }) => ({
          saved, uncertain, turns: saved ? longTurns : turns, sameSession: !keys || session.id === sessionId,
          id, text, model, provider, status, step, next, result, preview, calls,
          error: error && parts.presentation.showMessage(error),
        }));
      default: return false;
    }
  }

  return {
    actions: { 'background-task': action }, cancelAll, loadTasks,
    cancelTools() { for (const task of tasks.values()) if (task.selection) cancel(task, true); },
    status: () => ({ revision, turns, pending: Array.from(tasks.values()).filter(active).length }),
    async close() {
      closed = true;
      for (const task of tasks.values()) cancel(task, true);
      await Promise.allSettled(running.values());
      await store.flush();
    },
  };
}

module.exports = { createBackgroundTasks };
