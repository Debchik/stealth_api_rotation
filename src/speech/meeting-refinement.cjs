const fs = require('node:fs/promises');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { majoritySpeaker } = require('./speaker-words.cjs');
const { RATE } = require('./pcm.cjs');

// Match revised clusters to the strongest existing number first. Never reuse
// one number for two clusters or edit the words, entry IDs or microphone.
function applyRefinement(entries, turns, nextSpeaker) {
  const assignments = [], votes = new Map();
  let index = 0;
  for (const entry of [...entries].sort((a, b) => a.at - b.at)) {
    if (entry.source !== 'Computer' || !(entry.duration > 0) || (entry.speaker != null && !Number.isInteger(entry.speaker))) continue;
    const end = entry.at + entry.duration;
    while (index < turns.length && turns[index].end <= entry.at) index++;
    const active = [];
    for (let i = index; i < turns.length && turns[i].start < end; i++) active.push(turns[i]);
    const cluster = majoritySpeaker(entry.at, end, active);
    if (!cluster) continue;
    assignments.push({ entry, cluster });
    if (entry.speaker) {
      const key = cluster + '/' + entry.speaker;
      if (!votes.has(key)) votes.set(key, { cluster, speaker: entry.speaker, weight: 0 });
      votes.get(key).weight += entry.duration;
    }
  }
  const numbers = new Map(), used = new Set();
  for (const { cluster, speaker } of [...votes.values()].sort((a, b) => b.weight - a.weight)) {
    if (numbers.has(cluster) || used.has(speaker)) continue;
    numbers.set(cluster, speaker);
    used.add(speaker);
  }
  for (const { cluster, entry } of assignments) {
    if (!numbers.has(cluster)) numbers.set(cluster, nextSpeaker++);
    entry.speaker = numbers.get(cluster);
  }
  return assignments.length;
}

class MeetingRefinement {
  constructor(cache, sessionId, hardwareAcceleration) {
    this.sessionId = sessionId;
    this.entries = new Set();
    this.pendingBytes = 0;
    this.worker = new Worker(path.join(__dirname, 'workers', 'refine-speakers.cjs'), {
      workerData: { cache, hardwareAcceleration },
    });
    this.worker.on('message', message => {
      if (message.error) this.close();
      else if (message.turns) this.result?.resolve(message.turns);
      else this.pendingBytes -= message.consumed;
    });
    this.worker.once('error', () => this.close());
    this.worker.once('exit', () => this.close());
    this.worker.unref();
  }

  async capture(file, at) {
    if (this.closed) return;
    try {
      const bytes = await fs.readFile(file);
      if (this.closed) return;
      this.pendingBytes += bytes.length;
      // Do not let a slow download or stalled backend queue an entire meeting.
      if (this.pendingBytes > 180 * RATE * 2) return void this.close();
      this.worker.postMessage({ bytes, at });
    } catch { this.close(); }
  }

  async finish(nextSpeaker) {
    try {
      if (this.closed) return false;
      if (!this.entries.size) return true;
      this.result = Promise.withResolvers();
      this.timeout = setTimeout(() => this.close(), 120000);
      this.worker.postMessage({ finish: true });
      const turns = await this.result.promise;
      return !!turns && applyRefinement(this.entries, turns, nextSpeaker) > 0;
    } finally { this.close(); }
  }

  close() {
    if (this.closed) return this.termination;
    this.closed = true;
    clearTimeout(this.timeout);
    this.result?.resolve(null);
    this.entries.clear();
    this.termination = this.worker.terminate();
    return this.termination;
  }
}

module.exports = { MeetingRefinement, applyRefinement };
