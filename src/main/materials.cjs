const { dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const { textMessage } = require('../shared/i18n.js');
const { errorNotice } = require('../shared/errors.cjs');
const { KnowledgeBase, GLOBAL_MATERIAL_PROFILE, MEMORY_LIMIT } = require('../knowledge/library.cjs');
const { memoryKey, memoryKeys, extractMemories } = require('../knowledge/profile-memory.cjs');
const { LinkedSources } = require('../knowledge/linked-sources.cjs');
const { inspect } = require('../knowledge/folders.cjs');
const { saveMeeting, selectedMeetingFolder, defaultMeetingFolder } = require('./obsidian-meetings.cjs');

const { compileVocabulary, prepareVocabulary } = require('../speech/vocabulary.cjs');
const { SemanticIndex } = require('../knowledge/semantic-index.cjs');

function createMaterials(environment, parts) {
  const { dataDir } = environment;
  const answersState = parts.answers.state;
  const lifecycleState = parts.lifecycle.state;
  const presentationState = parts.presentation.state;
  const materialsState = parts.materials.state;
  const sessionsState = parts.sessions.state;
  const settingsState = parts.settings.state;

  Object.assign(materialsState, {
    semanticIndex: undefined,
    contextItems: [],
    materialProfiles: [],
    memoryPolicies: [],
    deletingMaterialProfile: false,
    importingKnowledgeProfileId: undefined,
    knowledgeImport: undefined,
    pendingKnowledgeRemovals: new Set(),
  });

  const knowledgeBase = new KnowledgeBase(path.join(dataDir, 'knowledge'));
  const links = new LinkedSources({
    dataDir, library: knowledgeBase,
    extract: file => parts.attachments.extractDocument(file, { forKnowledgeBase: true }),
    invalidate: id => materialsState.semanticIndex?.remove(id),
  });
  const knowledgeRemovalError = 'Could not remove some knowledge base files. Artёmio will retry when you reopen it.';

  const materialProfileExists = id => id === GLOBAL_MATERIAL_PROFILE || materialsState.materialProfiles.some(profile => profile.id === id);

  const materialProfileOf = item => item.profileId ?? GLOBAL_MATERIAL_PROFILE;

  const contextForProfile = id => materialsState.contextItems.filter(item => materialProfileOf(item) === id);

  const enabledContext = (session = parts.sessions.active()) => contextForProfile(activeMaterialProfileId(session)).filter(item => item.enabled);

  const answerContext = (session = parts.sessions.active()) => settingsState.preferences.systemContext ? enabledContext(session) : [];

  function activeMaterialProfileId(session = parts.sessions.active()) {
    const id = session?.materialProfileId;
    return materialProfileExists(id) ? id : GLOBAL_MATERIAL_PROFILE;
  }

  function requireMaterialProfile(id = activeMaterialProfileId()) {
    if (!materialProfileExists(id)) throw new Error('Materials profile not found.');
    return id;
  }

  let compiled;
  function vocabularyFor(session) {
    if (!session) return;
    const id = activeMaterialProfileId(session);
    const source = id === GLOBAL_MATERIAL_PROFILE ? settingsState.preferences.globalVocabulary
      : materialsState.materialProfiles.find(profile => profile.id === id)?.vocabulary;
    if (!source) return;
    if (compiled?.source !== source) {
      try { compiled = { source, ...prepareVocabulary(source) }; }
      catch { return; } // A malformed imported dictionary must never stop audio capture.
    }
    return compiled;
  }

  function correctSpeech(session, text) {
    return vocabularyFor(session)?.apply(text) ?? text;
  }

  function displayMaterialProfiles() {
    const profiles = [{ id: GLOBAL_MATERIAL_PROFILE, name: parts.presentation.ui('Global'), builtIn: true }, ...materialsState.materialProfiles];
    return profiles.map(profile => {
      const vaults = profileVaults(profile.id).map(source => ({
        id: source.key, name: source.label, paused: !!source.paused, saveMeetings: savesMeetings(source),
        ...(savesMeetings(source) && {
          notesFolder: source.meetingOutput.notes?.relative ?? defaultMeetingFolder,
          customNotesFolder: !!source.meetingOutput.notes,
          tasksFolder: source.meetingOutput.tasks?.relative,
          individualTasks: source.meetingOutput.individualTasks === true,
        }),
      }));
      return { ...profile, ...(memoryPolicy(profile.id)?.automatic && { automaticMemory: true }),
        ...(vaults.length && { obsidianVaults: vaults }) };
    });
  }

  const profileVaults = id => links.sources.filter(source => source.obsidian && source.folder && source.profileId === id);
  const savesMeetings = source => !source.paused && !!source.identity &&
    source.meetingOutput?.identity === source.identity && source.meetingOutput.enabled !== false;

  function setMeetingVault({ profileId, vaultId }) {
    if (!profileId || typeof vaultId !== 'string') throw new Error('Invalid search selection.');
    return changeKnowledge(profileId, async () => {
      const vaults = profileVaults(profileId);
      const target = vaults.find(source => source.key === vaultId);
      if (vaultId && (!target || target.paused || !target.identity ||
        (await inspect(target.path, true)).identity !== target.identity)) throw new Error('The folder could not be found.');
      const previous = vaults.map(source => source.meetingOutput);
      for (const source of vaults) {
        const output = source.meetingOutput?.identity === source.identity ? source.meetingOutput : undefined;
        if (source === target) source.meetingOutput = { ...output, identity: source.identity, enabled:true };
        else if (output?.notes || output?.tasks || output?.individualTasks) source.meetingOutput = { ...output, enabled:false };
        else delete source.meetingOutput;
      }
      try { await links.save(); }
      catch (error) {
        vaults.forEach((source, i) => { source.meetingOutput = previous[i]; });
        throw error;
      }
    }, false);
  }

  function changeMeetingOutput({ profileId, vaultId }, update) {
    if (!profileId || !vaultId) throw new Error('Invalid search selection.');
    return changeKnowledge(profileId, async () => {
      const source = profileVaults(profileId).find(item => item.key === vaultId && savesMeetings(item));
      if (!source || (await inspect(source.path, true)).identity !== source.identity) {
        throw new Error('The folder could not be found.');
      }
      const previous = source.meetingOutput;
      const output = await update({ ...previous }, source.path);
      if (!output || lifecycleState.quitting) return;
      if ((await inspect(source.path, true)).identity !== source.identity) throw new Error('The folder could not be found.');
      // Replacing the grant also cancels pending saves for the old destinations.
      source.meetingOutput = output;
      try { await links.save(); }
      catch (error) {
        source.meetingOutput = previous;
        throw error;
      }
    }, false);
  }

  function setMeetingFolder(payload) {
    const { kind, reset = false } = payload;
    if (!['notes', 'tasks'].includes(kind) || typeof reset !== 'boolean') throw new Error('Invalid search selection.');
    return changeMeetingOutput(payload, async (output, root) => {
      if (reset) delete output[kind];
      else {
        parts.presentation.update();
        const { canceled, filePaths } = await dialog.showOpenDialog(parts.windows.dialogParent(), {
          title: parts.presentation.ui(kind === 'notes' ? 'Choose a folder for meeting notes' : 'Choose a folder for tasks'),
          defaultPath: root, properties: ['openDirectory', 'createDirectory'],
        });
        if (canceled || !filePaths.length) return;
        output[kind] = await selectedMeetingFolder(root, filePaths[0]);
      }
      return output;
    });
  }

  function setTaskNotes(payload) {
    if (typeof payload.enabled !== 'boolean') throw new Error('Invalid search selection.');
    return changeMeetingOutput(payload, output => ({ ...output, individualTasks:payload.enabled }));
  }

  let meetingWrites = Promise.resolve();
  function prepareMeetingSave(session, tasksOnly) {
    if (session.incognito || lifecycleState.quitting || parts.persistence.state.readOnly) return;
    const profileId = activeMaterialProfileId(session);
    const source = profileVaults(profileId).find(savesMeetings);
    if (!source) return;
    // Capture the grant at submission. Switching vaults or toggling the setting
    // off and back on cannot redirect an answer that is already in flight.
    const grant = source.meetingOutput;
    const current = () => links.sources.includes(source) && grant === source.meetingOutput && savesMeetings(source) &&
      materialProfileExists(profileId) && activeMaterialProfileId(session) === profileId && !session.incognito;
    return text => {
      if (!current() || session !== parts.sessions.active() || !text.trim()) return;
      const ui = parts.presentation.ui;
      const title = session.title && !session.titleFromTranscript && !session.titleKey &&
        session.title !== 'New conversation' && session.title !== session.messages[0]?.text?.slice(0, 65)
        ? session.title.replace(/[\r\n]/g, ' ').slice(0, 120) : undefined;
      const meeting = { root:source.path, output:grant, current, sessionId:session.id, profileId,
        createdAt:session.createdAt, title, notesHeading:ui('Meeting notes'), taskHeading:ui('Meeting tasks'), text, tasksOnly };
      meetingWrites = meetingWrites.then(() => saveMeeting(meeting))
        .catch(error => parts.presentation.report(error.notice ??
          'Could not save to Obsidian. Check the vault, file permissions and any changes to the meeting file.'))
        .then(() => links.schedule());
    };
  }

  const contextChars = items => items.reduce((n,c)=>n+c.text.length,0);

  // Quick Look owns a separate system panel that cannot inherit our capture
  // protection. Invalidate pending file checks as well as closing the panel.
  let previewRequest, activePreview;
  function closePreview() {
    previewRequest = undefined;
    const window = activePreview?.window;
    activePreview = undefined;
    if (window && !window.isDestroyed()) window.closeFilePreview();
  }

  async function previewMaterial({ kind, id, profileId } = {}) {
    const window = parts.windows.state.dashboard;
    const allowed = () => environment.macOS && !lifecycleState.quitting && !settingsState.preferences.contentProtection &&
      window && window === parts.windows.state.dashboard && !window.isDestroyed() && window.isVisible() && !window.isMinimized();
    if (!allowed()) throw new Error('Access was denied. Check your permissions and try again.');
    requireMaterialProfile(profileId);
    const original = () => {
      if (!id || typeof id !== 'string' || !materialProfileExists(profileId)) return;
      if (kind === 'context') {
        const item = materialsState.contextItems.find(entry => entry.id === id);
        if (item?.kind === 'file' && !item.missing && materialProfileOf(item) === profileId) return item.path;
      } else if (kind === 'knowledge') {
        const doc = knowledgeBase.documents.get(id);
        if (doc?.linked && !doc.memory && !doc.unavailable && doc.profileId === profileId) return links.originals.get(doc);
      }
    };
    const file = original();
    if (!file || !path.isAbsolute(file)) throw new Error('The file or folder could not be found.');
    const request = { window, id, profileId };
    previewRequest = request;
    const { identity } = await inspect(file);
    if (previewRequest !== request || !allowed()) return;
    if (original() !== file || (kind === 'knowledge' && knowledgeBase.documents.get(id).fileIdentity !== identity)) {
      throw new Error('The file or folder could not be found.');
    }
    window.previewFile(file);
    activePreview = request;
  }

  function memoryById(id) {
    const doc = knowledgeBase.documents.get(id);
    if (!doc?.memory) throw new Error('Memory not found.');
    return doc;
  }

  let version = 0;
  function invalidateKnowledge() {
    version++;
    parts.answers.cancelKnowledgePreview();
  }

  async function changeKnowledge(profileId, change, invalidate = true) {
    if (refreshing) await refreshing;
    requireMaterialProfile(profileId);
    if (materialsState.importingKnowledgeProfileId || materialsState.deletingMaterialProfile) {
      throw new Error('Wait for the current operation to finish.');
    }
    materialsState.importingKnowledgeProfileId = profileId;
    try {
      if (invalidate && profileId === activeMaterialProfileId()) invalidateKnowledge();
      await change();
    } finally {
      if (invalidate && profileId === activeMaterialProfileId()) invalidateKnowledge();
      materialsState.importingKnowledgeProfileId = undefined;
      parts.presentation.update();
    }
    return parts.presentation.snapshot();
  }

  const memoryPolicy = profileId => materialsState.memoryPolicies.find(entry => entry.profileId === profileId);

  // Keep the text out of history settings, renderer snapshots and profile exports.
  // A manual save of the same statement is still allowed.
  const fingerprint = (policy, key) => createHash('sha256').update(policy.salt).update(key).digest('hex');
  async function excludeFromLearning(doc) {
    const text = doc.chunks[0].text;
    if (!extractMemories(text).length) return;
    const { profileId } = doc;
    let policy = memoryPolicy(profileId);
    if (!policy) {
      policy = { profileId, automatic:false, excluded:[] };
      materialsState.memoryPolicies.push(policy);
    }
    policy.salt ??= randomUUID();
    const digest = fingerprint(policy, memoryKey(profileId, text));
    if (policy.excluded.includes(digest)) return;
    policy.excluded.push(digest);
    await parts.persistence.writeState();
  }

  async function setAutomaticMemory({ profileId, enabled }) {
    if (!profileId || typeof enabled !== 'boolean') throw new TypeError('Invalid search selection.');
    requireMaterialProfile(profileId);
    if (materialsState.deletingMaterialProfile) throw new Error('Wait for the current operation to finish.');
    const previous = memoryPolicy(profileId);
    const policy = { profileId, excluded: [], ...previous, automatic: enabled };
    const profiles = materialsState.memoryPolicies;
    materialsState.memoryPolicies = [...profiles.filter(item => item !== previous), policy];
    if (!await parts.persistence.writeState()) {
      materialsState.memoryPolicies = profiles;
      parts.persistence.save();
      throw new Error('Could not save the materials profile.');
    }
    parts.presentation.update();
    return parts.presentation.snapshot();
  }

  // Capture the user's consent at submission. A later opt-in must never
  // retroactively authorize learning from an older turn or a pending preview.
  function prepareMemory(session, input) {
    const profileId = activeMaterialProfileId(session);
    const policy = memoryPolicy(profileId);
    const submitted = version;
    const consent = () => policy?.automatic === true && policy === memoryPolicy(profileId) &&
      submitted === version && settingsState.preferences.knowledgeSearch && !parts.persistence.state.readOnly;
    const eligible = () => consent() && !session.incognito && session === parts.sessions.active() &&
      profileId === activeMaterialProfileId(session) && parts.settings.currentMode().id !== 'plain' && !lifecycleState.quitting;
    if (!eligible()) return;
    const candidates = extractMemories(input);
    if (!candidates.length) return;
    return async () => {
      if (!eligible()) return;
      // The completed turn belongs to this profile. Opening the next chat
      // while SQLite is writing must neither move the memory nor discard it.
      if (refreshing) await refreshing;
      if (!consent() || lifecycleState.quitting || materialsState.importingKnowledgeProfileId ||
          materialsState.deletingMaterialProfile || parts.transfer.isBusy()) return;
      await changeKnowledge(profileId, async () => {
        const existing = memoryKeys(knowledgeBase);
        for (const text of candidates) {
          if (!consent() || lifecycleState.quitting) break;
          const key = memoryKey(profileId, text);
          if (existing.has(key) || (policy.salt && policy.excluded.includes(fingerprint(policy, key)))) continue;
          const id = await knowledgeBase.add(text.slice(0, 80), text, profileId, { memory:true, automatic:true });
          if (!consent()) {
            await knowledgeBase.remove(id);
            break;
          }
          existing.add(key);
        }
        materialsState.semanticIndex?.refresh();
      }, false);
    };
  }

  async function saveMemory({ id, name, text, enabled, profileId, sessionId }) {
    if (sessionId && parts.sessions.active()?.incognito) return false;
    if (!profileId || (sessionId && (sessionId !== parts.sessions.active()?.id || profileId !== activeMaterialProfileId()))) {
      throw new Error('The active chat changed. Choose the profile again.');
    }
    const previous = id ? memoryById(id) : null;
    if (previous && previous.profileId !== profileId) throw new Error('Memory not found.');
    const content = (text ?? previous?.chunks[0].text ?? '').trim();
    if (!content || content.length > MEMORY_LIMIT) throw new Error('Enter a memory of up to 1,200 characters.');
    if (enabled !== undefined && typeof enabled !== 'boolean') throw new TypeError('Invalid search selection.');
    const key = memoryKey(profileId, content);
    const changed = !previous || memoryKey(profileId, previous.chunks[0].text) !== key;
    const defaultName = value => value.split('\n', 1)[0].slice(0, 80);
    const requestedName = (name ?? previous?.name)?.trim();
    const autoNamed = previous && requestedName === defaultName(previous.chunks[0].text);
    const title = requestedName && !autoNamed ? requestedName.slice(0, 80) : defaultName(content);
    let createdMemoryId;
    const snapshot = await changeKnowledge(profileId, async () => {
      if (changed && memoryKeys(knowledgeBase).has(key)) throw new Error('This memory already exists in this profile.');
      if (previous) {
        if (changed) await excludeFromLearning(previous);
        await knowledgeBase.updateMemory(id, title, content, enabled ?? previous.enabled);
        await materialsState.semanticIndex?.remove(id);
      } else {
        createdMemoryId = await knowledgeBase.add(title, content, profileId, { memory: true, enabled });
      }
      materialsState.semanticIndex?.refresh();
    });
    return createdMemoryId ? { ...snapshot, createdMemoryId } : snapshot;
  }

  let refreshing;
  function refreshKnowledge() {
    if (refreshing) {
      links.schedule();
      return refreshing;
    }
    if (lifecycleState.quitting || !links.sources.length) return;
    if (materialsState.importingKnowledgeProfileId || materialsState.deletingMaterialProfile || parts.transfer.isBusy()) {
      links.schedule(1200);
      return;
    }
    refreshing = refreshLinkedSources().catch(error => parts.presentation.report(error)).finally(() => {
      refreshing = undefined;
      materialsState.importingKnowledgeProfileId = undefined;
      parts.presentation.update();
    });
    return refreshing;
  }

  async function refreshLinkedSources() {
    const stopped = () => lifecycleState.quitting;
    for (const source of links.sources) {
      if (stopped()) break;
      if (!materialProfileExists(source.profileId) || source.paused) continue;
      materialsState.importingKnowledgeProfileId = source.profileId;
      try {
        await links.sync(source, { stopped, failed() {} });
      } catch (error) {
        for (const doc of links.documents(source)) knowledgeBase.setUnavailable(doc, true);
        if (error.code === 'ENOSPC' || error.code === 'EDQUOT') throw error;
      }
    }
    await links.save();
    if (links.changed) {
      links.changed = false;
      materialsState.semanticIndex?.refresh();
    }
  }

  async function importKnowledgeDocuments(profileId, { folder = false, obsidian = false, reconnectId } = {}) {
    if (refreshing) await refreshing;
    requireMaterialProfile(profileId);
    if (materialsState.importingKnowledgeProfileId || materialsState.deletingMaterialProfile) return;
    materialsState.importingKnowledgeProfileId = profileId;
    parts.presentation.update();
    try {
      const { canceled, filePaths } = folder || reconnectId
        ? await dialog.showOpenDialog(parts.windows.dialogParent(), {
          title: parts.presentation.ui(obsidian ? 'Choose an Obsidian vault or subfolder'
            : folder ? 'Choose a folder for the knowledge base' : 'Choose the original file'),
          properties: [folder ? 'openDirectory' : 'openFile'],
        })
        : await parts.windows.chooseFiles('Choose documents to import');
      if (canceled || !filePaths.length || lifecycleState.quitting) return;
      const progress = { processed: 0, total: folder ? null : filePaths.length, stopping: false };
      materialsState.knowledgeImport = progress;
      parts.presentation.update();
      const failures = [];
      let skipped = 0;
      const failed = (name, error) => {
        if (++skipped <= 5) failures.push(textMessage('Could not import “{name}”. {reason}', {
          name, reason: errorNotice(error, 'Could not read the file. Check that it is readable and try again.'),
        }));
      };
      const stopped = () => progress.stopping || lifecycleState.quitting;
      let nextUpdate = 0;
      const advance = () => {
        if (Date.now() >= nextUpdate) {
          parts.presentation.update();
          nextUpdate = Date.now() + 200;
        }
      };
      for (const file of filePaths) {
        if (stopped()) break;
        try {
          const source = await links.select(file, profileId, { folder, obsidian, reconnectId });
          await links.sync(source, { manual: true, stopped, failed, progress, advance });
          if (stopped()) {
            source.paused = true;
            delete source.meetingOutput;
            if (source.obsidian) for (const doc of links.documents(source)) knowledgeBase.setUnavailable(doc, true);
          }
        } catch (error) {
          if (error.code === 'ENOSPC' || error.code === 'EDQUOT') throw error;
          failed(path.basename(file), error);
        }
      }
      if (skipped > failures.length) failures.push(textMessage('Additional items skipped: {count}', { count: skipped - failures.length }));
      if (failures.length) parts.presentation.report(failures);
    } finally {
      try { await links.save(); }
      finally {
        materialsState.knowledgeImport = undefined;
        materialsState.importingKnowledgeProfileId = undefined;
        links.changed = false;
        materialsState.semanticIndex?.refresh();
        parts.presentation.update();
      }
    }
  }

  async function removeKnowledgeDocument(id) {
    await knowledgeBase.remove(id);
    if (activePreview?.id === id) closePreview();
    await materialsState.semanticIndex?.remove(id);
  }

  function changeKnowledgeFolder({ profileId, folderPath, enabled }, change) {
    if (!profileId || !folderPath) throw new Error('Knowledge base item not found.');
    return changeKnowledge(profileId, async () => {
      parts.presentation.update();
      links.changeBranch(profileId, folderPath, change === removeKnowledgeDocument ? undefined : enabled);
      for (const doc of knowledgeBase.documents.values()) {
        if (doc.profileId === profileId && (doc.folderPath === folderPath || doc.folderPath?.startsWith(folderPath + '/'))) {
          await change(doc.id);
        }
      }
      await links.save();
    });
  }

  async function finishKnowledgeRemovals() {
    const previousCount = materialsState.pendingKnowledgeRemovals.size;
    for (const id of materialsState.pendingKnowledgeRemovals) {
      try {
        await removeKnowledgeDocument(id);
        materialsState.pendingKnowledgeRemovals.delete(id);
      } catch {
        // Keep unsuccessful removals in history so startup can retry them.
      }
    }
    if (materialsState.pendingKnowledgeRemovals.size !== previousCount) {
      parts.persistence.save();
      await links.save();
    }
    return materialsState.pendingKnowledgeRemovals.size === 0;
  }

  async function deleteMaterialProfile(id) {
    if (id === GLOBAL_MATERIAL_PROFILE) throw new Error('The Global profile cannot be deleted.');
    const profile = materialsState.materialProfiles.find(item => item.id === id);
    if (!profile) throw new Error('Materials profile not found.');
    const checkProfileInUse = () => {
      if ((answersState.busy || answersState.requesting) && activeMaterialProfileId() === id) {
        throw new Error('Wait for the answer before deleting this materials profile.');
      }
      if (materialsState.importingKnowledgeProfileId === id) throw new Error('Wait for the import before deleting this materials profile.');
    };
    checkProfileInUse();
    const { response } = await dialog.showMessageBox(parts.windows.dialogParent(), {
      type: 'warning',
      message: parts.presentation.ui('Delete the profile “{name}”?', { name: profile.name }),
      detail: parts.presentation.ui('This removes the profile’s context, memories and knowledge base documents from Artёmio. Original files stay on your device. Chats using this profile will switch to Global.'),
      buttons: [parts.presentation.ui('Cancel'), parts.presentation.ui('Delete')], defaultId: 0, cancelId: 0,
    });
    if (response !== 1 || lifecycleState.quitting) return false;
    checkProfileInUse();

    const profileIndex = materialsState.materialProfiles.indexOf(profile);
    const policies = materialsState.memoryPolicies;
    materialsState.memoryPolicies = policies.filter(item => item.profileId !== id);
    const profileContext = contextForProfile(id);
    const profileSessions = sessionsState.sessions.filter(session => session.materialProfileId === id);
    const documentIds = knowledgeBase.list().filter(document => document.profileId === id).map(document => document.id);
    materialsState.materialProfiles.splice(profileIndex, 1);
    materialsState.contextItems = materialsState.contextItems.filter(item => materialProfileOf(item) !== id);
    for (const session of profileSessions) session.materialProfileId = GLOBAL_MATERIAL_PROFILE;
    for (const documentId of documentIds) materialsState.pendingKnowledgeRemovals.add(documentId);

    // Commit the profile removal before deleting the separate knowledge files.
    if (!await parts.persistence.writeState()) {
      materialsState.materialProfiles.splice(profileIndex, 0, profile);
      materialsState.memoryPolicies = policies;
      materialsState.contextItems.push(...profileContext);
      for (const session of profileSessions) session.materialProfileId = id;
      for (const documentId of documentIds) materialsState.pendingKnowledgeRemovals.delete(documentId);
      parts.persistence.save();
      throw new Error('Could not delete the materials profile.');
    }
    if (activePreview?.profileId === id) closePreview();
    if (profileVaults(id).length) {
      links.sources = links.sources.filter(source => source.profileId !== id);
      await links.save();
    }
    if (!await finishKnowledgeRemovals()) parts.presentation.report(knowledgeRemovalError);
    parts.presentation.update();
    return true;
  }

  function textFields(text) {
    return { text, chars: text.length, updatedAt: Date.now() };
  }

  function pastedText(value, emptyMessage) {
    const content = value.trim();
    if (!content) throw new Error(emptyMessage);
    if (content.length > 100_000) {
      throw new Error('Use a shorter excerpt of up to 100,000 characters.');
    }
    return content;
  }

  function publishContext() {
    parts.persistence.save();
    parts.presentation.update();
  }

  async function reloadFile(item) {
    try {
      const modified = (await fs.stat(item.path)).mtimeMs;
      item.missing = false;
      if (item.mtimeMs === modified) return;
      const { text } = await parts.attachments.extractDocument(item.path);
      Object.assign(item, textFields(text), { mtimeMs: modified });
    } catch (error) {
      // Keep the usable copy and its old timestamp so a later reload can retry.
      if (error.code === 'ENOENT') {
        item.missing = true;
        return;
      }
      const detail = errorNotice(error, 'Could not read the file. Check that it is readable and try again.');
      parts.presentation.report(textMessage('Could not reload “{name}”. {detail}', { name: item.name, detail }));
    }
  }

  async function refreshContext() {
    for (const entry of materialsState.contextItems) {
      if (entry.kind === 'file') await reloadFile(entry);
    }
    publishContext();
  }

  function editContext(change) {
    const item = materialsState.contextItems.find(entry => entry.id === change?.id);
    if (!item) throw new Error('Context item not found.');
    const { name, text, enabled } = change;
    const title = typeof name === 'string' && name.trim();
    if (title) item.name = title.slice(0, 80);
    if (item.kind === 'text' && typeof text === 'string') {
      const body = pastedText(text, 'The text cannot be empty. Remove the item if you no longer need it.');
      Object.assign(item, textFields(body));
    }
    if (typeof enabled === 'boolean') item.enabled = enabled;
  }

  function contextSummary() {
    if (parts.settings.currentMode().id === 'plain') return parts.presentation.ui('Plain mode uses no instructions or context');
    if (!settingsState.preferences.systemContext) return parts.presentation.ui('System context off');
    const names = enabledContext().map(c => c.name);
    return names.length ? parts.presentation.ui('Context: {names}',{names:names.join(', ')}).slice(0,80) : parts.presentation.ui('No context selected');
  }

  const actions = {
    'preview-material': previewMaterial,
    'test-vocabulary': ({ source, text }) => {
      if (typeof text !== 'string' || text.length > 500) return '';
      return compileVocabulary(source)(text);
    },
    'save-vocabulary': async ({ profileId, source }) => {
      requireMaterialProfile(profileId);
      compileVocabulary(source);
      const global = profileId === GLOBAL_MATERIAL_PROFILE;
      const owner = global ? settingsState.preferences : materialsState.materialProfiles.find(item => item.id === profileId);
      const key = global ? 'globalVocabulary' : 'vocabulary';
      const previous = owner[key];
      owner[key] = source.trim();
      if (!await parts.persistence.writeState()) {
        owner[key] = previous;
        parts.persistence.save();
        throw new Error('Could not save the dictionary.');
      }
      parts.presentation.update();
      return parts.presentation.snapshot();
    },
    'material-profile': async (payload) => {
      if (answersState.busy || answersState.requesting) throw new Error('Wait for the answer before switching materials profiles.');
      const session = parts.sessions.active();
      if (parts.settings.currentMode().id === 'plain') throw new Error('Available in chats that use an Artёmio mode.');
      session.materialProfileId = requireMaterialProfile(payload);
      parts.persistence.save(); parts.presentation.update(); return parts.presentation.snapshot();
    },
    'save-material-profile': async (payload) => {
      const name = String(payload?.name ?? '').trim().slice(0, 80);
      if (!name) throw new Error('Enter a profile name.');
      if (payload?.id) {
        const profile = materialsState.materialProfiles.find(item => item.id === payload.id);
        if (!profile) throw new Error('Materials profile not found.');
        profile.name = name;
        parts.persistence.save(); parts.presentation.update();
        return parts.presentation.snapshot();
      }
      const profile = { id: randomUUID(), name };
      materialsState.materialProfiles.push(profile);
      if (!await parts.persistence.writeState()) {
        materialsState.materialProfiles = materialsState.materialProfiles.filter(item => item !== profile);
        throw new Error('Could not save the materials profile.');
      }
      parts.presentation.update();
      return { ...parts.presentation.snapshot(), createdMaterialProfileId: profile.id };
    },
    'delete-material-profile': async (payload) => {
      if (refreshing) await refreshing;
      if (materialsState.deletingMaterialProfile) return null;
      materialsState.deletingMaterialProfile = true;
      try { return await deleteMaterialProfile(payload) ? parts.presentation.snapshot() : null; }
      finally { materialsState.deletingMaterialProfile = false; }
    },
    'add-context-files': async (payload) => {
      const profileId = requireMaterialProfile(payload);
      const { canceled, filePaths } = await parts.windows.chooseFiles('Choose context files');
      if (canceled) return parts.presentation.snapshot();
      const failures = [];
      for (const file of filePaths) {
        requireMaterialProfile(profileId);
        try {
          const { name, text, mtimeMs } = await parts.attachments.extractDocument(file);
          requireMaterialProfile(profileId);
          materialsState.contextItems.push({id:randomUUID(),kind:'file',profileId,name,path:file,text,chars:text.length,mtimeMs,updatedAt:Date.now(),enabled:true});
          parts.persistence.save();
          parts.presentation.update();
        } catch (error) {
          failures.push(textMessage('Could not import “{name}”. {reason}', {
            name: path.basename(file), reason: errorNotice(error, 'Could not read the file. Check that it is readable and try again.'),
          }));
        }
      }
      if (failures.length) parts.presentation.report(failures);
      return parts.presentation.snapshot();
    },
    'add-context-text': async payload => {
      const profileId = requireMaterialProfile(payload?.profileId);
      const content = pastedText(String(payload?.text || ''), 'Paste some text first.');
      const title = String(payload?.name || '').trim().slice(0, 80);
      const name = title || parts.presentation.ui('Untitled text');
      const createdContextId = randomUUID();
      materialsState.contextItems.push({
        id: createdContextId, kind: 'text', profileId, name, ...textFields(content), enabled: true,
      });
      publishContext();
      return { ...parts.presentation.snapshot(), createdContextId };
    },
    'update-context': async payload => {
      editContext(payload);
      publishContext();
      return parts.presentation.snapshot();
    },
    'context-text': async (payload) => { return materialsState.contextItems.find(c=>c.id===payload)?.text || ''; },
    'reload-context': async () => { await Promise.all([refreshContext(), refreshKnowledge()]); return parts.presentation.snapshot(); },
    'untick-all-context': async (payload) => { for(const item of contextForProfile(requireMaterialProfile(payload))) item.enabled=false; parts.persistence.save();parts.presentation.update();return parts.presentation.snapshot(); },
    'remove-context': id => {
      materialsState.contextItems = materialsState.contextItems.filter(item => item.id !== id);
      if (activePreview?.id === id) closePreview();
      publishContext();
      return parts.presentation.snapshot();
    },
    'save-memory': saveMemory,
    'automatic-memory': setAutomaticMemory,
    'memory-text': id => memoryById(id).chunks[0].text,
    'set-knowledge-enabled': ({ id, enabled, profileId }) =>
      changeKnowledge(profileId, () => knowledgeBase.setEnabled(id, enabled, profileId)),
    'add-knowledge-files': async (payload) => { await importKnowledgeDocuments(requireMaterialProfile(payload)); return parts.presentation.snapshot(); },
    'add-knowledge-folder': async (payload) => { await importKnowledgeDocuments(requireMaterialProfile(payload), { folder: true }); return parts.presentation.snapshot(); },
    'connect-obsidian': async profileId => {
      await importKnowledgeDocuments(requireMaterialProfile(profileId), { folder: true, obsidian: true });
      return parts.presentation.snapshot();
    },
    'obsidian-meeting-vault': setMeetingVault,
    'obsidian-meeting-folder': setMeetingFolder,
    'obsidian-task-notes': setTaskNotes,
    'link-knowledge-file': async ({ profileId, id }) => {
      await importKnowledgeDocuments(requireMaterialProfile(profileId), { reconnectId: id });
      return parts.presentation.snapshot();
    },
    'stop-knowledge-import': () => {
      if (materialsState.knowledgeImport) materialsState.knowledgeImport.stopping = true;
      parts.presentation.update();
    },
    'remove-knowledge-folder': payload => changeKnowledgeFolder(payload, removeKnowledgeDocument),
    'set-knowledge-folder-enabled': payload => changeKnowledgeFolder(payload,
      id => knowledgeBase.setEnabled(id, payload.enabled, payload.profileId)),
    'retry-knowledge-index': async () => { materialsState.semanticIndex?.refresh(); return parts.presentation.snapshot(); },
    'remove-knowledge-document': async (payload) => {
      const doc = knowledgeBase.documents.get(payload);
      if (!doc) return parts.presentation.snapshot();
      return changeKnowledge(doc.profileId, async () => {
        if (doc.memory) await excludeFromLearning(doc);
        await removeKnowledgeDocument(payload);
        links.exclude(doc);
        await links.save();
      });
    },
  };

  async function loadMaterials() {
    try {
      if (await knowledgeBase.load()) presentationState.problem ||= 'Some knowledge base documents could not be loaded.';
      await links.load();
    } catch {
      presentationState.problem ||= 'Could not open the knowledge base.';
    }
    materialsState.semanticIndex = new SemanticIndex({
      hardwareAcceleration: parts.settings.state.preferences.hardwareAcceleration,
      documents: knowledgeBase.documents, store: knowledgeBase.store, directory: path.join(dataDir, 'knowledge', 'semantic'), onChange: parts.presentation.update,
    });
    if (!await finishKnowledgeRemovals()) presentationState.problem ||= knowledgeRemovalError;
    materialsState.semanticIndex.refresh();
    links.start(refreshKnowledge);
  }

  function closeMaterials() {
    closePreview();
    links.close();
    materialsState.semanticIndex?.close();
    return Promise.all([meetingWrites, knowledgeBase.close()]);
  }

  return {
    loadMaterials, closeMaterials, closePreview, refreshKnowledge, correctSpeech, vocabularyFor, prepareMeetingSave,
    flushMeetingWrites: () => meetingWrites,
    enabledContext, contextChars, removeKnowledgeDocument, finishKnowledgeRemovals, refreshContext, knowledgeBase,
    displayMaterialProfiles, activeMaterialProfileId, materialProfileOf, materialProfileExists, answerContext,
    contextSummary, knowledgeRemovalError, actions, prepareMemory, invalidateKnowledge, knowledgeVersion: () => version,
  };
}

module.exports = { createMaterials };
