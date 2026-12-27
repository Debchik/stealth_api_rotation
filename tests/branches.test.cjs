const test = require('node:test');
const assert = require('node:assert/strict');
const { canBranchAt, branchFamily } = require('../src/conversation/branches.cjs');

test('system messages and invalid positions cannot start branches', () => {
  const session = { messages: [{ role: 'system', text: 'internal' }, { role: 'user', text: 'Q' }] };
  assert.equal(canBranchAt(session, 0), false);
  assert.equal(canBranchAt(session, -1), false);
  assert.equal(canBranchAt(session, 1), true);
});

test('a negative key on the messages array is never a branchable position', () => {
  const messages = [{ role: 'user', text: 'Question' }];
  // JavaScript accepts "-1" as an ordinary property, outside the indexed chat.
  messages[-1] = messages[0];
  assert.equal(canBranchAt({ messages }, -1), false);
});

test('a separately selected root can anchor a list containing only its children', () => {
  const root = { id: 'original' };
  const child = { id: 'copy', branch: { sessionId: root.id } };
  assert.deepEqual(branchFamily([child], root), [{ chat: root, depth: 0 }, { chat: child, depth: 1 }]);
});

test('an unrelated chat, a missing selection and a cyclic import have no branch family', () => {
  const standalone = { id: 'single' };
  const one = { id: 'one', branch: { sessionId: 'two' } };
  // Fail a broken cycle check before it can hang the entire test worker.
  let visits = 0;
  const two = { id: 'two', get branch() {
    if (++visits > 100) assert.fail('parent traversal did not terminate');
    return { sessionId: 'one' };
  } };
  const sessions = [one, two, standalone];
  assert.deepEqual(branchFamily(sessions, undefined), []);
  assert.deepEqual(branchFamily(sessions, standalone), []);
  assert.deepEqual(branchFamily(sessions, one), []);
});
