window.createArtemioPrompterGenerator = function createGenerator({ $, act, t, getState, providerName, onUse, onMode }) {
  const panel = $('prompter-generator');
  const manual = $('prompter-manual-mode');
  const ai = $('prompter-ai-mode');
  const picker = $('prompter-files');
  const add = $('prompter-add-files');
  const list = $('prompter-source-list');
  const brief = $('prompter-brief');
  const generate = $('prompter-generate');
  const cancel = $('prompter-cancel');
  const status = $('prompter-generation-status');
  const preview = $('prompter-preview');
  const draft = $('prompter-draft');
  const use = $('prompter-use');
  const visuals = $('prompter-visuals');
  const option = $('prompter-visual-option');
  const privacy = $('prompter-privacy');
  let includeVisuals = true;
  let sources = [], pending, notice, language;

  function select(active) {
    panel.hidden = !active;
    $('prompter-manual').hidden = active;
    ai.setAttribute('aria-pressed', String(active));
    manual.setAttribute('aria-pressed', String(!active));
    onMode();
    if (active) render();
  }

  function reset() {
    pending = notice = undefined;
    sources = [];
    includeVisuals = true;
    list.replaceChildren();
    brief.value = draft.value = '';
    preview.hidden = true;
    manual.disabled = false;
    select(false);
  }

  // A PDF may be the deck itself or just background documentation.
  function asSlides(source) {
    return source.asSlides ?? (!source.pdf || !sources.some(item => item.slides && !item.pdf));
  }

  function renderFiles() {
    language = document.documentElement.lang;
    list.replaceChildren();
    for (const source of sources) {
      const row = document.createElement('li');
      row.innerHTML = window.ArtemioFileIcon(source.name);
      const name = document.createElement('bdi');
      name.textContent = name.title = source.name;
      row.append(name);
      if (source.slides) {
        const label = document.createElement('label');
        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.checked = asSlides(source);
        toggle.onchange = () => { source.asSlides = toggle.checked; notice = undefined; render(); };
        label.append(toggle, t('Slides ({count})', { count: source.slides.length }));
        label.title = t('Write a passage for each slide');
        row.append(label);
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      window.ArtemioControls.labelButton(remove, t('Remove “{name}”', { name: source.name }));
      remove.onclick = () => {
        sources.splice(sources.indexOf(source), 1);
        notice = undefined;
        renderFiles();
        render();
        add.focus();
      };
      row.append(remove);
      if (source.error) {
        const error = document.createElement('small');
        error.textContent = ArtemioI18n.renderMessage(t, source.error);
        row.append(error);
      }
      list.append(row);
    }
  }

  function render() {
    if (panel.hidden) return;
    if (language !== document.documentElement.lang) renderFiles();
    const state = getState();
    const busy = !!pending;
    manual.disabled = add.disabled = brief.disabled = busy;
    list.toggleAttribute('inert', busy);
    $('prompter-sources').hidden = $('prompter-generate-tools').hidden = !preview.hidden;
    const decks = sources.filter(item => item.file && asSlides(item));
    const model = state.models?.find(item => item.model === (state.selectedModel || state.session.codexTarget?.model));
    const textOnly = model?.inputModalities && !model.inputModalities.includes('image');
    option.hidden = busy || !decks.length;
    option.title = t(textOnly ? 'Select a model that accepts images.' : 'Analyze images, charts and diagrams on slides');
    visuals.disabled = !!textOnly;
    visuals.checked = includeVisuals && !textOnly;
    const withImages = decks.length && visuals.checked;
    privacy.hidden = !preview.hidden || busy;
    privacy.textContent = t(withImages ? 'AI receives text, slide images and your preferences.' :
      decks.length && textOnly ? 'This model only accepts text.' : 'AI receives the file text and your preferences.');
    generate.hidden = busy;
    cancel.hidden = !busy;
    const blocked = !state.connected ? t('Connect to {provider} first.', { provider: providerName(state.selectedProvider) }) :
      state.busy || state.requesting || state.connecting || state.live || state.capturing ? t('Wait for the current operation to finish.') : '';
    const invalid = (sources.some(item => item.slides && !(withImages && asSlides(item)) && !item.slides.some(page => page.trim())) &&
        'No readable text found.') ||
      (withImages && decks.reduce((sum, item) => sum + item.file.size, 0) > 64 * 1024 * 1024 &&
        'Use up to 64 MB of slides or turn off visual analysis.');
    const message = pending?.label || invalid || notice;
    generate.disabled = busy || !!blocked || !!invalid || !sources.length || sources.some(item => item.error);
    status.textContent = message ? ArtemioI18n.renderMessage(t, message) : blocked;
    status.hidden = !preview.hidden || !status.textContent;
    status.classList.toggle('warning', !busy);
    use.textContent = t($('prompter-input').value.trim() ? 'Replace script' : 'Use script');
  }

  async function addFiles(files) {
    if (pending || !files.length || (!panel.hidden && !preview.hidden)) return;
    preview.hidden = true;
    const sessionId = getState().session.id;
    const request = pending = { label: 'Reading file…' };
    notice = undefined;
    select(true);
    // Keep extraction sequential so a batch of scans runs only one OCR job at a time.
    let length = sources.reduce((sum, item) => sum + (item.length || 0), 0);
    for (const file of Array.from(files)) {
      const result = await window.artemio.readTeleprompterFile(sessionId, file, true).catch(() => null);
      if (request !== pending) return;
      const { name } = file;
      const { text, slides } = result || {};
      const size = slides ? slides.join('\n').length : text?.length;
      if (!size && !slides?.length) {
        sources.push({ name, error: result?.notice || 'Could not read the file. Check that it is readable and try again.' });
      } else if (length + size > 100_000) {
        sources.push({ name, error: 'Use up to 100,000 characters across all files.' });
      } else {
        sources.push({ name, text, slides, length: size, pdf: /\.pdf$/i.test(name), file: slides && file });
        length += size;
      }
      renderFiles();
    }
    pending = undefined;
    render();
    list.querySelector('small')?.scrollIntoView?.({ block: 'nearest' });
  }

  manual.onclick = () => { select(false); $('prompter-input').focus(); };
  ai.onclick = () => select(true);
  visuals.onchange = () => { includeVisuals = visuals.checked; notice = undefined; render(); };
  add.onclick = () => picker.click();
  picker.onchange = () => {
    void addFiles(picker.files);
    picker.value = '';
  };
  generate.onclick = async () => {
    if (generate.disabled) return;
    const sessionId = getState().session.id;
    const slides = [], documents = [], decks = [];
    const withImages = !option.hidden && visuals.checked;
    const request = pending = { label: withImages ? 'Analyzing slides and writing speech…' : 'Writing speech…', sessionId };
    notice = undefined;
    render();
    for (const source of sources) {
      if (source.slides && asSlides(source)) {
        slides.push(...source.slides);
        if (withImages) {
          // Read the original browser File snapshot. Never pass a local path to an action.
          const bytes = await source.file.arrayBuffer().catch(() => null);
          if (request !== pending) return;
          if (!bytes) {
            pending = undefined;
            notice = 'Could not read the file. Check that it is readable and try again.';
            return render();
          }
          decks.push({ extension: source.name.split('.').pop().toLowerCase(), count: source.slides.length, bytes: new Uint8Array(bytes) });
        }
      } else documents.push(source.text ?? source.slides.join('\n'));
    }
    const result = await act('teleprompter-generate', { sessionId, slides, documents, brief: brief.value,
      ...(decks.length && { decks }) });
    if (request !== pending) return;
    pending = undefined;
    if (result?.value) {
      draft.value = result.value;
      draft.setSelectionRange?.(0, 0);
      preview.hidden = false;
      use.disabled = false;
    } else notice = result?.notice || result?.error;
    render();
    if (!preview.hidden && !$('teleprompter').hidden) {
      if (document.activeElement === document.body || panel.contains(document.activeElement)) draft.focus();
      draft.scrollTop = 0;
    }
  };
  cancel.onclick = () => {
    if (pending?.sessionId) void act('teleprompter-cancel', pending.sessionId);
    pending = undefined;
    render();
  };
  $('prompter-back').onclick = () => {
    preview.hidden = true;
    render();
    brief.focus();
  };
  draft.oninput = () => { use.disabled = !draft.value.trim(); };
  use.onclick = () => {
    const value = draft.value.trim();
    if (!value) return;
    reset();
    onUse(value);
  };

  return {
    addFiles, render, reset,
    focus() { (!preview.hidden ? draft : pending ? cancel : add).focus(); },
    get active() { return !panel.hidden; },
    get busy() { return !!pending || !preview.hidden; },
  };
};
