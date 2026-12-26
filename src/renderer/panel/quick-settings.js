window.createArtemioQuickSettings = function createQuickSettings({ $, act, t, updateOptions, getState }) {
  let quickSettingsRequest;
  let quickMicrophones = [];
  let quickVoiceOutputs = [];
  let voicePicker;
  const voiceSelect = $('quick-live-voice');

  async function loadVoices() {
    const picker = voicePicker = { profile: getState().connectedCodexProfile, loading: true };
    const result = await act('live-voices');
    if (voicePicker !== picker) return;
    picker.loading = false;
    if (result.ok) picker.list = result.value;
    renderLiveVoices(getState());
  }

  function renderLiveVoices(s) {
    const section = $('quick-live-settings');
    section.hidden = s.selectedProvider !== 'codex' || !s.connected || !!s.connecting;
    if (section.hidden) { voicePicker = undefined; return; }
    if (!voicePicker || voicePicker.profile !== s.connectedCodexProfile) void loadVoices();
    const { loading, list, pending, failed } = voicePicker;
    const entries = (list?.options || []).map(({ voice, name }) => [voice, name]);
    const unavailable = !entries.length;
    let selected = list?.account ? list.selected : s.preferences.liveVoice;
    if (!entries.some(([voice]) => voice === selected)) selected = '';
    if (unavailable) entries.push(['', t(loading ? 'Loading' : 'Unavailable')]);
    else if (!list.account) entries.unshift(['', t('ChatGPT default')]);
    else if (!selected) entries.unshift(['', t('Choose a voice')]);
    updateOptions(voiceSelect, entries, pending || selected);
    if (list?.account && !selected && !unavailable) voiceSelect.options[0].disabled = true;
    voiceSelect.disabled = unavailable || !!pending || !!s.live;
    $('quick-live-retry').hidden = loading || !unavailable;
    const hint = $('quick-live-hint');
    let message = '';
    if (pending) message = 'Saving voice…';
    else if (failed) message = 'Could not change the ChatGPT voice. Try again.';
    else if (s.live) message = 'End the Live call to change the voice.';
    else if (list?.account && !unavailable) message = 'This also changes the voice in ChatGPT.';
    hint.hidden = !message;
    hint.textContent = t(message);
  }

  $('quick-live-retry').onclick = () => {
    voicePicker = undefined;
    renderLiveVoices(getState());
  };
  voiceSelect.onchange = async () => {
    const picker = voicePicker;
    if (voiceSelect.disabled || !picker?.list) return;
    const voice = voiceSelect.value;
    if (!picker.list.account) return act('widget-preferences', { liveVoice: voice });
    if (!voice || voice === picker.list.selected) return;
    picker.pending = voice;
    renderLiveVoices(getState());
    const result = await act('live-set-account-voice', { id: picker.list.id, voice });
    if (voicePicker !== picker) return;
    picker.pending = undefined;
    picker.failed = !result.ok || !result.value;
    if (!picker.failed) picker.list.selected = voice;
    renderLiveVoices(getState());
  };

  const sliders = [
    { input: $('quick-opacity'), key: 'panelOpacity', output: $('opacity-value'), unit: '%', fallback: 100 },
    { input: $('quick-font'), key: 'answerFontSize', output: $('font-value'), unit: ' px', fallback: 14 },
  ];
  function displaySlider({ input, output, unit }) {
    const text = input.value + unit;
    if (output.textContent === text) return;
    const min = Number(input.getAttribute('min'));
    const max = Number(input.getAttribute('max'));
    const progress = (Number(input.value) - min) / (max - min);
    input.style.setProperty('--progress', `${progress * 100}%`);
    output.textContent = text;
    input.setAttribute('aria-valuetext', text);
  }

  function renderQuickSettings(s) {
    const p=s.preferences;
    const microphones=[['',t('System default microphone')],...quickMicrophones.map(item=>[item.id,item.name])];
    if(s.microphone && !microphones.some(([id])=>id===s.microphone)) microphones.push([s.microphone,t('Selected microphone')]);
    updateOptions($('quick-mic'),microphones,s.microphone);
    $('quick-mic').parentElement.hidden = !!p.microphoneBrowser;
    $('quick-mic').disabled=s.listening || s.audioBusy || s.busy || s.requesting;
    renderLiveVoices(s);
    $('quick-voice-settings').hidden = !!(s.windows || s.linux);
    if (!$('quick-voice-settings').hidden) {
      $('quick-voice-enabled').checked = !!p.speakAnswers;
      updateOptions($('quick-voice-output'), ArtemioAnswerVoice.voiceOutputOptions(t, quickVoiceOutputs, p.voiceOutput), p.voiceOutput || '');
    }
    window.ArtemioCaptureSources.render(displaySelect, s, 'screenshot', t, act);
    window.ArtemioControls.renderScreenControls(s, t, act, 'quick-row');
    for (const slider of sliders) {
      const { input, key, fallback } = slider;
      if (document.activeElement !== input) input.value = p[key] || fallback;
      displaySlider(slider);
    }
    $('quick-on-top').checked = s.preferences.alwaysOnTop !== false;
    $('quick-buttons').checked = s.preferences.interactiveButtons !== false;
    $('quick-buttons').disabled = !s.clickThrough || !!s.nativeWayland;
    $('quick-buttons').parentElement.hidden = !!s.nativeWayland;
    $('quick-click-through').disabled = !!s.nativeWayland && !s.canUnlock && !s.clickThrough;
    $('quick-lock').disabled = !s.canUnlock || s.interactionLocked || !!s.requestPreview;
    $('quick-unlock').textContent = s.canUnlock
      ? t('Unlock with {shortcut}', { shortcut: ArtemioI18n.formatShortcut(s.preferences.shortcuts.restoreInteraction, s) })
      : t('Set a restore shortcut');
    $('click-through-row').title = s.nativeWayland ? $('quick-unlock').textContent : formatShortcutLabel(s);
    $('quick-click-through').checked = !!s.clickThrough;
    $('quick-auto').checked=!!p.autoReply;
    $('quick-completion').checked = !!p.speechCompletion;
    $('quick-completion-audio').hidden = p.speechToText !== 'codex' || !!p.microphoneBrowser;
    $('quick-completion-paused').hidden = !p.previewRequests;
    $('quick-completion-repair').checked = p.speechCompletionRepair !== false;
    $('quick-completion-repair').parentElement.hidden = $('quick-completion-repair-help').hidden = !p.speechCompletion;
    $('quick-completion-repair').disabled = !!p.previewRequests;
    $('quick-completion-question').checked = !!p.speechCompletionQuestion;
    $('quick-completion-question').parentElement.hidden = $('quick-completion-question-help').hidden = !p.speechCompletion;
    $('quick-completion-question').disabled = !!p.previewRequests;
    const canUseContext = s.supportsModes && s.modeId !== 'plain';
    for (const [id, key] of [['quick-system-context','systemContext'],['quick-knowledge','knowledgeSearch']]) {
      const checkbox = $(id);
      checkbox.checked = canUseContext && !!p[key];
      checkbox.disabled = !canUseContext;
      checkbox.parentElement.title = canUseContext ? '' : t('Available in chats that use an Artёmio mode.');
    }
    $('quick-multi').checked=!!p.multiScreenshot;
  }
  async function openQuickSettings() {
    if (!getState()) return;
    const request = {};
    quickSettingsRequest = request;
    const result = await act('quick-settings', 'open');
    if (quickSettingsRequest !== request) return;
    if (!result.ok) { closeQuickSettings(); return; }
    request.height = result.value;
    return showQuickSettings();
  }
  async function showQuickSettings() {
    const request = quickSettingsRequest;
    const settings = $('quick-settings');
    // The viewport can still have its previous height when the native resize replies.
    if (!request?.height || window.innerHeight < request.height || !settings.hidden) return;
    renderQuickSettings(getState());
    settings.hidden = false;
    settings.scrollTop = 0;
    $('quick-toggle').setAttribute('aria-expanded', 'true');
    $('quick-full-settings').focus({ preventScroll: true });
    const result = await act('sources');
    if (quickSettingsRequest === request && result.ok && result.value?.microphones) {
      quickMicrophones = result.value.microphones;
      quickVoiceOutputs=result.value.voiceOutputs || [];
      renderQuickSettings(getState());
    }
  }
  function closeQuickSettings(restore = true, returnFocus = restore) {
    if (!quickSettingsRequest) return;
    quickSettingsRequest = undefined;
    voicePicker = undefined;
    $('quick-settings').hidden=true;
    void act('quick-settings', restore ? 'close' : 'dismiss');
    void act('preview-display', null);
    $('quick-toggle').setAttribute('aria-expanded','false');
    if (returnFocus) $('quick-toggle').focus();
  }

  function closeOutside({ target }) {
    if (!quickSettingsRequest || target.closest('#quick-settings, #quick-toggle, dialog')) return;
    // Let the new control keep focus. The panel still needs its previous height.
    closeQuickSettings(true, false);
  }
  document.addEventListener('pointerdown', closeOutside);
  document.addEventListener('focusin', closeOutside);
  window.addEventListener('resize', showQuickSettings);
  $('quick-toggle').onclick = () => quickSettingsRequest ? closeQuickSettings() : openQuickSettings();
  $('screen-context-indicator').onclick = async () => {
    $('context-displays').open = true;
    if ($('quick-settings').hidden) await openQuickSettings();
    const group = $('context-displays');
    group.querySelector('summary').focus({preventScroll:true});
    group.scrollIntoView?.({block:'nearest'});
  };
  $('quick-close').onclick = () => closeQuickSettings();
  for (const [button, page] of [['quick-shortcuts', 'shortcuts'], ['quick-appearance', 'appearance'], ['quick-materials', 'materials'], ['quick-full-settings']]) {
    $(button).onclick = () => {
      closeQuickSettings();
      return page ? act('open-dashboard', page) : act('open-settings');
    };
  }
  function formatShortcutLabel(s) {
    const shortcut = s.preferences.shortcuts?.clickThrough;
    return shortcut ? ArtemioI18n.formatShortcut(shortcut, s) : '';
  }
  $('quick-lock').onclick = () => {
    closeQuickSettings();
    return act('lock-interaction');
  };
  $('quick-click-through').onchange = () => act('toggle-click-through', $('quick-click-through').checked);
  const { bindActions, bindSelections } = window.ArtemioControls;
  bindActions(act, { 'quick-quit': 'quit' });
  bindSelections(act, 'settings', { 'quick-mic': 'microphone' });
  bindSelections(act, 'widget-preferences', { 'quick-voice-output': 'voiceOutput' });
  const displaySelect = $('quick-display');
  for (const event of ['focusin', 'pointerover', 'click']) {
    displaySelect.addEventListener(event, ({ target }) => {
      if (target instanceof HTMLOptionElement) {
        void act('preview-display', event === 'pointerover' ? { hover: target.value } : target.value);
      }
    });
  }
  displaySelect.addEventListener('pointerout', ({ target }) => {
    if (target instanceof HTMLOptionElement && displaySelect.matches(':open')) void act('preview-display', null);
  });
  for (const [id,key] of [['quick-on-top','alwaysOnTop'],['quick-buttons','interactiveButtons'],['quick-auto','autoReply'],['quick-completion','speechCompletion'],['quick-completion-repair','speechCompletionRepair'],['quick-completion-question','speechCompletionQuestion'],['quick-voice-enabled','speakAnswers'],['quick-system-context','systemContext'],['quick-knowledge','knowledgeSearch'],['quick-multi','multiScreenshot']]) {
    $(id).onchange=()=>act('widget-preferences',{[key]:$(id).checked});
  }
  for (const slider of sliders) {
    const { input, key } = slider;
    input.oninput = () => {
      const value = Number(input.value);
      displaySlider(slider);
      if (key === 'answerFontSize') document.documentElement.style.setProperty('--artemio-text-size', `${value}px`);
      else if (getState()?.linux) document.documentElement.style.opacity = String(value / 100);
      else void act('preview-panel-opacity', value);
    };
    input.onchange = () => act('widget-preferences', { [key]: Number(input.value) });
  }

  function render(snapshot, collapsing) {
    if (collapsing && !$('quick-settings').hidden) closeQuickSettings(false);
    if (snapshot.linux && document.activeElement !== $('quick-opacity')) {
      document.documentElement.style.opacity = String((snapshot.preferences.panelOpacity || 100) / 100);
    }
    if (document.activeElement !== $('quick-font')) {
      document.documentElement.style.setProperty('--artemio-text-size', `${snapshot.preferences.answerFontSize || 14}px`);
    }
    if (!$('quick-settings').hidden) renderQuickSettings(snapshot);
  }

  function cancelDisplayPreview() {
    if (!displaySelect.matches(':open')) return false;
    void act('preview-display', null);
    return true;
  }

  return { render, close: closeQuickSettings, cancelDisplayPreview };
};
