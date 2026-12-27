const assert = require('node:assert/strict');
const { test } = require('node:test');
const { HistoryStore } = require('../src/main/history-store.cjs');
const { DIMENSIONS, vectorKey } = require('../src/knowledge/vector-format.cjs');
const testDirectory = require('./helpers/test-directory.cjs');

test('history vectors survive reopening, distinguish chats and reject late batches after edits or deletion', async t => {
  const directory = await testDirectory(t, 'history-vectors');
  let store = new HistoryStore(directory);
  t.after(() => store.close());
  const chat = { id: 'a', messages: [{text: 'first'}] };
  const other = { id: 'b', messages: [{text: 'first'}] };
  const key = vectorKey(['first']);
  const replacement = vectorKey(['edited']);
  const vector = new Float32Array(DIMENSIONS);
  vector[0] = 1;
  await store.write({ sessions: [chat, other] });
  assert.deepEqual(await store.prepareVectors('a', [key]), [key]);
  await store.saveVectors('a', [key], vector);
  await store.close();

  store = new HistoryStore(directory);
  await store.load();
  assert.deepEqual(await store.prepareVectors('a', [key]), []);
  assert.deepEqual(await store.prepareVectors('b', [key]), [key]);
  assert.deepEqual(await store.nearestVectors(['a'], vector), [{ id:'a', digest:key, similarity:1 }]);
  assert.deepEqual(await store.nearestVectors(['b'], vector), []);
  chat.messages[0].text = 'edited';
  await store.write({ sessions: [chat, other] });
  assert.deepEqual(await store.prepareVectors('a', [replacement]), [replacement]);
  await store.saveVectors('a', [key], vector);
  assert.deepEqual(await store.nearestVectors(['a'], vector), []);
  await store.saveVectors('a', [replacement], vector);
  await store.write({ sessions: [other] });
  await store.saveVectors('a', [replacement], vector);
  assert.deepEqual(await store.nearestVectors(['a', 'b'], vector), []);
  await store.write({ sessions: [chat, other] });
  assert.deepEqual(await store.prepareVectors('a', [replacement]), [replacement]);
});
