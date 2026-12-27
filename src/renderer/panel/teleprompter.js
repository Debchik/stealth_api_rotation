window.createArtemioTeleprompter = function createTeleprompter({ $, act, t, getState, providerName }) {
  const panel = $('teleprompter');
  const toggle = $('prompter-toggle');
  const input = $('prompter-input');
  const file = $('prompter-file');
  const done = $('prompter-done');
  const text = $('prompter-text');
  const play = $('prompter-play');
  const speed = $('prompter-speed');
  const status = $('prompter-status');
  const tooLong = 'Use a shorter excerpt of up to 100,000 characters.';
  const limit = Number(input.getAttribute('maxlength'));
  let sessionId, open = false, importing, notice, language;
  let frame, fontSize = 18, zoom = 100, pendingTop;
  let documents = [], styles = [], plain = false, previous = '', loading = false;
  const follow = $('prompter-follow');
  const layout = $('prompter-layout');
  const highlight = $('prompter-highlight');
  const listening = $('prompter-listening');
  const wordModifier = ({ windows, linux }) => windows || linux ? 'Control' : 'Alt';
  const paste = window.ArtemioPrompterPaste;
  const generator = window.createArtemioPrompterGenerator({
    $, act, t, getState, providerName, onMode: updateEditor,
    onUse(value) {
      documents = [];
      styles = [];
      plain = false;
      input.value = value;
      changeText();
      showReader();
    },
  });
  const pageMode = () => documents.length > 0 && !plain;
  const pages = window.createArtemioPrompterPages({ text, act,
    onLoad() {
      loading = false;
      if (pendingTop != null) text.scrollTop = pendingTop;
      pendingTop = undefined;
      measure();
    },
    onError() {
      notice = 'Could not display the pages. Showing text instead.';
      plain = true;
      edit(false);
    },
  });
  const voice = window.ArtemioPrompterSpeech.create({
    act, onWords: pages.advance,
    onState(label) {
      const active = !!label;
      follow.setAttribute('aria-pressed', String(active));
      play.hidden = speed.hidden = $('prompter-rate').hidden = active;
      highlight.hidden = listening.hidden = !active;
      listening.textContent = label ? t(label) : '';
      text.classList.toggle('following', active);
      text.title = active ? t('Click a word to continue reading from there.') : '';
      if (active) {
        const modifier = wordModifier(getState());
        text.setAttribute('aria-keyshortcuts', `${modifier}+ArrowLeft ${modifier}+ArrowRight Space`);
      } else {
        text.removeAttribute('aria-keyshortcuts');
        pages.clearMark();
      }
    },
    onError(message) { notice = message; updateEditor(); },
  });

  follow.onclick = () => {
    if (voice.active) return voice.stop();
    pause();
    notice = undefined;
    if (pages.begin(input.value)) void voice.start(sessionId);
    else notice = 'Switch to text view to follow the words in a scan.';
    updateEditor();
  };
  highlight.onclick = () => {
    const enabled = highlight.getAttribute('aria-pressed') !== 'true';
    highlight.setAttribute('aria-pressed', String(enabled));
    pages.setHighlight(enabled);
  };
  layout.onclick = () => {
    plain = !plain;
    notice = undefined;
    edit(false);
    void save();
  };
  text.onclick = event => {
    if (voice.active && window.getSelection()?.isCollapsed) {
      voice.reset();
      pages.anchor(event.clientX, event.clientY, true);
    }
  };

  function stop() {
    voice.stop();
    pause();
  }

  function save() {
    // The editor is a local draft. Never feed an incoming streaming snapshot
    // back into the field while the user is typing in this chat.
    return act('save-teleprompter', { sessionId, text: input.value, open, ...(documents.length || styles.length ? { documents, styles, plain } : {}) });
  }

  function updatePlayback() {
    const playing = frame != null;
    const label = play.disabled ? 'The whole script is visible' : playing ? 'Pause auto-scroll' : 'Start auto-scroll';
    window.ArtemioControls.labelButton(play, t(label));
    $('prompter-start-icon').toggleAttribute('hidden', playing);
    $('prompter-pause-icon').toggleAttribute('hidden', !playing);
  }

  function pause() {
    if (frame == null) return;
    cancelAnimationFrame(frame);
    frame = undefined;
    updatePlayback();
  }

  function measure() {
    follow.disabled = loading;
    play.disabled = loading || text.scrollHeight <= text.clientHeight;
    if (play.disabled) pause();
    updatePlayback();
  }

  play.onclick = () => {
    if (voice.active || play.disabled) return;
    if (frame != null) return pause();
    if (text.scrollTop >= text.scrollHeight - text.clientHeight - 1) text.scrollTop = 0;
    // Keep fractional pixels between frames, even on high refresh rate displays.
    let previous, position = text.scrollTop;
    function scroll(now) {
      const elapsed = Math.min(100, now - (previous ?? now));
      previous = now;
      position += elapsed * 16 * Number(speed.value) / 1000;
      text.scrollTop = position;
      if (position >= text.scrollHeight - text.clientHeight) return pause();
      frame = requestAnimationFrame(scroll);
    }
    frame = requestAnimationFrame(scroll);
    updatePlayback();
  };
  $('prompter-rewind').onclick = () => {
    pause();
    voice.reset();
    pages.rewind();
    text.scrollLeft = text.scrollTop = 0;
  };
  text.onwheel = text.onpointerdown = pause;
  text.onblur = () => {
    if (highlight.getAttribute('aria-pressed') === 'false') pages.clearMark();
  };
  text.onkeydown = event => {
    if (event.defaultPrevented || event.isComposing || event.shiftKey || event.metaKey) return;
    if (event.ctrlKey || event.altKey) {
      const modifier = event.ctrlKey ? 'Control' : 'Alt';
      if (voice.active && !(event.ctrlKey && event.altKey) && modifier === wordModifier(getState()) &&
          (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        voice.reset();
        pages.moveWord(event.key === 'ArrowLeft' ? -1 : 1);
      }
      return;
    }
    if (event.key === ' ') {
      event.preventDefault();
      if (!event.repeat) { if (voice.active) voice.stop(); else play.click(); }
    } else if (['ArrowDown', 'ArrowUp', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) pause();
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  if (typeof ResizeObserver === 'function') new ResizeObserver(measure).observe(text);

  speed.oninput = () => {
    const label = Number(speed.value).toLocaleString(document.documentElement.lang) + '×';
    $('prompter-rate').textContent = label;
    speed.setAttribute('aria-valuetext', label);
  };
  function resize(delta) {
    const progress = text.scrollTop / Math.max(1, text.scrollHeight - text.clientHeight);
    pause();
    if (pageMode()) {
      zoom += delta * 12.5;
      text.style.setProperty('--page-zoom', zoom + '%');
    } else {
      fontSize += delta;
      text.style.fontSize = fontSize + 'px';
    }
    text.scrollTop = progress * (text.scrollHeight - text.clientHeight);
    $('prompter-smaller').disabled = pageMode() ? zoom <= 100 : fontSize <= 14;
    $('prompter-larger').disabled = pageMode() ? zoom >= 350 : fontSize >= 36;
    if (voice.active) pages.show();
    measure();
  }
  $('prompter-smaller').onclick = () => resize(-2);
  $('prompter-larger').onclick = () => resize(2);

  function updateEditor() {
    $('prompter-ai-mode').disabled = $('prompter-import').disabled = !!importing;
    $('prompter-hint').textContent = t(documents.length ? 'Editing the imported text removes its page formatting.' :
      getState()?.session?.incognito ? 'The script stays in this chat until you close it. It isn’t sent to AI.' :
      'Saved with this chat. The script isn’t sent to AI.');
    done.disabled = !input.value.trim() || !!importing;
    const message = importing ? t('Reading file…') : ArtemioI18n.renderMessage(t, notice);
    status.hidden = generator.active || !message;
    status.textContent = message;
  }

  function edit(editing) {
    stop();
    pendingTop = undefined;
    $('prompter-editor').hidden = !editing;
    $('prompter-reader').hidden = editing;
    layout.hidden = !documents.length && !styles.length;
    window.ArtemioControls.labelButton(layout, t(documents.length ? 'Show original pages' : 'Show pasted formatting'));
    layout.setAttribute('aria-pressed', String(!plain));
    text.classList.toggle('with-pages', pageMode());
    if (!editing) {
      loading = pageMode();
      void pages.render(input.value, sessionId, loading ? documents : [], plain ? [] : styles);
      text.scrollLeft = text.scrollTop = 0;
      resize(0);
    } else pages.clear();
    updateEditor();
    measure();
  }

  $('prompter-edit').onclick = () => {
    notice = undefined;
    edit(true);
    input.focus();
  };
  function showReader() {
    notice = undefined;
    edit(false);
    text.focus();
  }
  done.onclick = showReader;
  input.oninput = () => changeText();
  function changeText(added = []) {
    notice = undefined;
    // Keep an imported page intact when adding notes before or after it.
    if (documents.length) {
      let offset = 0;
      documents = documents.flatMap(doc => {
        const original = previous.slice(doc.start, doc.end);
        const start = input.value.indexOf(original, offset);
        if (start < 0) return [];
        offset = start + original.length;
        return [{ id: doc.id, start, end: offset }];
      });
    }
    styles = [...paste.move(styles, previous, input.value), ...added].sort((a, b) => a.start - b.start).slice(0, 1000);
    previous = input.value;
    updateEditor();
    void save();
  }
  input.onpaste = event => {
    const pasted = event.clipboardData?.getData('text/plain');
    if (pasted && input.value.length + pasted.length - (input.selectionEnd - input.selectionStart) > limit) {
      event.preventDefault();
      notice = tooLong;
      updateEditor();
      return;
    }
    if (!pasted || event.clipboardData.files?.length) return;
    const rtf = event.clipboardData.getData('text/rtf');
    if (!input.value && rtf?.startsWith('{\\rtf') && !importing) {
      event.preventDefault();
      void addFiles([new window.File([rtf], 'clipboard.rtf')]);
      return;
    }
    const value = pasted.replace(/\r\n?/g, '\n');
    const runs = paste.read(event.clipboardData.getData('text/html'), value, input.selectionStart);
    if (!runs.length) return;
    event.preventDefault();
    input.setRangeText(value, input.selectionStart, input.selectionEnd, 'end');
    plain = false;
    changeText(runs);
  };

  async function addFiles(files) {
    if (importing || !files.length) return;
    stop();
    if (generator.active || files.length > 1) {
      if ($('prompter-editor').hidden) edit(true);
      return generator.addFiles(files);
    }
    const request = importing = window.artemio.readTeleprompterFile(sessionId, files[0]);
    updateEditor();
    const result = await request.catch(() => null);
    if (request !== importing) return;
    importing = undefined;
    if (!result?.text) {
      notice = result?.notice || 'Could not read the file. Check that it is readable and try again.';
      return updateEditor();
    }
    // Append to the latest draft, including edits made while OCR was running.
    const empty = !input.value.trim();
    const next = empty ? result.text : input.value + '\n\n' + result.text;
    if (next.length > limit) {
      notice = tooLong;
      return updateEditor();
    }
    notice = result.notice;
    if (result.documentId) {
      documents.push({ id: result.documentId, start: next.length - result.text.length, end: next.length });
      plain = false;
    }
    previous = input.value = next;
    void save();
    edit(!empty && !$('prompter-editor').hidden);
  }

  $('prompter-import').onclick = () => file.click();
  file.onchange = () => {
    void addFiles(file.files);
    file.value = '';
  };

  function show(visible) {
    if (!visible) stop();
    panel.hidden = !visible;
    toggle.setAttribute('aria-expanded', String(visible));
    if (visible) measure();
  }
  function focus() {
    if ($('prompter-editor').hidden) text.focus();
    else if (generator.active) generator.focus();
    else input.focus();
  }
  toggle.onclick = () => {
    open = !open;
    show(open);
    if (input.value.trim()) void save();
    if (open) focus();
  };

  function render(state, view) {
    const { session } = state;
    if (!session) return;
    if (sessionId !== session.id) {
      stop();
      sessionId = session.id;
      importing = notice = undefined;
      const script = session.teleprompter;
      input.value = typeof script?.text === 'string' ? script.text : '';
      documents = Array.isArray(script?.documents) ? script.documents.slice() : [];
      styles = Array.isArray(script?.styles) ? script.styles : [];
      plain = script?.plain === true;
      previous = input.value;
      open = !!input.value && script.open === true;
      text.textContent = '';
      generator.reset();
      edit(!input.value);
    }
    toggle.hidden = view !== 'chat' || !!state.mini;
    const visible = open && !toggle.hidden && !state.compact;
    if (visible === panel.hidden) show(visible);
    generator.render();
    if (language !== document.documentElement.lang) {
      language = document.documentElement.lang;
      speed.oninput();
      updatePlayback();
      updateEditor();
    }
  }

  function readingPosition() {
    if (!open || !input.value) return;
    const editing = !$('prompter-editor').hidden;
    const top = editing ? input.scrollTop : pendingTop ?? text.scrollTop;
    return { top, editing, fontSize, zoom, speed: Number(speed.value) };
  }

  function restorePosition(position) {
    if (!position || !open || !input.value) return;
    ({ fontSize, zoom } = position);
    speed.value = String(position.speed);
    speed.oninput();
    if (position.editing) {
      edit(true);
      input.scrollTop = position.top;
    } else {
      if (!$('prompter-editor').hidden) edit(false);
      resize(0);
      if (loading) pendingTop = position.top;
      else text.scrollTop = position.top;
    }
  }

  function privateFocus(editing) {
    const { preferences } = getState();
    if (preferences.contentProtection && preferences.noFocusWhenPrivate) void act('focus-teleprompter', editing);
  }
  for (const field of [input, $('prompter-brief'), $('prompter-draft')]) {
    field.onpointerdown = () => privateFocus(true);
    field.onblur = () => privateFocus(false);
  }
  return { render, focus, addFiles, readingPosition, restorePosition,
    get importing() { return !!importing || (generator.active && generator.busy); } };
};
