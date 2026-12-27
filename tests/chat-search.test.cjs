const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const panelDOM = require('./helpers/panel-dom.cjs');

test('search indexes parked messages once, updates the stream alone and mounts only the requested match', () => {
  const { window, document } = panelDOM();
  const $ = id => document.getElementById(id);
  const CSS = { highlights:new Map() };
  class Highlight extends Set {
    constructor(...ranges) { super(ranges); }
  }
  document.createRange = () => ({
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
    setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; },
    getClientRects() { return []; },
  });
  const script = require.resolve('../src/renderer/panel/chat-search.js');
  vm.runInNewContext(fs.readFileSync(script, 'utf8'), {window, document, Node:window.Node, Highlight, CSS});
  const messages = ['No result', 'Hidden target', 'Other', 'Visible target'].map(text => ({ role:'assistant', text }));
  const rows = messages.map(() => document.createElement('article'));
  const list = $('messages');
  list.replaceChildren(...rows);
  const read = [], mounted = [];
  function body(index) {
    const element = document.createElement('div');
    element.className = 'markdown';
    element.textContent = messages[index].text;
    return element;
  }
  rows[3].append(body(3));
  const search = window.createArtemioChatSearch({
    $, getSession:() => ({messages}), getLocale:() => 'en',
    t:(key,args) => args ? args.current + '/' + args.total : key,
    rowBody(index) { read.push(index); return body(index); },
    reveal(row) {
      const index = rows.indexOf(row);
      mounted.push(index);
      row.append(body(index));
      search.refresh(row, index);
    },
  });
  $('chat-search-input').select = () => {};
  search.open();
  $('chat-search-input').value = 'target';
  search.update(true);
  assert.deepEqual(read, [0,1,2]);
  assert.deepEqual(mounted, [1]);
  assert.equal($('chat-search-count').textContent, '1/2');
  search.release(1);
  rows[1].replaceChildren();
  assert.equal(CSS.highlights.get('chat-match').size, 1);
  messages[3].text += ' TARGET';
  rows[3].replaceChildren(body(3));
  search.update(false, 3);
  assert.equal($('chat-search-count').textContent, '1/3');
  $('chat-search-prev').onclick();
  assert.equal($('chat-search-count').textContent, '3/3');
  $('chat-search-next').onclick();
  assert.deepEqual(mounted, [1,1]);
  assert.deepEqual(read, [0,1,2]);
  search.close();
  assert.equal(CSS.highlights.size, 0);
});
