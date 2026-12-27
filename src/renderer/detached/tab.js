const scroller = document.querySelector('main');
const rows = document.getElementById('rows');
const empty = document.getElementById('empty');
let previous = [], locale, clock;

function followLatest(change) {
  const follow = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 50 && window.getSelection().isCollapsed;
  change();
  if (follow) scroller.scrollTop = scroller.scrollHeight;
}

function renderRow(row, index) {
  const old = previous[index];
  if (old && old.text === row.text && old.label === row.label && old.at === row.at && old.answer === row.answer &&
      JSON.stringify(old.images) === JSON.stringify(row.images)) return;
  const article = document.createElement('article');
  const label = document.createElement('strong');
  label.textContent = row.label;
  article.append(label);
  if (Number.isFinite(row.at)) {
    const time = document.createElement('time');
    time.textContent = clock.format(row.at * 1000);
    article.append(time);
  }
  for (const preview of row.images || []) {
    const image = document.createElement('img');
    image.src = preview;
    image.alt = '';
    article.append(image);
  }
  const body = document.createElement('div');
  if (row.answer) {
    article.className = 'assistant';
    body.replaceChildren(window.DOMPurify.sanitize(window.marked.parse(row.text), {
      RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ['img', 'iframe', 'style', 'form', 'input', 'button'],
    }));
    window.renderArtemioMath?.(body);
  } else body.textContent = row.text;
  article.append(body);
  if (rows.children[index]) rows.children[index].replaceWith(article);
  else rows.append(article);
}

const form = document.querySelector('form');
const input = form.querySelector('textarea');
const listen = document.getElementById('listen');
const send = document.getElementById('send');
const statusLine = form.querySelector('p');
let controls, pending = false, failed = false;
function refresh() {
  if (!controls) return;
  const t = ArtemioI18n.translator(controls.locale);
  listen.textContent = t(controls.listening ? 'Pause' : 'Listen');
  listen.setAttribute('aria-pressed', String(!!controls.listening));
  listen.disabled = pending || controls.disabled || controls.audioDisabled;
  send.disabled = listen.disabled || controls.sendDisabled || !input.value.trim();
  input.placeholder = t('Your question');
  input.setAttribute('aria-label', input.placeholder);
  statusLine.hidden = !failed && !controls.pendingFiles;
  statusLine.textContent = controls.pendingFiles ? t('Send or remove pending attachments in the panel.') :
    failed ? t('Something went wrong. Try again.') : '';
}
async function run(name) {
  const text = input.value;
  pending = true;
  refresh();
  try {
    failed = !await window.tab.command(name, name === 'send' ? text : undefined);
    if (!failed && name === 'send' && input.value === text) input.value = '';
  } catch { failed = true; }
  finally { pending = false; refresh(); }
}
input.oninput = () => { failed = false; refresh(); };
input.onkeydown = event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  if (!send.disabled) form.requestSubmit();
};
listen.onclick = () => run('listen');
form.onsubmit = event => { event.preventDefault(); if (!send.disabled) void run('send'); };

window.tab.onContent(content => followLatest(() => {
  controls = content;
  refresh();
  if (locale !== content.locale) {
    locale = content.locale;
    ArtemioI18n.localizeDocument(document, locale);
    document.body.hidden = false;
    clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
    previous = [];
  }
  document.title = content.title + ' · Artёmio';
  document.getElementById('title').textContent = content.title;
  document.getElementById('privacy').toggleAttribute('hidden', !content.locked);
  empty.hidden = content.rows.length > 0;
  empty.textContent = content.empty;
  content.rows.forEach(renderRow);
  while (rows.childElementCount > content.rows.length) rows.lastElementChild.remove();
  previous = content.rows;
}));
window.tab.onAnswer(({ index, text }) => {
  if (!previous[index]?.answer) return;
  const next = { ...previous[index], text };
  followLatest(() => renderRow(next, index));
  previous[index] = next;
});
document.getElementById('dock').onclick = () => window.tab.dock();
