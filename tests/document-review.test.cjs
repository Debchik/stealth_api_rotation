const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const scenario = require('./helpers/app-scenario.cjs');
const testDirectory = require('./helpers/test-directory.cjs');

async function fixture(t) {
  const folder = await testDirectory(t, 'document-review');
  const file = path.join(folder, 'draft.md');
  await fs.writeFile(file, 'Original text');
  const h = scenario({fileSystem:{readFile:fs.readFile, lstat:fs.lstat}});
  await h.application.attachments.attachFilesToChat([{path:file}]);
  const messages = [];
  h.electron.dialog.showMessageBox = async (_window, settings) => {
    messages.push(settings);
    return { response:0 };
  };
  return {...h, file, messages};
}

test('unchanged documents and restored copies do not prompt or expose the original path', async t => {
  const h = await fixture(t);
  assert.equal(await h.application.attachments.reviewDocuments(h.chat()), undefined);
  assert.doesNotMatch(JSON.stringify(h.chat().attachments), /artemio-document-review/);
  h.chat().attachments = structuredClone(h.chat().attachments);
  await fs.writeFile(h.file, 'Changed text on disk');
  await h.action('ask', {text:'Question'});
  assert.deepEqual(h.messages, []);
  assert.match(h.calls[0].text, /Original text/);
  assert.doesNotMatch(h.calls[0].text, /Changed text|artemio-document-review/);
});

test('a change can be declined or sent as the originally attached copy without reading the revision', async t => {
  const h = await fixture(t);
  await fs.writeFile(h.file, 'Revised version on disk');
  assert.equal(await h.action('ask', {text:'Review'}), false);
  assert.equal(h.messages.length, 1);
  assert.equal(h.messages[0].cancelId, 0);
  assert.equal(h.messages[0].defaultId, 0);
  assert.equal(h.messages[0].buttons.length, 3);
  assert.match(h.messages[0].message, /draft\.md/);
  assert.doesNotMatch(JSON.stringify(h.messages), /Revised version|artemio-document-review/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.chat().attachments[0].text, 'Original text');
  h.electron.dialog.showMessageBox = async () => ({response:1});
  await h.action('ask', {text:'Review'});
  assert.match(h.calls[0].text, /Original text/);
  assert.doesNotMatch(h.calls[0].text, /Revised version/);
});

test('reviewing several changed files respects each choice and skips virtual attachments', async t => {
  const h = await fixture(t);
  const other = h.file + '.txt';
  await fs.writeFile(other, 'Old second');
  await h.application.attachments.attachFilesToChat([{path:other}]);
  h.chat().attachments.push({id:'manual', kind:'document', name:'virtual.txt', text:'Untouched'});
  await fs.writeFile(h.file, 'Updated first');
  await fs.writeFile(other, 'Updated second');
  const choices = [1, 2];
  h.electron.dialog.showMessageBox = async () => ({response:choices.shift()});
  const updated = await h.application.attachments.reviewDocuments(h.chat());
  assert.equal(updated.updated, true);
  assert.deepEqual(Array.from(updated.attachments, doc => doc.text), ['Original text', 'Updated second', 'Untouched']);
  assert.deepEqual(Array.from(h.chat().attachments, doc => doc.text), ['Original text', 'Old second', 'Untouched']);
  assert.deepEqual(Array.from(updated.attachments, doc => doc.id), Array.from(h.chat().attachments, doc => doc.id));
});

test('a late document dialog cannot change the active session after the attachment is removed', async t => {
  const h = await fixture(t);
  await fs.writeFile(h.file, 'Unreviewed revision on disk');
  h.electron.dialog.showMessageBox = async () => {
    h.chat().attachments.length = 0;
    return {response:2};
  };
  assert.equal(await h.action('ask', {text:'Question'}), false);
  assert.equal(h.application.answers.state.requestPreview, undefined);
  assert.equal(h.chat().attachments.length, 0);
  assert.equal(h.calls.length, 0);
});

test('loading a revision always requires review and cancellation preserves the queued original', async t => {
  const h = await fixture(t);
  h.electron.dialog.showMessageBox = async () => ({response:2});
  for (const send of [false, true]) {
    const text = send ? 'Final revision on disk' : 'First revision';
    await fs.writeFile(h.file, text);
    const pending = h.action('ask', {text:'Review'});
    for (let i=0; i<200 && !h.application.answers.state.requestPreview; i++) {
      await new Promise(resolve => setTimeout(resolve, 3));
    }
    const preview = h.application.answers.state.requestPreview;
    assert.ok(preview?.text.includes(text));
    assert.equal(h.calls.length, 0);
    assert.equal(h.chat().attachments[0].text, 'Original text');
    await h.action('resolve-request-preview', {id:preview.id, send});
    await pending;
    if (!send) assert.equal(h.chat().attachments[0].text, 'Original text');
    else {
      assert.equal(h.calls[0].text, preview.text);
      assert.equal(h.chat().attachments.length, 0);
      assert.doesNotMatch(JSON.stringify(h.chat().messages), /Original text|artemio-document-review/);
    }
  }
});

test('a missing file or a link replacement cannot be reloaded', async t => {
  const h = await fixture(t);
  await fs.unlink(h.file);
  assert.equal(await h.action('ask', {text:'Review'}), false);
  assert.equal(h.messages[0].buttons.length, 2);
  if (process.platform !== 'win32') {
    const other = h.file + '.secret';
    await fs.writeFile(other, 'Not selected');
    await fs.symlink(other, h.file);
    assert.equal(await h.action('ask', {text:'Review'}), false);
    assert.equal(h.messages[1].buttons.length, 2);
  }
  assert.equal(h.calls.length, 0);
});

test('replacing a reviewed file during the dialog cannot substitute different contents', async t => {
  const h = await fixture(t);
  await fs.writeFile(h.file, 'Version requiring review');
  h.electron.dialog.showMessageBox = async () => {
    await fs.unlink(h.file);
    await fs.writeFile(h.file, 'A different replacement during approval');
    return {response:2};
  };
  await assert.rejects(h.action('ask', {text:'Review'}), /Could not/);
  assert.equal(h.application.answers.state.requestPreview, undefined);
  assert.equal(h.calls.length, 0);
  assert.equal(h.chat().attachments[0].text, 'Original text');
});
