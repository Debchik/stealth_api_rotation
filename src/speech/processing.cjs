const path = require('node:path');
const { Worker } = require('node:worker_threads');

class AudioProcessing {
  constructor(cache, setStatus, engine = 'community-1', fluidHelper, hardwareAcceleration) {
    this.engine = engine;
    this.worker = new Worker(path.join(__dirname, 'workers', 'process-audio.cjs'), {
      workerData: { cache, engine, fluidHelper, hardwareAcceleration },
    });
    this.setStatus = setStatus;
    this.requests = new Map();
    this.sequence = 0;
    this.worker.on('message', message => {
      if (this.closed) return;
      if (message.provider) this.provider = message.provider;
      if (message.type === 'diarization-ready') {
        this.diarizationReady = true;
        if (this.diarization) this.setStatus('Speaker labels are ready.');
      } else if (message.type === 'diarization-error') {
        this.diarizationReady = false;
        if (this.diarization) this.setStatus(this.preparing ? 'Could not load the speaker model. Start recording to retry.'
          : 'Speaker labeling unavailable. Recording continues.');
      } else {
        this.requests.get(message.id)?.(message.error ? null : message);
      }
    });
    this.worker.on('error', () => this.failed());
    this.worker.on('exit', () => this.failed());
    this.worker.unref();
  }

  prepare() {
    this.preparing = this.diarization = true;
    this.setStatus(this.diarizationReady ? 'Speaker labels are ready.' : 'Preparing local speaker labels…');
    this.worker.postMessage({ type: 'prepare' });
  }

  start({ diarization, speaker, sessionId }) {
    this.preparing = false;
    this.diarization = diarization;
    if (diarization) this.setStatus(this.diarizationReady ? 'Speaker labels are ready.' : 'Preparing local speaker labels…');
    this.worker.postMessage({ type: 'setup', diarization, speaker, sessionId });
  }

  reference({ at, pcm }) {
    if (!this.closed) this.worker.postMessage({ type: 'reference', at, pcm });
  }

  process(type, file, at, wordAligned = false) {
    if (this.closed || (type === 'diarization' && !this.diarizationReady)) return null;
    const id = ++this.sequence;
    return new Promise(resolve => {
      const finish = result => {
        this.requests.delete(id);
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        this.failed();
        this.close();
      }, 12000);
      this.requests.set(id, finish);
      this.worker.postMessage({ type, id, file, at, wordAligned });
    });
  }

  failed() {
    if (this.closed) return;
    this.closed = true;
    for (const resolve of this.requests.values()) resolve(null);
    this.setStatus('Audio processing unavailable. Recording continues.');
  }

  close() {
    this.closed = true;
    for (const resolve of this.requests.values()) resolve(null);
    return this.termination ??= this.worker.terminate();
  }
}

module.exports = { AudioProcessing };
