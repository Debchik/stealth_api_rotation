const path = require('node:path');
const { findProvider, isDirectProvider } = require('../providers/catalog.cjs');
const { parseBaseURL, normalizeBaseURL } = require('../providers/direct-client.cjs');

class ApiConnections {
  #saved = {};
  #sessionKeys = new Map();
  #writes = Promise.resolve();
  #readFailed = false;

  constructor(directory, fs, safeStorage, platform) {
    this.file = path.join(directory, 'api-connections.json');
    this.fs = fs;
    this.safeStorage = safeStorage;
    this.platform = platform;
  }

  async load() {
    this.#readFailed = true;
    try {
      const saved = JSON.parse(await this.fs.readFile(this.file, 'utf8'));
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('Could not load API connection settings.');
      this.#saved = saved;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.#saved = {};
    }
    this.#readFailed = false;
  }

  #publicSettings(provider, slot) {
    const saved = this.#saved[slot];
    const definition = findProvider(provider);
    return {
      baseURL: (definition.editableURL && saved?.baseURL) || definition.baseURL,
      manualModel: saved?.manualModel || '',
      hasKey: this.#sessionKeys.has(slot) || Boolean(saved?.encryptedKey),
      sessionOnly: this.#sessionKeys.has(slot),
    };
  }

  settings(provider) {
    const active = this.#publicSettings(provider, provider);
    const draft = 'draft:' + provider;
    if (this.#saved[draft]) active.draft = this.#publicSettings(provider, draft);
    return active;
  }

  isConfigured(provider) {
    const definition = findProvider(provider);
    const { baseURL, hasKey } = this.settings(provider);
    return Boolean(baseURL && (definition.requiresKey ? hasKey : this.#saved[provider] || hasKey));
  }

  async #canSaveKey() {
    if (this.platform === 'linux' && ['basic_text', 'unknown'].includes(this.safeStorage?.getSelectedStorageBackend())) return false;
    return Boolean(await this.safeStorage?.isAsyncEncryptionAvailable());
  }

  async credentials(provider) {
    const { baseURL, manualModel } = this.settings(provider);
    // Older settings may predate the warning. Check before unlocking any saved key.
    const approvedHTTP = this.#saved[provider]?.approvedHTTP;
    if (baseURL) normalizeBaseURL(baseURL, approvedHTTP);
    const encrypted = this.#saved[provider]?.encryptedKey;
    let apiKey = this.#sessionKeys.get(provider);
    if (!apiKey && encrypted) {
      try {
        if (!await this.#canSaveKey()) throw new Error();
        const { result, isTemporarilyUnavailable } = await this.safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'));
        if (isTemporarilyUnavailable || !result) throw new Error();
        const saved = JSON.parse(result);
        if (saved.baseURL !== baseURL || typeof saved.apiKey !== 'string' || !saved.apiKey) throw new Error();
        apiKey = saved.apiKey;
      } catch { throw new Error('Could not read the saved API key. Enter it again in connection settings.'); }
    }
    return { baseURL, manualModel, apiKey, approvedHTTP };
  }

  // All providers share one file. Serialize read-modify-write, including key
  // encryption, so a late draft cannot resurrect a removed key or lose edits.
  configure(provider, fields, confirmLocalHTTP, draft = false) {
    const pending = this.#writes.then(() => this.#configure(provider, fields, confirmLocalHTTP, draft));
    this.#writes = pending.catch(() => {});
    return pending;
  }

  async #configure(provider, { baseURL, manualModel, apiKey, removeKey } = {}, confirmLocalHTTP, draft) {
    // Typing in the form must not replace an unreadable credentials file.
    if (this.#readFailed) throw new Error('Could not load API connection settings.');
    if (!isDirectProvider(provider)) throw new Error('Choose an API provider.');
    if ((baseURL !== undefined && typeof baseURL !== 'string') || (manualModel !== undefined && typeof manualModel !== 'string')
      || (apiKey !== undefined && typeof apiKey !== 'string') || /[\r\n]/.test(apiKey || '')) {
      throw new Error('Enter a valid API address, model ID and key.');
    }
    const definition = findProvider(provider);
    // Keep edits separate from credentials used by chat and startup reconnects.
    const draftSlot = 'draft:' + provider;
    const target = draft ? draftSlot : provider;
    const active = this.settings(provider);
    const previous = removeKey ? active : active.draft || active;
    let source = previous === active ? provider : draftSlot;
    const address = definition.editableURL && baseURL !== undefined ? baseURL.trim() || definition.baseURL : previous.baseURL;
    // Users must still be able to remove a key saved against a legacy address.
    const next = { baseURL: previous.baseURL, manualModel: previous.manualModel };
    if (!removeKey) {
      const parsed = address ? parseBaseURL(address) : { baseURL: '' };
      next.baseURL = parsed.baseURL;
      next.manualModel = manualModel?.trim() ?? previous.manualModel;
      if (!next.baseURL && (!draft || apiKey?.trim())) throw new Error('Enter the API address in connection settings.');
      if (next.baseURL !== previous.baseURL && next.baseURL === active.baseURL) source = provider;
      if (parsed.localHTTP) {
        // Only a main-process dialog may approve a new destination, never the IPC payload.
        const saved = this.#saved[source];
        if (next.baseURL === saved?.approvedHTTP && next.baseURL === saved.baseURL) {
          next.approvedHTTP = next.baseURL;
        } else if (!draft || apiKey?.trim()) {
          if (!confirmLocalHTTP) throw new Error('Use HTTPS or choose Connect in settings to confirm local HTTP.');
          if (await confirmLocalHTTP(next.baseURL) !== true) return false;
          next.approvedHTTP = next.baseURL;
        }
      }
    }
    let sessionKey;
    if (!removeKey && next.baseURL === this.#saved[source]?.baseURL) {
      next.encryptedKey = this.#saved[source]?.encryptedKey;
      sessionKey = this.#sessionKeys.get(source);
    }
    const newKey = apiKey?.trim();
    if (newKey && !removeKey) {
      try {
        const secret = JSON.stringify({ baseURL: next.baseURL, apiKey: newKey });
        next.encryptedKey = await this.#canSaveKey() ? (await this.safeStorage.encryptStringAsync(secret)).toString('base64') : undefined;
      } catch { throw new Error('Could not save the API key in the system credential store.'); }
      sessionKey = next.encryptedKey ? undefined : newKey;
    }
    const saved = { ...this.#saved, [target]: next };
    if (removeKey && saved[draftSlot]) {
      const { baseURL, manualModel } = saved[draftSlot];
      saved[draftSlot] = { baseURL, manualModel };
    } else if (!draft) delete saved[draftSlot];
    const temporary = this.file + '.tmp';
    try {
      await this.fs.writeFile(temporary, JSON.stringify(saved), { mode: 0o600 });
      await this.fs.rename(temporary, this.file);
    } catch { throw new Error('Could not save connection settings.'); }
    this.#saved = saved;
    if (!draft) this.#sessionKeys.delete(draftSlot);
    if (sessionKey) this.#sessionKeys.set(target, sessionKey);
    else this.#sessionKeys.delete(target);
    return true;
  }
}

module.exports = { ApiConnections };
