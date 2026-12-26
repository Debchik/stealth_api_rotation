window.installArtemioDashboardNavigation = function installDashboardNavigation({ $, t, getState, blocked, showPage, settingsSearch }) {
  window.ArtemioKeyboard.install({
    t, getState, blocked,
    hints(state) {
      const { formatShortcut } = ArtemioI18n;
      const find = formatShortcut('CommandOrControl+F', state);
      if (formatShortcut(state.preferences.shortcuts?.commandPalette, state).toLowerCase() === find.toLowerCase()) return [];
      return [['Search chats by title', find], ['Search history', find], ['Find a setting', find], ['Search themes', find]];
    },
    horizontal: '.titlebar, .settings-tabs, #theme-filters, #setup-steps',
    areas: [
      ['.titlebar'],
      ['#dashboard-sidebar', '[data-page][aria-current]'],
      ['.settings-tabs', '[data-settings][aria-current]'],
      ['main', '#start, #history-search, #materials-select, #mode-select, [data-settings-page]:not([hidden]) :is(input, select, button, summary)'],
    ],
  });

  function plainKey(event) {
    return !event.defaultPrevented && !event.isComposing && !event.metaKey && !event.ctrlKey &&
      !event.altKey && !event.shiftKey && !blocked() && !event.target.closest('[hidden], [inert]');
  }

  // Keep the native tab order and activation. Arrow keys move focus only,
  // including when a group is repopulated by a state update.
  function bindGroup(group, selector, { search, wrap } = {}) {
    const items = () => [...group.querySelectorAll(selector)].filter(window.ArtemioKeyboard.available);
    group.addEventListener('keydown', event => {
      if (!plainKey(event)) return;
      const { key, target } = event;
      if (search && key === 'Escape') {
        event.preventDefault();
        search.focus();
        return;
      }
      if (target.type === 'radio') return;
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
      const choices = items();
      const current = choices.indexOf(target);
      if (current < 0) return;
      event.preventDefault();
      let next = current + (key === 'ArrowUp' ? -1 : 1);
      if (key === 'Home') next = 0;
      if (key === 'End') next = choices.length - 1;
      if (wrap) next = (next + choices.length) % choices.length;
      if (next < 0) search?.focus();
      else choices[next]?.focus();
    });
    search?.addEventListener('keydown', event => {
      if (!plainKey(event) || !['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key)) return;
      const item = items().at(event.key === 'ArrowUp' ? -1 : 0);
      if (!item) return;
      event.preventDefault();
      if (!event.repeat) item.focus();
    });
  }
  bindGroup($('dashboard-sidebar'), '[data-page]', { wrap: true });
  bindGroup($('theme-gallery'), 'input', { search: $('theme-search') });
  bindGroup($('history-list'), '[data-session], [data-history-select]', { search: $('history-search') });
  bindGroup($('shortcut-fields'), '[data-shortcut]');
  for (const id of ['start-context', 'context-list', 'profile-memory-list', 'knowledge-list', 'transfer-options', 'theme-transfer-options']) {
    bindGroup($(id), 'input[type=checkbox], summary');
  }
  for (const editor of ['text-editor', 'profile-memory-editor', 'material-profile-editor']) {
    $(editor).addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !plainKey(event) || event.repeat) return;
      event.preventDefault();
      // These editors autosave. Esc follows Done and keeps unsaved changes on failure.
      $(editor).requestSubmit();
    });
  }

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey || blocked() ||
        !(event.metaKey || event.ctrlKey) || (event.metaKey && event.ctrlKey) ||
        (event.code !== 'KeyF' && event.key?.toLowerCase() !== 'f') || document.querySelector('dialog[open]')) return;
    const state = getState();
    if (!state || state.permissionsOnboarding) return;
    const { formatShortcut } = ArtemioI18n;
    const palette = formatShortcut(state.preferences.shortcuts?.commandPalette, state);
    if (palette.toLowerCase() === formatShortcut(event.metaKey ? 'Command+F' : 'Control+F', state).toLowerCase()) return;
    const search = document.querySelector('#page-settings:not([hidden]) [data-settings-page=appearance]:not([hidden]) #theme-search') ||
      document.querySelector('.page:not([hidden]) input[type=search]:not(:disabled)');
    if (!search || search.closest('[hidden]')) return;
    event.preventDefault();
    if (search === $('provider-chat-search') && !$('provider-chats').open) showPage('provider-chats');
    search.focus();
    search.select();
    if (search === $('settings-search')) settingsSearch.browse();
  });
};
