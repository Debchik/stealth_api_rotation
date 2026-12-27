const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { readJsonLines } = require('../shared/json-lines.cjs');

class AnswerPlayback extends EventEmitter {
  #playing;
  #standalone;
  #sequence = 0;
  #waiting = [];

  constructor(helper) {
    super();
    this.helper = helper;
  }

  get active() { return !!this.#playing; }

  get detachedHelperClosed() { return this.#standalone?.closed; }

  play(capture, text, device, language, onStarted) {
    const child = capture || this.#startHelper();
    this.#send(child, !capture, text, device, language, undefined, onStarted);
    this.emit('change');
  }

  enqueue(capture, text, device, language, onStarted) {
    if (!this.#playing) return this.play(capture, text, device, language, onStarted);
    this.#waiting.push({ text, device, language, id: String(++this.#sequence), onStarted });
    this.#prepare();
  }

  started(child, { id }) {
    if (child !== this.#playing?.child || id !== this.#playing.id || this.#playing.started) return;
    this.#playing.started = true;
    this.#playing.onStarted?.();
    this.#prepare();
  }

  #prepare() {
    const next = this.#waiting[0];
    if (!this.#playing?.started || !next || this.#playing.prepared) return;
    const { child, id } = this.#playing;
    this.#playing.prepared = true;
    child.stdin.write('speak:' + JSON.stringify({ ...next, prepareAfter: id }) + '\n');
  }

  #send(child, standalone, text, device, language, id = String(++this.#sequence), onStarted) {
    this.#playing = { child, id, standalone, onStarted };
    child.stdin.write(`speak:${JSON.stringify({ id, text, device, language })}\n`);
  }

  #startHelper() {
    const child = spawn(this.helper, ['--play-answers'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    child.stdin.on('error', () => {});
    child.on('error', () => {}); // The close event also covers spawn failure.
    const lines = readJsonLines(child.stdout, message => {
      if (message.type === 'voice-playing') this.started(child, message);
      if (message.type === 'voice-finished') this.finished(child, message);
    });
    const exit = Promise.withResolvers();
    const helper = { child, closed: exit.promise };
    this.#standalone = helper;
    child.once('close', () => {
      lines.close();
      if (helper === this.#standalone) this.#standalone = null;
      this.childClosed(child);
      exit.resolve();
    });
    return child;
  }

  finished(child, { id, message }) {
    if (this.#playing?.child !== child || this.#playing.id !== id) return;
    const { standalone } = this.#playing;
    if (!message && this.#waiting.length) {
      const next = this.#waiting.shift();
      this.#send(child, standalone, next.text, next.device, next.language, next.id, next.onStarted);
      return;
    }
    this.#clear();
    if (standalone) child.stdin.end();
    if (message) this.emit('problem', message);
  }

  childClosed(child) {
    if (this.#playing?.child !== child) return;
    this.#clear();
    this.emit('problem', 'Voice playback stopped unexpectedly.');
  }

  stop() {
    if (!this.#playing) return;
    const { child, standalone } = this.#playing;
    this.#clear();
    if (standalone) child.stdin.end('stop-speaking\n');
    else child.stdin.write('stop-speaking\n');
  }

  #clear() {
    this.#waiting.length = 0;
    this.#playing = null;
    this.emit('change');
  }
}

module.exports = { AnswerPlayback };
