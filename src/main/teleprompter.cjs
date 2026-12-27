const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { SpeechTranscription } = require('../speech/transcription.cjs');
const { writeWav, decodePcm } = require('../speech/pcm.cjs');
const { formats, slideBatches } = require('./slide-images.cjs');

const office = /\.(docx?|pptx?|xlsx?|od[tps]|rtf)$/i;
const validId = id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

// Only parse the geometry emitted by Poppler. The original document and its
// markup never run in a renderer. Coordinates are fractions of the media box.
function pageLayout(xml) {
  const pages = [];
  let text = '';
  for (const [, w, h, body] of xml.matchAll(/<page width="([\d.]+)" height="([\d.]+)"[^>]*>([\s\S]*?)<\/page>/g)) {
    if (!(+w > 0 && +h > 0) || pages.length >= 500) throw new Error('Unsupported page layout.');
    const words = [];
    for (const [, line] of body.matchAll(/<line\b[^>]*>([\s\S]*?)<\/line>/g)) {
      let first = true;
      for (const [, left, top, right, bottom, encoded] of line.matchAll(/<word xMin="([-\d.]+)" yMin="([-\d.]+)" xMax="([-\d.]+)" yMax="([-\d.]+)"[^>]*>([^<]*)<\/word>/g)) {
        const word = encoded.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, key) => entities[key]).trim();
        if (!word) continue;
        if (text) text += first ? '\n' : ' ';
        first = false;
        words.push({ start: text.length, length: word.length, x: left / w, y: top / h, w: (right - left) / w, h: (bottom - top) / h });
        text += word;
        if (text.length > 100_000) throw new Error('Document too long.');
      }
    }
    pages.push({ width: +w, height: +h, words });
  }
  if (!pages.length) throw new Error('Missing document pages.');
  return { pages, text };
}

