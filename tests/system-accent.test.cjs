const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const scenario = require('./helpers/app-scenario.cjs');
const { restorePreferences } = require('../src/main/preferences.cjs');
const { exportData, readData } = require('../src/main/transfer-format.cjs');
const { themeVariables } = require('../src/shared/themes.js');
const { QUICK_REPLY_PROMPTS } = require('../src/conversation/answer-actions.cjs');

function bindEvents(target) {
  const events = new EventEmitter();
  target.on = events.on.bind(events);
  target.off = events.off.bind(events);
  return events;
}

for (const platform of ['darwin', 'win32', 'linux']) {
  test(`system accent tracks ${platform} colors and leaves manual choices intact`, async () => {
    const app = scenario({ platform });
    const { nativeTheme, systemPreferences } = app.electron;
    const themes = bindEvents(nativeTheme);
    const colors = bindEvents(systemPreferences);
    let rgba = 'FFCCAAff';
    systemPreferences.getAccentColor = () => rgba;
    systemPreferences.subscribeLocalNotification = (name, callback) => {
      assert.equal(name, 'NSSystemColorsDidChangeNotification');
      colors.on('mac', callback);
      return 0;
    };
    systemPreferences.unsubscribeLocalNotification = id => {
      assert.equal(id, 0);
      colors.removeAllListeners('mac');
    };
    const event = platform === 'darwin' ? 'mac' : 'accent-color-changed';
    const accent = () => themeVariables(app.snapshot().preferences, true)['--accent'];
    app.run('initializeTheme()');
    assert.equal(accent(), undefined);
    await app.action('accent-color', 'system');
    assert.equal(accent(), '#ffccaa');
    rgba = '88aaffff';
    colors.emit(event);
    assert.equal(accent(), '#88aaff');
    assert.equal(app.run('preferences.accentColor'), 'system');
    assert.equal(app.run('preferences.systemAccentColor'), undefined);
    for (rgba of ['00000000', 'garbage!', undefined]) {
      colors.emit(event);
      assert.equal(accent(), undefined);
    }
    rgba = '000000ff';
    themes.emit('updated');
    assert.equal(app.snapshot().preferences.systemAccentColor, '#000000');
    assert.equal(accent(), themeVariables({ theme: 'dark', accentColor: '#000000' }, true)['--accent']);
    await app.action('accent-color', '#f8aa66');
    rgba = 'ffffffFF';
    colors.emit(event);
    assert.equal(accent(), '#f8aa66');
    app.run('closeWindowResources()');
    assert.equal(colors.listenerCount(event), 0);
    assert.equal(themes.listenerCount('updated'), 0);
  });
}

test('transferring a system accent picks up the destination color and falls back to the theme', () => {
  const preferences = restorePreferences({ theme: 'dracula', accentColor: 'system' });
  const parts = {
    settings: { state: { preferences, modes: [] } },
    materials: { state: { materialProfiles: [], contextItems: [] } },
    attachments: { state: { quickReplyAttachments: QUICK_REPLY_PROMPTS.map(() => []) } },
  };
  const raw = exportData(parts, [], null, []);
  const { profile } = readData({ ...raw, images: [] }, 'profile');
  assert.equal(profile.settings.accentColor, 'system');
  assert.equal(profile.settings.systemAccentColor, undefined);
  assert.deepEqual(themeVariables(profile.settings), themeVariables({ theme: 'dracula' }));
  assert.equal(themeVariables({ ...profile.settings, systemAccentColor: '#ffeeaa' })['--accent'], '#ffeeaa');
});
