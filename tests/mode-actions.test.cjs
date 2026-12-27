const test = require('node:test');
const assert = require('node:assert/strict');
const { defaultModes } = require('../src/conversation/mode-presets.cjs');
const { actionDefaults, modeActions, actionPreset, cleanActions } = require('../src/conversation/mode-actions.cjs');
const { quickReplyPrompts } = require('../src/conversation/answer-actions.cjs');
const scenario = require('./helpers/app-scenario.cjs');

const modes = defaultModes();

test('the fifth shortcut offers choices for question presets and the default custom mode', () => {
  const withChoices = new Set([
    'general', 'lecture', 'interview', 'behavioral', 'assessment', 'exam',
    'case', 'recruiter', 'project-defense', 'interpreter', 'custom',
  ]);
  for (const mode of [...modes, { id: 'custom' }]) {
    const actions = modeActions(mode, { uiLocale: 'en' });
    const slots = actions.flatMap((action, i) => action.choices ? [i + 1] : []);
    assert.deepEqual(slots, withChoices.has(mode.id) ? [5] : [], mode.id);
  }
});

for (const locale of ['en', 'ru']) {
  test('each built-in mode supplies nine distinct localized actions in ' + locale, () => {
    const sets = new Set();
    const prompts = new Set();
    assert.equal(modes.length, 19);
    for (const mode of modes) {
      assert.equal(actionPreset(mode), mode.id);
      const defaults = actionDefaults(mode, locale);
      assert.equal(defaults.length, 9, mode.id);
      assert.equal(new Set(defaults.map(row => row.label)).size, 9, mode.id);
      const active = modeActions(mode, { uiLocale: locale });
      assert.deepEqual(active.map(({ label, prompt }) => ({ label, prompt })), defaults);
      for (const { label, prompt } of defaults) {
        assert.equal(label, label.trim());
        assert.ok(label.length > 0 && label.length <= 60, label);
        assert.equal(prompt, prompt.trim());
        assert.match(prompt, locale === 'ru' ? /[а-яё]/i : /[a-z]/i, mode.id);
        assert.ok(prompt.length > label.length && prompt.length <= 4000, prompt);
        assert.equal(prompts.has(prompt), false, mode.id + ' repeats ' + prompt);
        prompts.add(prompt);
      }
      sets.add(JSON.stringify(defaults.map(row => row.label)));
    }
    assert.equal(sets.size, 19);
    assert.equal(prompts.size, 19 * 9);
  });
}

test('the fifteen established interview, meeting and coding shortcuts keep their positions and purposes', () => {
  const cases = [
    ['interview', ['Shorter', 'More detail', 'Example', 'Pitfalls', 'Clarify'],
      ['Короче', 'Подробнее', 'Пример', 'Подводные камни', 'Уточнения'],
      [/say aloud/, /reasoning/, /concrete example/, /objections/, /three clarifying questions/]],
    ['meeting', ['Summarize', 'What to say', 'Tasks', 'Risks', 'Next steps'],
      ['Подытожить', 'Что ответить', 'Выделить задачи', 'Найти риски', 'Следующие шаги'],
      [/discussion and decisions/, /last speaker/, /owners and deadlines/, /dependencies/, /next steps/]],
    ['coding', ['Explain code', 'Optimize', 'Write tests', 'Complexity', 'Alternative'],
      ['Объяснить код', 'Оптимизировать', 'Написать тесты', 'Оценить сложность', 'Другой подход'],
      [/step by step/, /without changing its behavior/, /runnable tests/, /time and space/, /algorithm/]],
  ];
  for (const [id, en, ru, patterns] of cases) {
    for (const [locale, expected] of [['en-US', en], ['ru-RU', ru]]) {
      const firstFive = actionDefaults({ id }, locale).slice(0, 5);
      assert.deepEqual(firstFive.map(row => row.label), expected);
      if (locale === 'en-US') firstFive.forEach((row, i) => assert.match(row.prompt, patterns[i]));
    }
  }
});

test('different roles target the right side of the conversation and the right task', () => {
  const targets = {
    sales: /customer/, negotiations: /concession/, recruiting: /candidate/, recruiter: /my (?:experience|availability|background)/,
    behavioral: /story/, case: /calculation/, 'project-defense': /slide/, assessment: /starter code/,
    'system-design': /bottleneck/, troubleshooting: /error/, lecture: /lecture/, exam: /exam/,
    'exam-practice': /hint/, interpreter: /translation/, plain: /original text/,
  };
  for (const [id, target] of Object.entries(targets)) {
    assert.match(actionDefaults({ id }, 'en').map(row => row.prompt).join(' '), target, id);
  }
});

