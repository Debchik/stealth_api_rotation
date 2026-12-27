const { createHash, randomUUID } = require('node:crypto');
const { chatData, builtinIds, check } = require('../transfer-format.cjs');
const { translator } = require('../../shared/i18n.js');
const { canvasImageIds, identifyCanvases } = require('../../conversation/note-files.cjs');

const ui = translator('en');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const validId = id => typeof id === 'string' && /^[a-z0-9_-]{1,128}$/i.test(id);

// Project the same portable fields in both directions. Never follow local paths
// or copy drafts, project permissions, model threads or unsent attachments.
function portable(chat, local, image) {
  check(Number.isFinite(chat?.createdAt) && Array.isArray(chat.messages));
  const message = row => image ? row : ({
    ...row, images: undefined, image: undefined,
    answerVersions: row.answerVersions?.map(version => ({ ...version, images: undefined, image: undefined })),
  });
  const clean = {
    ...chat, attachments: [], draft: '', teleprompter: undefined, materialProfileId: 'global',
    modeId: builtinIds.has(chat.modeId) ? chat.modeId : 'general',
    messages: chat.messages.map(message), transcriptReplies: (chat.transcriptReplies || []).map(message),
  };
  if (!image && Array.isArray(chat.noteFiles)) clean.noteFiles = chat.noteFiles.map(file => file.format !== 'canvas' ? file :
    { ...file, shapes: file.shapes.filter(shape => shape.tool !== 'image') });
  const data = chatData(clean, image || (() => check(false)), local ? ui : undefined, !!image);
  identifyCanvases(data.noteFiles);
  const ids = data.noteFiles.filter(file => file.format === 'canvas').map(file => file.canvasId);
  check(new Set(ids).size === ids.length);
  return data;
}

function localHistory(sessions, image) {
  const values = new Map();
  for (const chat of sessions) {
    if (chat.incognito || chat.syncLocalOnly || !validId(chat.id)) continue;
    if (!chat.messages.length && !chat.transcript?.length && !chat.transcriptReplies?.length && !chat.notes && !chat.noteFiles?.length && !chat.agenda?.length) continue;
    values.set(chat.id, portable(chat, true, image));
  }
  return values;
}

function parseRemote(records, image) {
  check(Array.isArray(records) && records.length <= 50000);
  const remote = new Map();
  for (const pair of records) {
    check(Array.isArray(pair) && pair.length === 2 && validId(pair[0]) && !remote.has(pair[0]));
    remote.set(pair[0], pair[1] === null ? null : portable(pair[1], false, image));
  }
  return remote;
}

const fingerprints = rows => new Map(Array.from(rows, ([id, chat]) => [id, digest(chat)]));
function same(left, right) {
  return left.size === right.size && Array.from(left).every(([id, hash]) => right.get(id) === hash);
}

// Keep a deletion marker so a device that was offline cannot resurrect a
// deleted chat. If an edit races a deletion, preserve the edit. Two independent
// edits become two chats. No device clocks participate in conflict resolution.
function reconcile(local, records, base, activeId, image) {
  const remote = parseRemote(records, image);
  const uploads = new Map(remote);
  const changes = new Map(), preserve = new Set(), copies = new Map();
  const next = new Map();
  let deferred = false, conflicts = 0, dirty = false;
  for (const id of base.keys()) check(remote.has(id));
  for (const id of new Set([...local.keys(), ...remote.keys()])) {
    const here = local.get(id) ?? null;
    const there = remote.get(id) ?? null;
    const before = base.get(id);
    const a = digest(here), b = digest(there);
    if (a === b) {
      if (here) next.set(id, a);
      continue;
    }
    const localChanged = before ? a !== before : !!here;
    const remoteChanged = before ? b !== before : remote.has(id);
    if ((!localChanged || (remoteChanged && !here)) && activeId === id) {
      if (before) next.set(id, before);
      deferred = true;
      continue;
    }
    if (!localChanged || (remoteChanged && !here)) {
      changes.set(id, there);
      if (there) next.set(id, b);
      continue;
    }
    if (remoteChanged && there && here) {
      const copyId = digest([id, a, b]).slice(0, 32);
      if (!remote.has(copyId) && !local.has(copyId)) {
        uploads.set(copyId, there);
        changes.set(copyId, there);
        copies.set(copyId, id);
        next.set(copyId, b);
        conflicts++;
      }
    }
    // A reconnected client has no baseline to prove that a deleted chat
    // was unchanged while disconnected. Keep its copy off the server.
    if (!before && remote.has(id) && !there) {
      if (activeId === id) deferred = true;
      else { changes.set(id, null); preserve.add(id); }
      continue;
    }
    uploads.set(id, here);
    dirty = true;
    if (here) next.set(id, a);
  }
  check(uploads.size <= 50000);
  return { changes, preserve, copies, dirty, records: Array.from(uploads), next, deferred, conflicts };
}

function applyChanges(parts, { changes, preserve }, withMedia = false) {
  const state = parts.sessions.state;
  const sessions = [];
  const previous = state.sessions;
  const keep = new Set(previous.map(chat => chat.branch?.sessionId));
  const copies = new Map(), links = new Map();
  for (const chat of previous) {
    if (!changes.has(chat.id)) continue;
    check(!chat.incognito && !chat.syncLocalOnly && chat !== parts.sessions.active());
    // Older clients may omit a background when replacing a chat. Keep its
    // source file referenced locally, without undoing an explicit chat deletion.
    const incoming = changes.get(chat.id);
    const retained = new Set(canvasImageIds(incoming?.noteFiles));
    const losesCanvas = (!withMedia || incoming) && canvasImageIds(chat.noteFiles).some(id => !retained.has(id));
    // Keep device-only data and live provider bindings in a local copy. Never
    // splice remote messages into the transcript of an existing CLI thread.
    if (preserve.has(chat.id) || chat.draft || chat.attachments?.length || chat.teleprompter || chat.codexProject || chat.branch ||
        chat.providerState || chat.threadId || chat.codexTarget || chat.claudeTarget || chat.antigravityTarget ||
        chat.pendingAudio || keep.has(chat.id) || chat.materialProfileId !== 'global' ||
        (chat.modeId && !builtinIds.has(chat.modeId)) ||
        losesCanvas || (!withMedia && chat.messages.some(row => row.images?.length || row.image || row.sentDocuments?.length))) {
      copies.set(chat.id, randomUUID());
    }
  }
  for (const chat of previous) {
    const copy = copies.get(chat.id);
    if (changes.has(chat.id) && !copy) continue;
    const row = copy ? { ...chat, id: copy, syncLocalOnly: true } : chat;
    const parent = copies.get(row.branch?.sessionId);
    if (parent) {
      links.set(row, row.branch);
      row.branch = { ...row.branch, sessionId: parent };
      parts.persistence.historyStore.markChanged(row);
    }
    sessions.push(row);
  }
  for (const [id, data] of changes) {
    if (!data) continue;
    sessions.push({ ...parts.sessions.sessionRecord(data.modeId), ...data, id,
      sentTranscriptKeys: data.transcript.map(entry => entry.id) });
  }
  state.sessions = sessions.sort((a, b) => b.createdAt - a.createdAt);
  return () => {
    if (state.sessions !== sessions || !previous.includes(parts.sessions.active())) return;
    for (const [chat, link] of links) chat.branch = link;
    state.sessions = previous;
  };
}

module.exports = { digest, portable, localHistory, fingerprints, same, reconcile, applyChanges };