function createTeleprompter({ dataDir, runFile, macOS, windows, captureBinary }, parts) {
  const directory = path.join(dataDir, 'teleprompter');
  const pdf = id => path.join(directory, id + '.pdf');
  const pending = new Map();
  const current = sessionId => sessionId && !parts.lifecycle.state.quitting && parts.sessions.active()?.id === sessionId;
  const remove = id => {
    if (!validId(id)) return;
    clearTimeout(pending.get(id)?.timer);
    pending.delete(id);
    return fs.rm(pdf(id), { force: true }).catch(() => {});
  };

  function program(name) {
    if (macOS) {
      const paths = ['/opt/homebrew/bin/', '/usr/local/bin/'].map(dir => dir + name);
      if (name === 'soffice') paths.unshift('/Applications/LibreOffice.app/Contents/MacOS/soffice');
      return paths.find(candidate => existsSync(candidate)) || name;
    }
    if (windows && name === 'soffice' && process.env.ProgramFiles) {
      const binary = path.join(process.env.ProgramFiles, 'LibreOffice/program/soffice.exe');
      if (existsSync(binary)) return binary;
    }
    return name;
  }

  async function layout(file) {
    const { stdout } = await runFile(program('pdftotext'), ['-bbox-layout', '-enc', 'UTF-8', file, '-'],
      { timeout: 30000, maxBuffer: 16_000_000, windowsHide: true });
    return pageLayout(stdout);
  }

  async function convert(file, temp, signal) {
    const source = path.join(temp, 'speech' + path.extname(file));
    if (file !== source) await fs.copyFile(file, source);
    const profile = path.join(temp, 'profile');
    await fs.mkdir(path.join(profile, 'user'), { recursive: true });
    // Isolate concurrent conversions from the user's office profile and disable macros.
    await fs.writeFile(path.join(profile, 'user/registrymodifications.xcu'),
      '<oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting">' +
      '<prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item></oor:items>');
    await runFile(program('soffice'), ['-env:UserInstallation=' + pathToFileURL(profile).href,
      '--headless', '--norestore', '--nologo', '--convert-to', 'pdf', '--outdir', temp, source],
    { timeout: 60000, windowsHide: true, signal });
    return path.join(temp, 'speech.pdf');
  }

  async function readSource(file, sessionId) {
    // Keep source material out of the reader's saved page snapshots. Only
    // legacy Office formats need a local conversion before text extraction.
    const slides = formats.has(path.extname(file).slice(1).toLowerCase());
    if (!/\.(ppt|doc|rtf|xls)$/i.test(file)) return parts.attachments.extractDocument(file, { slides });
    await parts.attachments.checkImportFile(file);
    const temp = await fs.mkdtemp(path.join(tmpdir(), 'artemio-speech-'));
    try {
      const source = await convert(file, temp);
      if (!current(sessionId)) return null;
      return await parts.attachments.extractDocument(source, { slides });
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Install LibreOffice or save this file as a PDF and try again.');
      throw error;
    } finally {
      await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function readDocument(file, sessionId, speechSource = false) {
    if (speechSource) return readSource(file, sessionId);
    const plain = async () => ({ text: (await parts.attachments.extractDocument(file)).text });
    // Page view keeps a PDF alongside the saved script.
    if (parts.sessions.active()?.incognito || (!office.test(file) && !/\.pdf$/i.test(file))) return plain();
    await parts.attachments.checkImportFile(file);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const temp = await fs.mkdtemp(path.join(directory, 'import-'));
    try {
      const source = office.test(file) ? await convert(file, temp) : file;
      const { text } = await layout(source);
      if (macOS && !existsSync(program('pdftoppm'))) throw new Error('Missing PDF renderer.');
      if (!current(sessionId)) return null;
      const script = text || (await plain().catch(() => null))?.text || path.basename(file);
      if (script.length > 100_000) return { text: script };
      const id = randomUUID();
      await fs.copyFile(source, pdf(id));
      await fs.chmod(pdf(id), 0o600);
      // An abandoned import (chat changed, script too long) expires on its own.
      const timer = setTimeout(() => remove(id), 120000);
      timer.unref();
      pending.set(id, { sessionId, text: script, timer });
      return { text: script, documentId: id };
    } catch {
      return { ...await plain(), notice: 'Only text is available. Page view needs Poppler and, for Office files, LibreOffice.' };
    } finally {
      await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    }
  }

  function saveDocuments(session, payload) {
    const old = session.teleprompter;
    const previous = old?.documents || [];
    const documents = [];
    let cursor = 0;
    for (const itemRef of Array.isArray(payload.documents) ? payload.documents : []) {
      const { id, start, end } = itemRef || {};
      if (!validId(id) || !Number.isInteger(start) || !Number.isInteger(end) || start < cursor || end <= start || end > payload.text.length) continue;
      const prior = previous.find(doc => doc.id === id);
      const item = pending.get(id);
      const original = prior ? old.text.slice(prior.start, prior.end) : item?.sessionId === session.id && item.text;
      if (original !== payload.text.slice(start, end)) continue;
      clearTimeout(item?.timer);
      pending.delete(id);
      documents.push({ id, start, end });
      cursor = end;
    }
    for (const doc of previous) if (!documents.some(entry => doc.id === entry.id)) void remove(doc.id);
    const styles = [];
    cursor = 0;
    for (const run of Array.isArray(payload.styles) ? payload.styles.slice(0, 1000) : []) {
      if (!Number.isInteger(run?.start) || !Number.isInteger(run.end) || run.start < cursor ||
          run.end <= run.start || run.end > payload.text.length || !run.style || typeof run.style !== 'object') continue;
      const style = {};
      for (const key of ['fontWeight', 'fontStyle', 'fontFamily', 'color', 'backgroundColor', 'textDecorationLine', 'verticalAlign', 'fontSize']) {
        if (typeof run.style[key] === 'string' && run.style[key].length < 150) style[key] = run.style[key];
      }
      styles.push({ start: run.start, end: run.end, style });
      cursor = run.end;
    }
    return documents.length || styles.length ? { documents, styles, plain: payload.plain === true } : {};
  }

  async function page(payload) {
    const { sessionId, id, number } = payload || {};
    if (!current(sessionId) || !validId(id) || !parts.sessions.active().teleprompter?.documents?.some(doc => doc.id === id)) return null;
    try {
      if (number === undefined) return (await layout(pdf(id))).pages;
      if (!Number.isInteger(number) || number < 1 || number > 500) return null;
      const { stdout } = await runFile(program('pdftoppm'), ['-f', String(number), '-l', String(number),
        '-singlefile', '-scale-to', '2000', '-png', pdf(id)],
      { encoding: 'buffer', maxBuffer: 20_000_000, timeout: 30000, windowsHide: true });
      if (current(sessionId) && stdout.length) return 'data:image/png;base64,' + stdout.toString('base64');
    } catch { /* The reader can always fall back to the saved text. */ }
    return null;
  }

  let reader;
  function stop() {
    reader?.asr.close();
    reader = undefined;
  }

  async function voice(payload) {
    const { sessionId, runId, command, pcm } = payload || {};
    if (!sessionId || !runId) return null;
    const matches = () => reader?.runId === runId && reader.sessionId === sessionId;
    if (command === 'stop') {
      if (matches()) stop();
      return true;
    }
    if (!current(sessionId)) return null;
    try {
      if (command === 'start') {
        stop();
        const { speechModels, onnxSpeechWorker } = parts.recording.state;
        const asr = new SpeechTranscription({ workerLaunch: onnxSpeechWorker, engine: 'gigaam',
          prepareModel: () => speechModels.gigaam.prepare(), captureBusy: () => true });
        reader = { sessionId, runId, asr };
        await asr.prepare();
        return matches() && current(sessionId);
      }
      if (command !== 'listen' || !matches() || reader.busy || !ArrayBuffer.isView(pcm) || !pcm.byteLength ||
          pcm.byteLength > 160000 || pcm.byteLength % 2) return null;
      reader.busy = true;
      const wav = writeWav(decodePcm(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)));
      const { text } = await reader.asr.transcribe(wav, 'Me');
      if (matches()) reader.busy = false;
      return matches() && current(sessionId) ? text : null;
    } catch {
      if (matches()) stop();
      return null;
    }
  }

  function discard(session) {
    if (reader?.sessionId === session.id) stop();
    for (const doc of session.teleprompter?.documents || []) void remove(doc.id);
  }
  function renderSlides(decks, signal) {
    return slideBatches(decks, { runFile, macOS, captureBinary, program, convert, slideImage: parts.attachments.slideImage }, signal);
  }
  return { readDocument, renderSlides, saveDocuments, discard, stop, actions: { 'teleprompter-page': page, 'teleprompter-voice': voice } };
}

module.exports = { createTeleprompter, pageLayout };
