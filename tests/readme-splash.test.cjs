const test = require('node:test');
const assert = require('node:assert/strict');
const { splashes } = require('../scripts/readme-splash.cjs');

test('both README splashes follow the highest remaining version after a tag deletion', () => {
  const first = splashes(['v0.1.0']);
  const next = splashes(['v0.2.0', 'v0.1.0']);
  assert.match(next.ru, /<title>Версия 0\.2\.0 уже доступна!<\/title>/);
  assert.match(next.en, /<title>Version 0\.2\.0 is here!<\/title>/);
  assert.notEqual(first.ru, next.ru);
  assert.deepEqual(splashes(['v0.1.0', 'v0.2.0-rc.1', 'latest']), first);
});

test('version order is numeric and the v prefix is optional', () => {
  const tags = ['v1.9.9', '1.10.2', 'v1.10.1', 'v0.12.3', 'v2.0', 'v02.0.0', 'build-3.0.0'];
  assert.match(splashes(tags).ru, /Версия 1\.10\.2 уже доступна!/);
  assert.deepEqual(splashes(tags), splashes(['v1.10.2']));
});

test('deleting the last version clears both images', () => {
  for (const svg of Object.values(splashes(['latest', 'v1.0.0-beta']))) {
    assert.doesNotMatch(svg, /<title>|<path/);
    assert.match(svg, /<svg /);
  }
});
