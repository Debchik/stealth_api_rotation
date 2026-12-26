// node_modules/.bin/electron tests/smoke/speech-completion.cjs [--capture]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, nativeTheme } = require('electron');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-speech-completion-'));
process.env.ARTEMIO_DATA_DIR = data;
app.setPath('userData', data);
app.dock?.hide();
process.argv.push('--ui-fixture');

async function smoke() {
  const fixture = require('../../src/main/application.cjs').createApplication();
  fixture.ipc.registerHandlers();
  fixture.providers.state.codex = new EventEmitter();
  fixture.providers.usePreviewConnection();
  fixture.sessions.newSession();
  const audio = fixture.recording.state.audio = Object.assign(new EventEmitter(), { pending: new Map() });
  fixture.recording.bindRecordingEvents();
  Object.assign(fixture.recording.state, { listening: true, sessionRunning: true, captureStartedAt: Date.now() });
  const win = fixture.windows.state.win = new BrowserWindow({
    ...fixture.panelLayout.initialSize(), frame: false, show: false, transparent: true,
    webPreferences: { ...fixture.environment.webPreferences, backgroundThrottling: false },
  });
  const web = win.webContents;
  const ui = code => web.executeJavaScript(code);
  const wait = async code => {
    for (let i = 0; i < 80; i++) {
      if (await ui(code)) return;
      await delay(35);
    }
    throw new Error('Timed out waiting for ' + code);
  };
  const errors = [];
  web.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  await win.loadFile(path.join(fixture.environment.rendererDir, 'panel/index.html'));
  await wait('!!state');
  await ui('document.fonts.ready.then(() => true)');
  const sessionId = fixture.sessions.active().id;
  for (const [locale, theme, phrase, suggestion, standalone, local] of [
    ['ru', 'dark', 'Основное отличие процесса от потока заключается в том, что',
      'потоки одного процесса разделяют общее адресное пространство.'],
    ['en', 'light', 'The main difference is that',
      'threads in the same process share an address space.'],
    ['ru', 'dark', 'Поиск в хеш-таблице всегда выполняется за O(1)…',
      'Точнее, в среднем. В худшем случае из-за коллизий — O(n).', true, true],
    ['en', 'light', 'Hash table lookup is always O(1).',
      'More precisely, on average. Collisions can make it O(n).', true, true],
    ['ru', 'dark', 'Сначала берём середину, затем отбрасываем половину массива. Забыл название.', 'Бинарный поиск', true],
    ['ru', 'light', 'При каждом шаге мы исключаем половину вариантов. Таким образом…',
      'число шагов растёт логарифмически.', true],
  ]) {
    nativeTheme.themeSource = theme;
    fixture.providers.state.codex.generateText = async () => local ? 'NONE' : suggestion;
    fixture.settings.state.preferences.uiLocale = locale;
    await fixture.actions.action('widget-preferences', { speechCompletion: true, answerFontSize: 24 });
    audio.emit('speech', true, 'Me');
    audio.emit('speech-preview', { sessionId, source: 'Me', text: phrase, at: 1 });
    await wait("$('speech-continuation').textContent === " + JSON.stringify((standalone ? '' : '…') + suggestion));
    for (const compact of [false, true]) {
      fixture.panelLayout.setCompact(compact);
      await web.capturePage(undefined, { stayHidden: true });
      await wait('state.compact === ' + compact + ' && innerHeight === ' + (compact ? 248 : 500));
      await delay(250);
      const bounds = await ui(`(() => {
        const node = $('speech-continuation');
        const rect = node.getBoundingClientRect();
        const lines = rect.height / parseFloat(getComputedStyle(node).lineHeight);
        return { lines, height: innerHeight, scroll: node.scrollHeight - node.clientHeight,
          toolbar: document.querySelector('.toolbar').getBoundingClientRect().bottom, x: rect.right,
          jump: $('jump-latest').getBoundingClientRect().height };
      })()`);
      console.log(locale, compact ? 'compact' : 'expanded', bounds);
      assert.ok(bounds.lines > 0 && bounds.lines <= 2 && bounds.x <= 690);
      assert.ok(bounds.toolbar <= bounds.height && bounds.scroll <= 1);
      if (compact) assert.equal(bounds.jump, 0);
      if (process.argv.includes('--capture')) {
        const image = await web.capturePage(undefined, { stayHidden: true });
        const folder = path.join(__dirname, '../../.build');
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, (local ? 'repair-' : standalone ? 'speech-extra-' : 'completion-') + locale + (compact ? '-compact' : '') + '.png'), image.toPNG());
      }
    }
    const clamped = await ui(`(() => {
      const node = $('speech-continuation');
      node.textContent = 'A very long example '.repeat(30);
      return node.scrollHeight > node.clientHeight && node.clientHeight <= 2 * parseFloat(getComputedStyle(node).lineHeight);
    })()`);
    assert.ok(clamped);
    audio.emit('speech-preview', { sessionId, source: 'Me', text: phrase + ' ' + suggestion.split(' ')[0], at: 1 });
    await wait("$('speech-continuation').textContent === " + JSON.stringify('…' + suggestion.split(' ').slice(1).join(' ')));
    await fixture.actions.action('widget-preferences', { speechCompletion: false });
    await wait("$('speech-completion').hidden && innerHeight === 180");
    assert.equal(fixture.sessions.active().transcript.length, 0);
    assert.equal(fixture.sessions.active().messages.length, 0);
  }
  assert.deepEqual(errors, []);
}

app.whenReady().then(smoke).then(() => finish(0), error => {
  console.error(error);
  finish(1);
});

function finish(code) {
  fs.rmSync(data, { recursive: true, force: true });
  app.exit(code);
}
