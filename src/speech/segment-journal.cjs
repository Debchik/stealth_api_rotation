const fs = require('node:fs/promises');
const path = require('node:path');
const { constants } = require('node:fs');
const { readWav } = require('./pcm.cjs');

// The capture helpers use dashed UUIDs on Mac/Linux and compact GUIDs on Windows.
const captureName = /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.wav$/i;

function valid(segment) {
  return typeof segment?.name === 'string' && captureName.test(segment.name)
    && ['Me', 'Computer'].includes(segment.source) && Number.isFinite(segment.at)
    && Number.isFinite(segment.duration) && segment.duration > 0;
}

function identity(info) {
  if (!info.isFile() || info.nlink !== 1 || info.size > 8 * 1024 * 1024) return;
  return [info.dev, info.ino, info.birthtimeMs, info.mtimeMs, info.size].join('-');
}

async function inCaptureDirectory(file, directory) {
  const parent = path.dirname(file);
  if (parent.normalize('NFC') !== directory.normalize('NFC')) return false;
  const expected = await fs.lstat(directory, { bigint: true });
  if (!expected.isDirectory()) return false;
  if (parent === directory) return true;

  // macOS can decompose ё in Artёmio. Other filesystems may treat the two
  // spellings as distinct directories, so verify their identity on disk.
  const actual = await fs.lstat(parent, { bigint: true });
  return actual.isDirectory() && actual.dev === expected.dev && actual.ino === expected.ino;
}

class SegmentJournal {
  constructor(directory, sessions, persistence) {
    this.directory = directory;
    this.sessions = sessions;
    this.persistence = persistence;
  }

  async register(segment, sessionId, duringVoicePlayback) {
    const session = this.sessions.sessions.find(s => s.id === sessionId);
    const { source, at, duration, voicedDuration, speechEndedAt } = segment;
    const entry = { name: path.basename(segment.path), source, at, duration, voicedDuration, speechEndedAt, duringVoicePlayback };
    if (valid(entry) && await inCaptureDirectory(segment.path, this.directory)) {
      entry.identity = identity(await fs.lstat(segment.path));
    }
    if (!entry.identity) throw new Error('Audio capture stopped unexpectedly.');
    if (!session || this.persistence.state.readOnly) return;
    if (!Array.isArray(session.pendingAudio)) session.pendingAudio = [];
    session.pendingAudio.push(entry);
    this.persistence.historyStore.markChanged(session);
    await this.persistence.flush();
    return () => this.finish(session, entry);
  }

  async finish(session, entry) {
    // The entire transcript batch and this flag commit together. A crash after
    // the commit but before unlinking can only repeat cleanup, never recognition.
    entry.complete = true;
    this.persistence.historyStore.markChanged(session);
    if (await this.persistence.flush()) await this.remove(session, entry);
  }

  async fileFor(entry) {
    if (!valid(entry) || !entry.identity || !(await fs.lstat(this.directory)).isDirectory()) return;
    const file = path.join(this.directory, entry.name);
    if (identity(await fs.lstat(file)) === entry.identity) return file;
  }

  async discard(sessions) {
    let problem;
    for (const session of sessions) {
      if (!Array.isArray(session.pendingAudio)) continue;
      for (const entry of session.pendingAudio) {
        try { await this.unlink(entry); }
        catch (error) { problem ??= error; }
      }
    }
    if (problem) throw problem;
  }

  async unlink(entry) {
    try {
      const file = await this.fileFor(entry);
      if (file) await fs.unlink(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  async remove(session, entry) {
    try { await this.unlink(entry); }
    catch { return; } // Locked files can be cleaned up on the next launch.
    this.forget(session, entry);
  }

  forget(session, entry) {
    session.pendingAudio = session.pendingAudio.filter(item => item !== entry);
    if (!session.pendingAudio.length) delete session.pendingAudio;
    this.persistence.historyStore.markChanged(session);
    this.persistence.save();
  }

  async recover(recognize) {
    const queue = this.sessions.sessions.flatMap(session =>
      Array.isArray(session.pendingAudio) ? session.pendingAudio.map(entry => ({ session, entry })) : []);
    for (const { session, entry } of queue) {
      if (!this.sessions.sessions.includes(session)) continue;
      if (entry?.complete === true) {
        await this.remove(session, entry);
        continue;
      }
      let wav;
      try {
        const file = await this.fileFor(entry);
        if (!file) {
          this.forget(session, entry);
          continue;
        }
        const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          if (identity(await handle.stat()) !== entry.identity) continue;
          wav = await handle.readFile();
        }
        finally { await handle.close(); }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        this.forget(session, entry);
        continue;
      }
      try { if (!readWav(wav).length) continue; }
      catch { continue; }
      await recognize(wav, session.id, entry);
      await this.finish(session, entry);
    }
  }
}

module.exports = { SegmentJournal };
