window.ArtemioKeyboard = (() => {
  // The settings editor and the in-window reference use the same labels.
  const SHORTCUT_LABELS = {
    sessionToggle: 'Start or end a session',
    visibility: 'Show / hide Artёmio',
    notepad: 'Show / hide my notes',
    hideWindows: 'Hide / show all windows',
    restoreInteraction: 'Restore panel interaction',
    clickThrough: 'Click through answer text',
    moveLeft: 'Move left',
    moveRight: 'Move right',
    moveUp: 'Move up',
    moveDown: 'Move down',
    focus: 'Type a question',
    listen: 'Listen / pause',
    screenshot: 'Queue screenshot',
    assist: 'Send',
    transcribeMode: 'Transcribe mode',
    screenTranscript: 'Quick Assist',
    new: 'New chat',
    findChat: 'Find in chat',
    commandPalette: 'Command palette',
    previousAnswer: 'Previous reply',
    nextAnswer: 'Next reply',
    replayAnswer: 'Replay latest answer',
    scrollUp: 'Scroll up',
    scrollDown: 'Scroll down',
  };
  const controls = 'button, input:not([type=hidden]), textarea, select, summary, a[href], [tabindex="0"]';

  function available(element) {
    return !element.closest('[hidden], [inert]') && !element.matches(':disabled') &&
      (!element.checkVisibility || element.checkVisibility({ visibilityProperty: true }));
  }

  function focusArea(areas, direction) {
    const active = document.activeElement;
    // A settings tab belongs to its own region, nested inside the page.
    const roots = areas.map(([selector]) => document.querySelector(selector));
    let current = -1;
    roots.forEach((root, index) => {
      if (root?.contains(active) && (current < 0 || roots[current].contains(root))) current = index;
    });
    if (current < 0 && direction < 0) current = 0;
    for (let step = 1; step <= areas.length; step++) {
      const index = (current + step * direction + areas.length) % areas.length;
      const root = roots[index];
      if (!root || !available(root)) continue;
      const preferred = areas[index][1];
      const first = selector => Array.from(root.querySelectorAll(selector)).find(available);
      const target = (preferred && first(preferred)) || first(controls) || (root.hasAttribute('tabindex') && root);
      if (target) {
        target.focus();
        if (document.activeElement === target) return;
      }
    }
  }

  function horizontalKeys(event, selector) {
    if (event.shiftKey || !event.target.matches?.('button')) return;
    const bar = event.target.closest(selector);
    if (!bar) return;
    if (event.key === 'ArrowDown' && event.target.matches('[aria-haspopup="menu"], [aria-expanded="false"]')) {
      event.preventDefault();
      if (!event.repeat) event.target.click();
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(bar.querySelectorAll('button')).filter(available);
    const index = buttons.indexOf(event.target);
    if (index < 0) return;
    event.preventDefault();
    const right = document.documentElement.dir === 'rtl' ? -1 : 1;
    const step = event.key === 'ArrowRight' ? right : -right;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (index + step + buttons.length) % buttons.length;
    buttons[next].focus();
  }

  function install({ areas, horizontal, t, getState, blocked, hints, prepareHelp = show => show() }) {
    const help = document.createElement('dialog');
    help.id = 'keyboard-help';
    help.setAttribute('aria-labelledby', 'keyboard-title');
    help.setAttribute('closedby', 'any');
    help.innerHTML = `
      <div class="keyboard-heading">
        <h2 id="keyboard-title"></h2>
        <button type="button">Esc</button>
      </div>
      <div class="keyboard-list" tabindex="0" role="region" aria-labelledby="keyboard-title">
        <dl></dl>
        <h3></h3>
        <dl></dl>
      </div>`;
    document.body.append(help);
    const close = help.querySelector('button');
    close.onclick = () => help.close();
    const [navigation, shortcuts] = help.querySelectorAll('dl');

    function row(list, label, keys) {
      const title = document.createElement('dt');
      title.textContent = label;
      const description = document.createElement('dd');
      const badge = document.createElement('kbd');
      badge.textContent = keys;
      description.append(badge);
      list.append(title, description);
    }

    function show() {
      const state = getState();
      if (!state || document.querySelector('dialog[open]')) return;
      const bindings = state.preferences.shortcuts || {};
      const format = key => ArtemioI18n.formatShortcut(key, state);
      help.querySelector('h2').textContent = t('Keyboard navigation');
      close.setAttribute('aria-label', t('Close'));
      navigation.replaceChildren();
      if (bindings.commandPalette) row(navigation, t('Command palette'), format(bindings.commandPalette));
      row(navigation, t('Move between areas'), 'F6 / Shift+F6');
      row(navigation, t('Move between controls'), 'Tab / Shift+Tab');
      row(navigation, t('Move along a toolbar or list'), '← →  ↑ ↓');
      row(navigation, t('First or last item'), 'Home / End');
      row(navigation, t('Activate a control'), 'Enter / Space');
      row(navigation, t('Close or go back'), 'Esc');
      row(navigation, t('Keyboard navigation'), 'F1');
      for (const [label, keys] of hints?.(state) || []) row(navigation, t(label), keys);
      help.querySelector('h3').textContent = t('Keyboard shortcuts');
      shortcuts.replaceChildren();
      for (const [name, chord] of Object.entries(bindings)) {
        if (!chord || name === 'commandPalette') continue;
        const label = name.startsWith('quickReply') ? t('Quick reply {index}', { index: name.slice(10) })
          : t(SHORTCUT_LABELS[name] || name);
        row(shortcuts, label, format(chord));
      }
      help.showModal();
      const list = help.querySelector('.keyboard-list');
      list.scrollTop = 0;
      list.focus();
      return help;
    }

    const trigger = document.querySelector('[data-keyboard-help]');
    if (trigger) {
      trigger.setAttribute('aria-haspopup', 'dialog');
      trigger.setAttribute('aria-keyshortcuts', 'F1');
      trigger.onclick = () => prepareHelp(show);
    }
    document.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || blocked?.()) return;
      if (event.key !== 'F1' && event.key !== 'F6' && !event.target.matches?.('button')) return;
      if (event.key === 'F1' && !event.shiftKey) {
        if (!help.open && document.querySelector('dialog[open]')) return;
        event.preventDefault();
        if (!event.repeat) {
          if (help.open) help.close();
          else prepareHelp(show);
        }
        return;
      }
      if (document.querySelector('dialog[open]')) return;
      if (event.key === 'F6') {
        event.preventDefault();
        if (typeof document.body.hidePopover === 'function') document.querySelector(':popover-open')?.hidePopover();
        focusArea(areas, event.shiftKey ? -1 : 1);
      } else if (horizontal) horizontalKeys(event, horizontal);
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden && help.open) help.close(); });
  }

  return { install, available, SHORTCUT_LABELS };
})();
