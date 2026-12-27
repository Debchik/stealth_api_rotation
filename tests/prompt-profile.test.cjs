const test = require('node:test');
const assert = require('node:assert/strict');
const { defaultModes, localizeMode, newMode, SHARED_PROMPT_DEFAULTS } = require('../src/conversation/mode-presets.cjs');
const { storePrompts, restorePrompts } = require('../src/conversation/prompt-profile.cjs');
const { markEdit } = require('../src/prompts/overrides.cjs');
const { digest, version } = require('../src/prompts/registry.cjs');

test('built-in profiles store only edits and restore blank overrides alongside session context', () => {
  const modes = defaultModes();
  const general = modes.find(mode => mode.id === 'general');
  const meeting = modes.find(mode => mode.id === 'meeting');
  const edits = { name: 'Weekly sync', instructions: 'Keep decisions', notesTemplate: '' };
  const edited = { ...meeting, ...edits, context: 'Q3 launch' };
  const saved = storePrompts({ modes: [general, edited] });
  assert.equal(Object.hasOwn(saved, 'preferences'), false);
  assert.deepEqual(saved.modes, [
    { id: 'general', context: '', files: [], overrides: {} },
    { id: 'meeting', context: 'Q3 launch', files: [], overrides: edits },
  ]);
  assert.deepEqual(restorePrompts(saved, {}).slice(0, 2), [general, edited]);
});

test('saving unrelated session data neither adds a profile nor loses fields when preferences are present', () => {
  const state = { activeId: 'session', sessions: [{ id: 'session', messages: [] }] };
  assert.deepEqual(storePrompts(structuredClone(state)), state);
  const saved = storePrompts({ ...state, preferences: { uiLocale: 'ru' } });
  assert.equal(saved.activeId, state.activeId);
  assert.deepEqual(saved.sessions, state.sessions);
  assert.deepEqual(saved.preferences, { uiLocale: 'ru' });
});

test('unversioned histories keep inline fields while versioned presets supply missing defaults', () => {
  assert.deepEqual(restorePrompts({}, {}), defaultModes());
  const original = { id: 'meeting', instructions: 'My old instructions' };
  assert.deepEqual(restorePrompts({ modes: [original] }, {})[0], original);
  const saved = { promptProfile: { version: 1, shared: {} }, modes: [{ id: 'meeting', overrides: {} }] };
  const [meeting] = restorePrompts(saved, {});
  assert.deepEqual(meeting, defaultModes().find(mode => mode.id === 'meeting'));
});

test('only unversioned imports treat inline text matching an old preset as a default', t => {
  const legacy = require('../src/prompts/legacy-defaults.json');
  const original = legacy['modes/meeting'];
  t.after(() => { legacy['modes/meeting'] = original; });
  const instructions = 'Previous meeting instructions';
  legacy['modes/meeting'] = [digest(instructions)];
  const modes = [{ id: 'meeting', instructions }];
  const current = defaultModes().find(mode => mode.id === 'meeting');
  assert.equal(restorePrompts({ modes }, {})[0].instructions, current.instructions);
  const versioned = { promptProfile: { version: 1, shared: {} }, modes };
  assert.equal(restorePrompts(versioned, {})[0].instructions, instructions);
});

test('custom profiles omit inherited fields and keep explicitly saved defaults across a round trip', () => {
  const inherited = newMode('inherited');
  const pinned = newMode('pinned');
  markEdit(pinned, 'name');
  markEdit(pinned, 'notesTemplate');
  const own = { ...newMode('custom'), name: 'Personal', instructions: 'Be brief', notesTemplate: 'My notes' };
  const saved = storePrompts({ modes: [inherited, pinned, own] });
  assert.deepEqual(saved.modes, [
    { id: 'inherited', custom: true, instructions: '', context: '', files: [] },
    { ...pinned, custom: true },
    { ...own, custom: true },
  ]);
  const restored = restorePrompts(saved, {}).slice(0, 3);
  assert.deepEqual(restored, [inherited, pinned, own]);
  assert.notEqual(localizeMode(restored[0], 'ru').notesTemplate, inherited.notesTemplate);
  assert.equal(localizeMode(restored[1], 'ru').notesTemplate, pinned.notesTemplate);
  assert.deepEqual(storePrompts({ modes: restored }).modes, saved.modes);
});

test('shared instructions move into the versioned profile without modifying other preferences', () => {
  const preferences = { ...SHARED_PROMPT_DEFAULTS, baseInstructions: '', uiLocale: 'ru' };
  const saved = storePrompts({ preferences });
  assert.deepEqual(saved.preferences, { uiLocale: 'ru' });
  assert.deepEqual(saved.promptProfile, { version: 1, catalogVersion: version, shared: { baseInstructions: '' } });
  assert.equal(preferences.baseInstructions, '');
  const restored = { ...SHARED_PROMPT_DEFAULTS };
  assert.deepEqual(restorePrompts(saved, restored), defaultModes());
  assert.deepEqual(restored, { ...SHARED_PROMPT_DEFAULTS, baseInstructions: '' });
  assert.throws(() => restorePrompts({ promptProfile: { version: 2 } }, {}), /Unsupported prompt profile version/);
});

test('restoring profiles keeps custom data when catalog IDs appear or disappear', () => {
  const saved = {
    promptProfile: { version: 1, shared: {} },
    modes: [
      { id: 'meeting', custom: true, instructions: 'Separate agenda' },
      { id: 'retired', overrides: { name: 'Archived', instructions: 'Private text', notesTemplate: '' } },
    ],
  };
  const [custom, retired] = restorePrompts(saved, {});
  assert.deepEqual(custom, { ...newMode('meeting'), instructions: 'Separate agenda' });
  assert.deepEqual(retired, { ...newMode('retired'), name: 'Archived', instructions: 'Private text', notesTemplate: '' });
});