test('custom shortcuts trim before capping labels at 60 and prompts at 4000 characters', () => {
  const label = 'L'.repeat(60);
  const prompt = 'P'.repeat(4000);
  assert.deepEqual(cleanActions([{ label: '  ' + label + '!', prompt: '  ' + prompt + '!' }]), [{ label, prompt }]);
  assert.deepEqual(cleanActions([null, { label: 42, prompt: false }]), [{ label: '', prompt: '' }, { label: '', prompt: '' }]);
});

test('mode copies and custom actions keep local > global > preset precedence without altering prompts', () => {
  const quickActions = cleanActions([{ label: ' Local ', prompt: ' My question ' }, { label: 'Pinned' }, {}, {}, { prompt: 'Verbatim.' }]);
  const copy = { id: 'my-copy', quickPreset: 'interview', quickActions };
  const shared = { uiLocale: 'ru', quickReplies: ['Global 1', 'Global 2', 'Global 3'] };
  const rows = modeActions(copy, shared);
  assert.deepEqual(rows[0], { label: 'Local', prompt: 'My question', choices: false });
  assert.deepEqual(rows[1], { label: 'Pinned', prompt: 'Global 2', choices: false });
  assert.deepEqual(rows[2], { label: 'Global 3', prompt: 'Global 3', choices: false });
  assert.equal(rows[3].label, 'Подводные камни');
  assert.equal(rows[4].prompt, 'Verbatim.');
  assert.equal(rows[4].choices, false);
  assert.equal(modeActions({ id: copy.id, quickPreset: copy.quickPreset }, shared)[4].choices, true);
  assert.equal(modeActions({ id: 'general' }, { quickReplies: ['', '', '', '', 'Global 5'] })[4].choices, false);
  assert.equal(modeActions({ id: 'meeting' }, shared)[4].choices, false);
  assert.equal(modeActions({ id: 'coding' }, shared)[4].choices, false);
  assert.deepEqual(modeActions({ id: 'custom' }, { uiLocale: 'ru' }).map(row => row.prompt), quickReplyPrompts('ru'));
  assert.throws(() => cleanActions(Array(10)), /Invalid quick actions/);
});

test('the editor, panel and dispatched ninth shortcut agree across duplication, edits and reset', async () => {
  const app = scenario();
  const id = 'system-design';
  await app.action('mode', id);
  const preset = app.snapshot().modeActionDefaults[id];
  assert.equal(preset.length, 9);
  const copy = await app.action('duplicate-mode', { id });
  await app.action('mode', copy.createdModeId);
  assert.deepEqual(app.snapshot().modeActionDefaults[copy.createdModeId], preset);
  assert.equal(app.snapshot().modeActions[8].prompt, preset[8].prompt);
  await app.action('quick-reply', 8);
  assert.equal(app.calls.at(-1).text, preset[8].prompt);
  app.complete();
  const quickActions = Array.from({ length: 9 }, () => ({}));
  quickActions[8] = { label: 'Reliability', prompt: 'Estimate downtime.' };
  await app.action('save-mode', { id, quickActions });
  await app.action('mode', id);
  assert.equal(app.snapshot().modeActions[8].label, 'Reliability');
  await app.action('quick-reply', 8);
  assert.equal(app.calls.at(-1).text, 'Estimate downtime.');
  app.complete();
  await app.action('reset-mode', id);
  assert.equal(app.snapshot().modeActions[8].prompt, preset[8].prompt);
});

test('all localized shortcuts send the prompt displayed by the panel with choices only where requested', async () => {
  for (const locale of ['en', 'ru']) {
    for (const { id } of modes) {
      const app = scenario();
      app.run(`preferences.uiLocale = ${JSON.stringify(locale)}`);
      await app.action('mode', id);
      const state = app.snapshot();
      assert.equal(state.modeId, id);
      for (const [slot, entry] of state.modeActions.entries()) {
        const key = [locale, id, slot].join('/');
        await app.action('quick-reply', slot);
        assert.equal(app.calls.length, slot + 1, key);
        const { text } = app.calls.at(-1);
        assert.ok(text.includes(entry.prompt), key);
        assert.equal(text.includes('<choices>'), entry.choices, key);
        app.complete({ text: 'Confirmed.' });
      }
    }
  }
});
