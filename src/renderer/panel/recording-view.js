window.createArtemioRecordingView = function createRecordingView({ $, t, getLocale, getState }) {
  const { count, formatShortcut } = ArtemioI18n;
  const { labelButton, setPressed } = window.ArtemioControls;
  const listen = $('listen');
  const sessionButton = $('session-toggle');
  const microphone = $('me-meter');
  const computer = $('pc-meter');
  const elapsed = $('session-elapsed');
  let clock;
  const lastSignal = new Map([['Me', 0], ['Computer', 0]]);
  const threshold = 0.032;
  const recentMs = 1800;

  function durationLabel(snapshot, now) {
    const active = snapshot.listening && snapshot.captureStartedAt ? now - snapshot.captureStartedAt : 0;
    const seconds = Math.max(0, Math.floor(((snapshot.session?.listenedMs || 0) + active) / 1000));
    const pad = n => String(n).padStart(2, '0');
    const hours = Math.floor(seconds / 3600);
    return (hours ? hours + ':' : '') + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60);
  }

  function listenTitle(snapshot, duration) {
    if (!snapshot.listening) {
      const shortcut = snapshot.preferences?.shortcuts?.listen;
      const title = t('Listen');
      return shortcut ? title + ' · ' + formatShortcut(shortcut, snapshot).replaceAll('+', '–') : title;
    }
    return t('Listening · {duration} · click to pause', { duration });
  }

  function status(snapshot, now) {
    if (snapshot.audioBusy) return snapshot.audioStatus;
    if (snapshot.pendingAudio) {
      const segments = count(getLocale(), snapshot.pendingAudio, 'audio segments');
      return t('Transcribing {segments}…', { segments });
    }
    if (!snapshot.listening) {
      const total = snapshot.session?.transcriptGroups.length;
      return total
        ? t('Listening stopped · {segments}', { segments: count(getLocale(), total, 'segments') })
        : t('Speech appears here after a short pause.');
    }
    const sources = [];
    for (const [source, at] of lastSignal) {
      if (now - at < recentMs) sources.push(t(source === 'Me' ? 'microphone' : 'computer audio'));
    }
    if (!sources.length) return t('Listening · waiting for speech…');
    return t('Hearing {sources}…', { sources: sources.join(' + ') });
  }

  function refresh(snapshot) {
    if (!snapshot) return;
    const now = Date.now();
    const parts = [status(snapshot, now)];
    if (snapshot.listening) {
      if (snapshot.browserMicrophoneWaiting) parts.push(t('Connecting to the browser microphone…'));
    }
    parts.push(snapshot.audioProcessingStatus);
    const text = parts.filter(Boolean).join(' · ');
    if ($('capture-status').textContent !== text) $('capture-status').textContent = text;
    const duration = durationLabel(snapshot, now);
    if (elapsed.textContent !== duration) elapsed.textContent = duration;
    const title = listenTitle(snapshot, duration);
    if (listen.title !== title) listen.title = title;
  }

  function render(snapshot) {
    const { audioBusy, sessionRunning, listening, requesting, preferences } = snapshot;
    const resume = snapshot.live && sessionRunning;
    const sessionText = t(audioBusy ? 'Starting…' : resume ? 'Resume recording' : sessionRunning ? 'End session' : 'Start session');
    const shortcut = formatShortcut(preferences.shortcuts?.sessionToggle, snapshot);
    sessionButton.disabled = audioBusy || (requesting && snapshot.live?.phase !== 'connected');
    sessionButton.title = shortcut ? sessionText + ' · ' + shortcut : sessionText;
    sessionButton.setAttribute('aria-label', sessionText);
    setPressed(sessionButton, Boolean(sessionRunning && !resume), $('session-play'), $('session-stop'));
    sessionButton.querySelector('span').textContent = sessionText;
    $('session-signal').hidden = !listening && !(sessionRunning && snapshot.session?.listenedMs && !audioBusy);
    $('session-paused').hidden = !!listening;
    $('session-meter').hidden = !listening;
    // Audio levels can stop arriving during silence or while a source reconnects.
    if (listening && snapshot.captureStartedAt) {
      clock ??= window.setInterval(() => refresh(getState()), 1000);
    } else if (clock !== undefined) {
      window.clearInterval(clock);
      clock = undefined;
    }
    $('meters').hidden = !listening;

    let action = sessionRunning ? 'Resume recording' : 'Listen';
    if (listening) action = 'Pause';
    if (audioBusy) action = 'Starting…';
    const label = t(action);
    listen.disabled = audioBusy;
    listen.hidden = !(sessionRunning || listening || audioBusy);
    listen.classList.toggle('loading', audioBusy);
    listen.classList.toggle('active', listening);
    listen.querySelector('span').textContent = label;
    labelButton(listen, label);

    let title = 'Listening…';
    let hint = 'Speak or play a video. The transcript updates after a brief pause.';
    if (audioBusy) {
      const remote = preferences.speechToText === 'codex';
      title = remote ? 'Starting Codex dictation…' : 'Starting on-device transcription…';
      hint = remote ? 'Artёmio is connecting to Codex and opening the audio inputs.' : 'Loading the speech model and opening your audio inputs.';
    } else if (!listening && snapshot.pendingAudio) {
      title = 'Transcribing audio…';
      hint = 'The transcript will appear here when processing is complete.';
    } else if (!listening) {
      title = sessionRunning ? 'Recording paused' : 'Recording is off';
      hint = 'Choose “{action}” to transcribe speech from your meeting.';
    }
    $('transcript-empty-title').textContent = t(title);
    $('transcript-empty-hint').textContent = t(hint, { action: sessionRunning ? label : sessionText });
    refresh(snapshot);
  }

  function onLevel({ source, value }) {
    const input = source === 'Me' ? microphone : computer;
    input.value = value;
    $('session-meter').value = Math.max(microphone.value, computer.value);
    if (value > threshold) lastSignal.set(source, Date.now());
    refresh(getState());
  }

  return { render, onLevel };
};
