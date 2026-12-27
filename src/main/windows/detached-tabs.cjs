const path = require('node:path');
const { APP_NAME } = require('../../shared/branding.cjs');
const { chatMessageText, renderMessage, transcriptSpeaker, translator } = require('../../shared/i18n.js');
const { answerParts } = require('../../shared/answer-voice.js');
const { fitToDisplay, validBounds } = require('./workspace.cjs');
const { bindNotepad } = require('./notepad.cjs');

// Do not pass drafts, private file paths or the full snapshot to a tab.
function tabContent(view, snapshot) {
  const { session, preferences, listening } = snapshot;
  const locale = preferences.uiLocale;
  const t = translator(locale);
  const title = t(view === 'chat' ? 'Chat' : 'Transcript');
  const empty = t(view === 'chat' ? 'Ready for your next question' : listening ? 'Listening · waiting for speech…' : 'Recording is off');
  const rows = view === 'chat' ? session.messages.map(message => {
    if (message.role === 'assistant') {
      const pending = message.state === 'working';
      const text = answerParts(message.text || '', pending).text;
      const stopped = message.state === 'interrupted' || message.state === 'failed';
      const fallback = message.state === 'failed' ? 'Something went wrong. Try again.' : 'Answer stopped';
      const notice = stopped ? renderMessage(t, message.error || fallback) : '';
      return {
        label: t('Assistant (chat export)'), answer: true,
        text: [text, notice].filter(Boolean).join('\n\n') || t(pending ? 'Generating answer…' : 'Nothing to add right now.'),
      };
    }
    return {
      label: t('Me'), text: chatMessageText(t, message),
      images: message.images?.length ? message.images.map(image => image.preview).filter(Boolean) : message.image ? [message.image] : [],
    };
  }) : session.transcriptGroups.map(line => ({
    label: transcriptSpeaker(line, t), at: line.at, text: line.text,
  }));
  return { locale, title, empty, rows, ...toolbarContent(snapshot),
    sendDisabled: !!(snapshot.busy || !snapshot.connected || session.attachments?.length),
    pendingFiles: !!session.attachments?.length,
  };
}

function toolbarContent({ preferences, listening, audioBusy, requesting, capturing, live, interactionLocked }) {
  return {
    locale: preferences.uiLocale, listening, locked: !!preferences.contentProtection,
    disabled: !!(interactionLocked || capturing), audioDisabled: !!(audioBusy || requesting || live),
  };
}

