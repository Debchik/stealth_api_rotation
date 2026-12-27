const { randomUUID } = require('node:crypto');
const { portableMaterials, portableSettings, check } = require('../transfer-format.cjs');
const { savedWorkspaces } = require('../windows/named-workspaces.cjs');
const { compileVocabulary } = require('../../speech/vocabulary.cjs');
const { digest } = require('./merge.cjs');

// No permissions, automation, accounts, machine-specific paths or shortcuts.
const settings = ['theme', 'customThemes', 'accentColor', 'uiLocale', 'language', 'whisperLanguage',
  'replyPace', 'questionFilter', 'questionSensitivity', 'answerFontSize', 'showRequestDetails',
  'kdeBlur', 'panelOpacity', 'windowsBackdrop'];
const names = { settings: 'Appearance and language', workspaces: 'Workspaces', materials: 'Materials', attachments: 'Sent images, document text and canvas images' };

function normalize(key, value) {
  if (key === 'settings') {
    const clean = portableSettings(value);
    return Object.fromEntries(settings.filter(name => Object.hasOwn(clean, name)).map(name => [name, clean[name]]));
  }
  if (key === 'workspaces') {
    const rows = savedWorkspaces(value);
    check(Array.isArray(value) && rows.length === value.length && new Set(rows.map(v => v.name)).size === rows.length);
    return rows;
  }
  const clean = portableMaterials(value);
  compileVocabulary(clean.vocabulary);
  for (const profile of clean.profiles) {
    check(/^[a-z0-9_-]{1,128}$/i.test(profile.id));
    compileVocabulary(profile.vocabulary);
  }
  const keys = new Map(clean.documents.map(doc => [doc, digest(doc)]));
  clean.documents.sort((a, b) => keys.get(a).localeCompare(keys.get(b)));
  return clean;
}

function profileSource(parts, scopes, additions) {
  const { preferences } = parts.settings.state;
  const { knowledgeBase, state } = parts.materials;
  const source = {};
  if (scopes.settings) source.settings = normalize('settings', preferences);
  if (scopes.workspaces) source.workspaces = normalize('workspaces', preferences.workspaces || []);
  if (scopes.materials) {
    const documents = knowledgeBase.list().filter(row => !row.obsidian && !row.linked && !row.automatic &&
      !state.pendingKnowledgeRemovals.has(row.id) && !additions?.has(row.id));
    source.materials = { profiles: state.materialProfiles, context: state.contextItems, documents,
      vocabulary: preferences.globalVocabulary, revision: parts.materials.knowledgeVersion() };
  }
  return source;
}

async function captureProfile(parts, scopes) {
  const source = profileSource(parts, scopes);
  const stamp = digest(source), previous = new Map();
  if (scopes.materials) {
    const documents = [];
    for (const row of source.materials.documents) {
      const { text } = await parts.materials.knowledgeBase.read(row.id);
      documents.push({ ...row, text });
    }
    const clean = portableMaterials({ ...source.materials, documents });
    clean.documents.forEach((doc, index) => previous.set(documents[index].id, digest(doc)));
    source.materials = normalize('materials', clean);
  }
  const additions = new Set();
  return { source, previous, additions, unchanged: () => stamp === digest(profileSource(parts, scopes, additions)) };
}

function reconcileProfile({ source }, remote, before, choice) {
  const groups = { ...remote }, next = { ...before }, pending = [], incoming = {};
  let dirty = false;
  for (const [key, local] of Object.entries(source)) {
    const other = remote[key] && normalize(key, remote[key]);
    const a = digest(local), b = other && digest(other);
    if (a === b) { next[key] = a; continue; }
    if (other && b !== before[key]) {
      const remoteOnly = before[key] === a || (!before[key] && key === 'workspaces' && !local.length);
      const item = { key, local: a, remote: b };
      const decision = choice?.key === key && choice.local === a && choice.remote === b && choice.side;
      // Materials can become future model context. Never import them silently.
      if (!decision && (!remoteOnly || key === 'materials')) { pending.push(item); continue; }
      if (decision !== 'local') {
        incoming[key] = other;
        next[key] = b;
        continue;
      }
    }
    groups[key] = local;
    next[key] = a;
    dirty = true;
  }
  return { groups, incoming, next, pending, dirty };
}

// Stage new files first. Commit references together with the chat edits and only
// then clean up obsolete knowledge files, just like local profile removal.
async function stageProfile(parts, { previous, additions }, { incoming }, undo) {
  const { knowledgeBase, state } = parts.materials;
  const prefs = parts.settings.state.preferences;
  const { materials } = incoming;
  const stale = new Map(previous);
  if (materials) {
    const byHash = new Map();
    for (const [id, hash] of previous) {
      if (!byHash.has(hash)) byHash.set(hash, []);
      byHash.get(hash).push(id);
    }
    for (const doc of materials.documents) {
      const match = byHash.get(digest(doc))?.pop();
      if (match) { stale.delete(match); continue; }
      const id = await knowledgeBase.add(doc.name, doc.text, doc.profileId, doc);
      additions.add(id);
      undo.push(() => parts.materials.removeKnowledgeDocument(id));
    }
  }
  const replace = (obj, key, value) => {
    const old = obj[key];
    undo.push(() => { obj[key] = old; });
    obj[key] = value;
  };
  return () => {
    for (const [key, value] of Object.entries(incoming.settings || {})) replace(prefs, key, value);
    if (incoming.workspaces) replace(prefs, 'workspaces', incoming.workspaces);
    if (!materials) return;
    const ids = new Set(materials.profiles.map(row => row.id));
    // Keep local profiles referenced by connected sources, permissions or chats.
    const references = new Set([
      ...knowledgeBase.list().filter(doc => !stale.has(doc.id)).map(doc => doc.profileId),
      ...parts.sessions.state.sessions.map(chat => chat.materialProfileId),
      ...state.memoryPolicies.map(policy => policy.profileId),
    ]);
    const retained = state.materialProfiles.filter(row => !ids.has(row.id) && references.has(row.id));
    replace(state, 'materialProfiles', [...materials.profiles, ...retained]);
    replace(prefs, 'globalVocabulary', materials.vocabulary);
    const available = new Map();
    const contextKey = row => digest([row.name, row.profileId ?? 'global', row.text]);
    for (const existing of state.contextItems) {
      const key = contextKey(existing);
      if (!available.has(key)) available.set(key, []);
      available.get(key).push(existing);
    }
    replace(state, 'contextItems', materials.context.map(row => {
      const existing = available.get(contextKey(row))?.pop();
      return existing ? { ...existing, enabled: row.enabled } :
        { ...row, id: randomUUID(), kind: 'text', chars: row.text.length, updatedAt: Date.now() };
    }));
    replace(state, 'pendingKnowledgeRemovals', new Set([...state.pendingKnowledgeRemovals, ...stale.keys()]));
  };
}

module.exports = { names, captureProfile, reconcileProfile, stageProfile };
