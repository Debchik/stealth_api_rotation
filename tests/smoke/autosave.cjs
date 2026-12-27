// npm run locales:build && node_modules/.bin/electron tests/smoke/autosave.cjs [--capture]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow } = require('electron');
const { HistoryStore } = require('../../src/main/history-store.cjs');
const { KnowledgeBase } = require('../../src/knowledge/library.cjs');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-autosave-'));
process.env.ARTEMIO_DATA_DIR = data;
app.setPath('userData', data);
app.dock?.hide();
process.argv.push('--ui-fixture');

async function smoke() {
  const fixture = require('../../src/main/application.cjs').createApplication();
  fixture.ipc.registerHandlers();
  fixture.providers.state.codex = new EventEmitter();
  fixture.providers.usePreviewConnection();
  fixture.recording.state.audio = Object.assign(new EventEmitter(), { pending: new Map() });
  await fixture.persistence.restoreHistory({});
  fixture.sessions.newSession();
  const session = fixture.sessions.active();
  session.messages = [{ role: 'assistant', state: 'completed', text: 'Example decision' }];
  const errors = [];
  async function load(name, size) {
    const win = fixture.windows.state[name === 'panel' ? 'win' : 'dashboard'] = new BrowserWindow({
      ...size, frame: false, show: false,
      webPreferences: { ...fixture.environment.webPreferences, backgroundThrottling: false },
    });
    const web = win.webContents;
    web.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
    const run = script => web.executeJavaScript(script);
    const wait = async condition => {
      for (let i = 0; i < 100; i++) {
        if (await run(condition)) return;
        await delay(30);
      }
      throw new Error(condition + ' timed out. ' + errors.join('\n'));
    };
    await win.loadFile(path.join(fixture.environment.rendererDir, name, 'index.html'));
    await wait('!!state');
    return { web, run, wait };
  }
  const panel = await load('panel', fixture.panelLayout.initialSize());
  const dashboard = await load('dashboard', { width: 920, height: 670 });
  const reader = new HistoryStore(data);
  const memories = new KnowledgeBase(path.join(data, 'knowledge'));
  try {
    await dashboard.run(`window.editField = (id, value) => {
      $(id).value = value;
      $(id).dispatchEvent(new Event('input', { bubbles: true }));
    }; void 0`);
    for (const locale of ['ru', 'en']) {
      fixture.settings.state.preferences.uiLocale = locale;
      dashboard.web.send('state', fixture.presentation.snapshot());
      await dashboard.wait('locale === "' + locale + '"');
      await dashboard.run(`showPage('modes'); editField('mode-instructions', 'Mode ' + locale);
        editField('base-instructions', 'Shared ' + locale)`);
      if (locale === 'ru') {
        assert.ok(await dashboard.run(`(async () => {
          const status = $('autosave-status');
          const [entrance] = status.getAnimations();
          if (matchMedia('(prefers-reduced-motion: reduce)').matches) return !entrance;
          if (!entrance) return false;
          entrance.pause();
          const duration = entrance.effect.getTiming().duration;
          entrance.currentTime = duration / 2;
          const opacity = Number(getComputedStyle(status).opacity);
          const height = status.offsetHeight;
          await autosave.flush();
          if (status.textContent !== t('Saved') || status.getAnimations()[0] !== entrance) return false;
          entrance.finish();
          return opacity > 0 && opacity < 1 && getComputedStyle(status).opacity === '1' &&
            height > 0 && height < status.offsetHeight;
        })()`), 'the status should expand and fade in once');
      }
      await dashboard.wait(`$('autosave-status').textContent === t('Saved') && !autosave.pending()`);
      const snapshot = await reader.load({});
      assert.equal(snapshot.preferences.baseInstructions, 'Shared ' + locale);
      assert.equal(snapshot.modes.find(mode => mode.id === snapshot.modeId).instructions, 'Mode ' + locale);
      if (process.argv.includes('--capture')) {
        const image = await dashboard.web.capturePage(undefined, { stayHidden: true });
        fs.writeFileSync(path.join(__dirname, '../../.build/autosave-' + locale + '.png'), image.toPNG());
      }
      if (await dashboard.run("matchMedia('(prefers-reduced-motion: no-preference)').matches")) {
        await dashboard.wait(`(() => {
          const status = $('autosave-status');
          const opacity = Number(getComputedStyle(status).opacity);
          return status.textContent === t('Saved') && opacity > 0 && opacity < 1;
        })()`);
        if (locale === 'ru') {
          await dashboard.run("editField('base-instructions', 'Another edit')");
          assert.ok(await dashboard.run(`$('autosave-status').textContent === t('Saving…') &&
            getComputedStyle($('autosave-status')).opacity === '1'`));
          await dashboard.wait('!autosave.pending()');
          continue;
        }
      }
      await dashboard.wait("$('autosave-status').hidden && !$('autosave-status').textContent");
    }
    await dashboard.run(`showPage('materials'); $('add-text').click();
      editField('text-name', 'Test'); editField('text-body', 'Context');
      editField('vocabulary-source', 'kube control = kubectl'); showPage('shortcuts')`);
    await dashboard.wait('!autosave.pending()');
    await panel.run(`document.querySelector('[data-remember]').click()`);
    await panel.wait(`$('memory-status').textContent === t('Saved')`);
    await panel.run(`$('memory-body').value = 'New decision'; $('memory-body').dispatchEvent(new Event('input'))`);
    await dashboard.run(`editField('quick-reply-0','First'); editField('quick-reply-0','Last')`);
    // Exercise the real quit handshake with both windows still inside their delay.
    assert.equal(await fixture.ipc.flushEdits(), true);
    const saved = await reader.load({});
    assert.equal(saved.preferences.quickReplies[0], 'Last');
    assert.equal(saved.preferences.globalVocabulary, 'kube control = kubectl');
    assert.deepEqual(saved.contextItems.map(entry => entry.text), ['Context']);
    await memories.load();
    const records = [...memories.documents.values()].filter(doc => doc.memory);
    assert.deepEqual(records.map(doc => doc.chunks[0].text), ['New decision']);
    assert.deepEqual(errors, []);
  } finally {
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
    await Promise.all([
      memories.close(), reader.close(), fixture.materials.knowledgeBase.close(), fixture.persistence.closeHistory(),
    ]);
  }
  console.log('Autosave passed in both windows and both locales, including immediate exit.');
}

app.whenReady().then(smoke).then(() => finish(0), error => {
  console.error(error);
  finish(1);
});
function finish(code) {
  // Chromium may still be releasing the temporary profile's cache files.
  try { fs.rmSync(data, { force: true, recursive: true, maxRetries: 5 }); }
  catch (error) {
    console.error(error);
    code = 1;
  }
  app.exit(code);
}