function createDetachedTabs(environment, parts, {
  BrowserWindow, screen, dialog, bindNavigation, bindDialogTheme, applyWindowPrivacy, showWindow, rememberFocus,
}) {
  const { state } = parts.windows;
  const folder = path.join(environment.rendererDir, 'detached');
  const tabs = new Map();
  const duringCapture = new Set();

  function applyPrivacy(window) {
    const { contentProtection, noFocusWhenPrivate } = parts.settings.state.preferences;
    // Explicitly opening an editor needs keyboard focus, even when the panel
    // stays unfocused. Always request capture exclusion for personal notes.
    const editor = tabs.get('notepad')?.window === window;
    applyWindowPrivacy(window, editor);
    window.setSkipTaskbar(!!contentProtection);
    window.setFocusable(editor || !(contentProtection && noFocusWhenPrivate));
  }

  function show(window) {
    const editor = tabs.get('notepad');
    if (editor?.window === window && !window.isFocused()) editor.restoreFocus = rememberFocus();
    if (window.isMinimized()) window.restore();
    if (state.privacy?.noFocus && editor?.window !== window) window.showInactive();
    else window.show();
  }

  function update(snapshot) {
    for (const [view, { window, sessionId }] of tabs) {
      if (window.isDestroyed()) continue;
      if (sessionId !== snapshot.session?.id) window.destroy();
      else if (!window.webContents.isLoading()) {
        const content = view === 'notepad' ? { locale: snapshot.preferences.uiLocale }
          : view === 'toolbar' ? toolbarContent(snapshot) : tabContent(view, snapshot);
        window.webContents.send('tab-content', content);
      }
    }
  }

  function delta({ sessionId, list, index, message }) {
    const chat = tabs.get('chat');
    if (list === 'messages' && chat?.sessionId === sessionId && !chat.window.isDestroyed()) {
      // Send just the current answer. A tab can open halfway through a stream.
      chat.window.webContents.send('tab-answer', { index, text: answerParts(message.text, true).text });
    }
  }

  function close(view) {
    const tab = tabs.get(view);
    if (tab && !tab.window.isDestroyed()) tab.window.destroy();
  }

  function detach(view, bounds, noteIndex) {
    return open(view, { bounds, noteIndex });
  }

  function hideNotepad(tab) {
    // A user who already switched away must keep focus in their current app.
    const restore = tab.window.isFocused() && tab.restoreFocus;
    tab.restoreFocus = undefined;
    tab.hidden = true;
    duringCapture.delete(tab.window);
    tab.window.hide();
    if (restore) restore();
    parts.presentation.update();
    return true;
  }

  function toggleNotepad() {
    const tab = tabs.get('notepad');
    // Keep the live editor and its selection, undo stack and scroll position.
    // A second press can arrive before the first load has completed.
    if (tab && tab.sessionId === parts.sessions.active()?.id && !tab.hidden && !tab.window.isDestroyed() &&
        (tab.opening || duringCapture.has(tab.window) ||
          (tab.window.isVisible() && !tab.window.isMinimized()))) {
      return hideNotepad(tab);
    }
    return open('notepad', { shortcut: true });
  }

  async function open(view, { bounds, noteIndex, shortcut = false }) {
    const toolbar = view === 'toolbar';
    const editor = view === 'notepad';
    const sessionId = parts.sessions.active()?.id;
    const allowed = () => sessionId && sessionId === parts.sessions.active()?.id && !parts.lifecycle.state.quitting &&
      !parts.attachments.state.capturing && !state.interactionLocked &&
      (shortcut || state.win.isVisible() || (bounds && state.dashboard?.isVisible()));
    if (!allowed() || !['chat', 'transcript', 'toolbar', 'notepad'].includes(view)) return false;
    const existing = tabs.get(view);
    if (existing?.sessionId === sessionId) {
      existing.hidden = false;
      if (!existing.opening) {
        show(existing.window);
        if (editor) {
          existing.window.focus();
          existing.window.webContents.send('tab-content', { focus: true, index: noteIndex, resume: shortcut });
          parts.presentation.update();
        }
      }
      return true;
    }
    if (existing) close(view);
    const window = new BrowserWindow({
      show: false, title: APP_NAME, width: 480, height: 540, minWidth: 320, minHeight: 220,
      ...(editor && { minHeight: 320 }),
      ...(toolbar && { frame: false, resizable: false, width: 320, height: 52, minHeight: 52 }),
      fullscreenable: false,
      webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false, preload: path.join(folder, 'preload.cjs'),
        ...(editor && { spellcheck: false }),
      },
    });
    const tab = { window, sessionId, opening: true };
    tabs.set(view, tab);
    window.once('closed', () => {
      tabs.delete(view);
      duringCapture.delete(window);
      parts.presentation.update();
    });
    try {
      applyPrivacy(window);
      window.setAlwaysOnTop(parts.settings.state.preferences.alwaysOnTop !== false, 'modal-panel');
      if (!environment.macOS) window.removeMenu();
      if (validBounds(bounds)) {
        const fitted = fitToDisplay(window, bounds, screen.getDisplayMatching(bounds).workArea);
        if (!environment.nativeWayland) window.setBounds(fitted);
        else if (!toolbar) window.setSize(fitted.width, fitted.height);
      } else if (!environment.nativeWayland) {
        const panel = state.win.getBounds();
        const { workArea } = screen.getDisplayMatching(panel);
        const left = panel.x - workArea.x;
        const right = workArea.x + workArea.width - panel.x - panel.width;
        const second = tabs.size > (tabs.has('toolbar') ? 2 : 1);
        const onRight = (right >= left) !== second;
        const width = Math.min(480, Math.max(320, (onRight ? right : left) - 12));
        const x = onRight ? panel.x + panel.width + 12 : panel.x - width - 12;
        const y = panel.y + (second ? 36 : 0);
        const above = panel.y - workArea.y >= 60;
        const initial = toolbar ? {
          x: panel.x, y: above ? panel.y - 60 : panel.y + panel.height + 8, width: 320, height: 52,
        } : { x, y, width, height: panel.height };
        window.setBounds(fitToDisplay(window, initial, workArea));
      }
      bindNavigation(window.webContents);
      bindDialogTheme(window);
      window.webContents.once('render-process-gone', () => window.destroy());
      if (toolbar) window.webContents.ipc.on('toolbar-action', (event, name) => {
        if (event.senderFrame !== window.webContents.mainFrame || !window.isVisible() ||
            parts.lifecycle.state.quitting || parts.attachments.state.capturing || state.interactionLocked ||
            sessionId !== parts.sessions.active()?.id) return;
        if (name === 'show') {
          if (state.win.isVisible() && !state.win.isMinimized() && !parts.live.liveStatus() &&
              !parts.answers.state.requestPreview) return state.win.hide();
          return showWindow();
        }
        if (name === 'listen' && (parts.recording.state.audioBusy || parts.answers.state.requesting || parts.live.liveStatus())) return;
        if (['listen', 'screen', 'toggle-privacy'].includes(name)) {
          void parts.actions.action(name).catch(parts.presentation.report);
        }
      });
      if (!editor && !toolbar) window.webContents.ipc.handle('tab-command', async (event, name, text) => {
        const session = parts.sessions.active();
        if (event.senderFrame !== window.webContents.mainFrame || tabs.get(view) !== tab || !window.isVisible() ||
            sessionId !== session?.id || parts.lifecycle.state.quitting || parts.attachments.state.capturing ||
            state.interactionLocked || parts.live.liveStatus() || parts.recording.state.audioBusy ||
            parts.answers.state.requesting) return false;
        try {
          if (name === 'listen') return await parts.actions.action('listen') !== false;
          if (name !== 'send' || typeof text !== 'string' || !text.trim() || text.length > 16000 ||
              session.attachments?.length || parts.answers.state.busy || !parts.providers.state.connected) return false;
          if (parts.settings.state.preferences.previewRequests) showWindow();
          return await parts.actions.action('ask', { kind: 'assist', detached: true, text: text.trim(), sessionId }) !== false;
        } catch (error) {
          parts.presentation.report(error);
          return false;
        }
      });
      if (editor) bindNotepad(window, parts, noteIndex, dialog, () => hideNotepad(tab));
      else window.webContents.ipc.on('dock-tab', event => {
        if (event.senderFrame !== window.webContents.mainFrame || parts.lifecycle.state.quitting ||
            parts.attachments.state.capturing || state.interactionLocked) return;
        close(view);
        if (toolbar) return showWindow();
        parts.panelLayout.setCompact(false);
        showWindow();
        state.win.webContents.send('navigate', { dock: view });
      });
      window.webContents.on('did-finish-load', parts.presentation.update);
      await window.loadFile(path.join(folder, editor ? 'notepad.html' : toolbar ? 'toolbar.html' : 'index.html'));
      tab.opening = false;
      if (window.isDestroyed()) return false;
      if (!allowed()) { window.destroy(); return false; }
      if (!tab.hidden) {
        show(window);
        if (editor) window.focus();
      }
      parts.presentation.update();
      return true;
    } catch (error) {
      if (window.isDestroyed()) return false;
      window.destroy();
      throw error;
    }
  }

  function hideForCapture() {
    for (const { window } of tabs.values()) {
      if (!window.isDestroyed() && window.isVisible() && !window.isMinimized()) {
        duringCapture.add(window);
        window.hide();
      }
    }
    return () => {
      for (const window of duringCapture) if (!window.isDestroyed() && !parts.lifecycle.state.quitting) window.showInactive();
      duringCapture.clear();
    };
  }

  return { tabs, detach, toggleNotepad, close, delta, update, duringCapture, hideForCapture, applyPrivacy, show };
}

module.exports = { createDetachedTabs, tabContent };
