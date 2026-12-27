const test = require('node:test');
const assert = require('node:assert/strict');
const {
  defaultModes, localizeMode, localizeBaseInstructions, localizeTranscribeInstructions,
  responseLanguage, sharedPromptDefaults, upgradeModes,
} = require('../src/conversation/mode-presets.cjs');
const { markEdit } = require('../src/prompts/overrides.cjs');
const { buildInstructions } = require('../src/conversation/prompts.cjs');
const { digest } = require('../src/prompts/registry.cjs');
const legacy = require('../src/prompts/legacy-defaults.json');

test('only untouched shared instructions follow a switch of interface language', () => {
  const english = sharedPromptDefaults('en');
  const russian = sharedPromptDefaults('ru');
  for (const [field, localize] of [
    ['baseInstructions', localizeBaseInstructions],
    ['transcribeInstructions', localizeTranscribeInstructions],
  ]) {
    const preferences = { ...english };
    assert.notEqual(english[field], russian[field]);
    assert.equal(localize(english[field], 'ru', preferences), russian[field]);
    assert.equal(localize('Keep my wording', 'ru', preferences), 'Keep my wording');
    assert.equal(localize('', 'ru', preferences), '');
    markEdit(preferences, field);
    assert.equal(localize(english[field], 'ru', preferences), english[field]);
  }
});

test('an absent or cleared response language falls back to automatic detection', () => {
  assert.equal(responseLanguage({}), 'Auto');
  assert.equal(responseLanguage({ language: '', uiLocale: 'ru' }), 'Auto');
  assert.equal(responseLanguage({ language: 'French', uiLocale: 'ru' }), 'French');
});

test('automatic interpretation uses the interface language only as a fallback', () => {
  const interpreter = defaultModes().find(mode => mode.id === 'interpreter');
  const general = defaultModes().find(mode => mode.id === 'general');
  const settings = { language: 'Auto', uiLocale: 'ru' };
  assert.match(buildInstructions(interpreter, settings), /Russian if unclear/);
  assert.match(buildInstructions(general, settings), /language the participants are using/);
  const explicit = { ...settings, language: 'French' };
  assert.match(buildInstructions(interpreter, explicit), /use French for the translation/);
  assert.match(buildInstructions(general, explicit), /Write your reply in French/);
});

test('unversioned histories refresh known defaults and preserve edits across catalog versions', t => {
  const current = defaultModes().find(mode => mode.id === 'interview');
  const old = { id: 'interview', instructions: 'Previous interview', notesTemplate: 'Previous notes' };
  // Model an old release and a later one that reused the current wording.
  // Only this test process sees the temporary catalog entries.
  const original = { ...legacy };
  t.after(() => Object.assign(legacy, original));
  legacy['modes/interview'] = [digest(old.instructions), digest(current.instructions)];
  legacy['system/notes'] = [digest(old.notesTemplate)];
  delete legacy['modes/lecture'];

  const [upgraded] = upgradeModes([old]);
  assert.equal(upgraded.instructions, current.instructions);
  assert.equal(upgraded.notesTemplate, current.notesTemplate);
  assert.equal(upgradeModes([old], { legacy: false })[0].instructions, old.instructions);

  const edited = { ...old, notesTemplate: 'My notes' };
  markEdit(edited, 'instructions');
  assert.deepEqual(upgradeModes([edited])[0], edited);
  const custom = { id: 'lecture', instructions: 'My lecture' };
  assert.deepEqual(upgradeModes([custom])[0], custom);

  // Copying an unchanged mode would lose the explicit edit tracked by the editor.
  markEdit(current, 'notesTemplate');
  const [unchanged] = upgradeModes([current]);
  assert.equal(localizeMode(unchanged, 'ru').notesTemplate, current.notesTemplate);
});

test('new presets follow their anchor even at index zero and fall back before plain', () => {
  const saved = ['assessment', 'custom', 'plain', 'last'].map(id => ({ id }));
  const upgraded = upgradeModes(saved, { legacy: false });
  assert.deepEqual(upgraded.map(mode => mode.id), [
    'assessment', 'exam', 'exam-practice', 'custom', 'project-defense',
    'negotiations', 'troubleshooting', 'interpreter', 'plain', 'last',
  ]);
  assert.deepEqual(saved.map(mode => mode.id), ['assessment', 'custom', 'plain', 'last']);
  assert.deepEqual(upgradeModes(upgraded, { legacy: false }), upgraded);
});
