const test = require('node:test');
const assert = require('node:assert/strict');
const { defaultPreferences, restorePreferences } = require('../src/main/preferences.cjs');
const { portableSettings } = require('../src/main/transfer-format.cjs');

test('fresh profiles default to stealth privacy mode', () => {
  const defaults = defaultPreferences();
  assert.equal(defaults.contentProtection, true);
  assert.equal(defaults.noFocusWhenPrivate, true);
  assert.equal(defaults.stealthVersion, 1);
});

test('legacy profiles migrate once to stealth, then toggles are respected', () => {
  const migrated = restorePreferences({ contentProtection: false, noFocusWhenPrivate: false });
  assert.deepEqual(
    [migrated.contentProtection, migrated.noFocusWhenPrivate, migrated.stealthVersion],
    [true, true, 1],
  );
  const kept = restorePreferences({
    contentProtection: false, noFocusWhenPrivate: true, stealthVersion: 1,
  });
  assert.deepEqual(
    [kept.contentProtection, kept.noFocusWhenPrivate, kept.stealthVersion],
    [false, true, 1],
  );
  // A saved profile round-trips unchanged.
  const again = restorePreferences({ ...migrated });
  assert.equal(again.contentProtection, true);
  assert.equal(again.noFocusWhenPrivate, true);
});

test('imported profiles keep their own privacy choice', () => {
  const imported = portableSettings({
    contentProtection: false, noFocusWhenPrivate: false, stealthVersion: 1,
  });
  assert.equal(imported.contentProtection, false);
  assert.equal(imported.noFocusWhenPrivate, false);
  assert.equal(imported.stealthVersion, 1);
});
