const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { readJsonLines } = require('../shared/json-lines.cjs');
const { sessionTitle } = require('../shared/i18n.js');
const { APP_NAME } = require('../shared/branding.cjs');

function createRunner(parts) {
  let matches = new Map(), current = 0;
  function allowed() {
    const { krunnerSearch, contentProtection } = parts.settings.state.preferences;
    return krunnerSearch === true && !contentProtection && !parts.sessions.active()?.incognito &&
      !parts.lifecycle.state.quitting && !parts.recording.state.permissionsOnboarding;
  }

  async function match(text) {
    const generation = ++current;
    matches.clear();
    const query = typeof text === 'string' && /^artemio\s+(.{2,160})$/iu.exec(text.trim())?.[1]?.trim();
    if (!allowed() || !query || query.length < 2) return [];
    const ids = await parts.actions.action('search-history', query);
    if (!allowed() || generation !== current) return [];
    const chats = new Map(parts.sessions.state.sessions.map(item => [item.id, item]));
    const rows = [];
    for (const id of ids) {
      const session = chats.get(id);
      if (!session || session.incognito) continue;
      const title = sessionTitle(parts.presentation.ui, session)?.replace(/[\p{Cc}\p{Bidi_Control}<>]/gu, ' ').trim().slice(0, 120).toWellFormed();
      const token = randomUUID();
      matches.set(token, { session, expires: Date.now() + 60000 });
      rows.push([token, APP_NAME + ' · ' + (title || parts.presentation.ui('Chat'))]);
      if (rows.length === 8) break;
    }
    return rows;
  }

  async function open(token) {
    const hit = matches.get(token);
    if (!allowed() || !hit || hit.expires < Date.now() || !parts.sessions.state.sessions.includes(hit.session) ||
        parts.recording.state.listening || parts.recording.state.sessionRunning || parts.live.liveStatus() ||
        parts.sessions.sessionSwitchLocked() || parts.windows.state.interactionLocked) return;
    matches.delete(token);
    if (parts.sessions.active() !== hit.session) await parts.actions.action('session', hit.session.id);
    if (allowed() && parts.sessions.active() === hit.session) {
      parts.windows.showWindow();
      parts.windows.navigateToChat();
    }
  }

  return { match, open };
}

function startRunner(parts, start = spawn) {
  const runner = createRunner(parts);
  const child = start('/usr/bin/python3', ['-I', '-B', path.join(__dirname, 'krunner.py')], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let active = true;
  child.stdin.on('error', () => {});
  child.on('error', () => {});
  const reader = readJsonLines(child.stdout, frame => {
    if (!active) return;
    if (typeof frame.open === 'string') {
      void runner.open(frame.open).catch(parts.presentation.report);
    } else if (Number.isSafeInteger(frame.id)) {
      void runner.match(frame.query).catch(() => []).then(rows => {
        if (active && child.stdin.writable) child.stdin.write(JSON.stringify({ id: frame.id, rows }) + '\n');
      });
    }
  });
  child.on('close', () => {
    if (active && !parts.lifecycle.state.quitting) {
      parts.presentation.report(new Error('Could not start KRunner search. Check D-Bus and python3-gi.'));
    }
    active = false;
    reader.close();
  });
  return () => {
    active = false;
    reader.close();
    child.stdin.end();
  };
}

module.exports = { createRunner, startRunner };
