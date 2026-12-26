window.createArtemioConnectionInfo = function createConnectionInfo({ $, act, t, providerName, openSettings }) {
  const { escapeHtml: escape } = window.ArtemioControls;
  const button = $('connection-button');
  const popup = $('connection-info');
  let state, view;

  function signInMethod(s) {
    const method = s.account?.type || s.connectionAuth;
    return t(({
      chatgpt: 'ChatGPT', apiKey: 'API key', api: 'API key', oauth: 'Subscription sign-in',
      'claude.ai': 'Subscription sign-in', bedrock: 'Amazon Bedrock', amazonBedrock: 'Amazon Bedrock',
      local: 'Without an API key', google: 'Google account',
    })[method] || 'Configured provider');
  }

  function profileNames(s, id, provider) {
    const profiles = s[`${id}Profiles`] || [];
    return new Map(profiles.map(profile => [profile.home, profile.home === s[`default${provider}Home`]
      ? t('Default profile') : profiles.some(p => p.home !== profile.home && p.name === profile.name) ? profile.home : profile.name]));
  }

  popup.innerHTML = `
    <div class="connection-body">
      <div id="connection-summary"></div>
      <div id="connection-limits" role="status"></div>
      <button id="connection-close" type="button" autofocus popovertarget="connection-info" popovertargetaction="hide"
        aria-label="Close" data-i18n-attrs="aria-label">×</button>
    </div>
    <button id="connection-settings" type="button"><span data-i18n>Connection settings…</span>
      <svg width="14" height="14" aria-hidden="true" viewBox="0 0 16 16"><path d="M3 8h10m-5-5 5 5-5 5"/></svg>
    </button>`;
  $('connection-settings').onclick = () => {
    popup.hidePopover();
    return openSettings();
  };

  function renderLimits(limits) {
    const box = $('connection-limits');
    if (!limits?.length) {
      box.textContent = t(limits === undefined ? 'Loading limits…' : limits === null ? 'Could not load limits.' : 'No limit data available.');
      return;
    }
    const locale = document.documentElement.lang;
    const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const percentage = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
    box.innerHTML = `<strong>${t('Usage limits')}</strong>` + limits.map(({ minutes, usedPercent, resetsAt, name }, index) => {
      const [unit, scale] = minutes % 1440 === 0 ? ['day', 1440] : minutes % 60 === 0 ? ['hour', 60] : ['minute', 1];
      const period = minutes ? new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(minutes / scale)
        : t(index ? 'Secondary limit' : 'Primary limit');
      const label = escape([name, period].filter(Boolean).join(' · '));
      const left = 100 - usedPercent;
      const remaining = t('{percent} left', { percent: percentage.format(left / 100) });
      return `<div class="connection-limit">
        <div><span>${label}</span><b>${remaining}</b></div>
        <progress max="100" value="${left}" aria-label="${label}" aria-valuetext="${remaining}"></progress>
        ${resetsAt ? `<small>${t('Resets {date}', { date: date.format(resetsAt) })}</small>` : ''}
      </div>`;
    }).join('');
  }

  async function loadLimits(current) {
    const result = await act('usage-limits');
    if (view !== current) return;
    current.limits = result.ok ? result.value ?? null : null;
    renderLimits(current.limits);
  }

  function showDetails(s) {
    const id = s.selectedProvider || 'codex';
    const provider = providerName(id);
    const key = id[0].toUpperCase() + id.slice(1);
    const connected = s.connected && !s.connecting;
    const account = (connected && s.account) || {};
    const home = connected ? s[`connected${key}Profile`] : s[`${id}ProfileChoice`];
    const connection = JSON.stringify([id, home, connected, account.email, account.type, s.connectionAuth]);
    if (view.connection !== connection) {
      view = { connection, limits: [] };
      $('connection-limits').hidden = !connected;
      if (connected && s.account) {
        view.limits = undefined;
        void loadLimits(view);
      }
    }
    if (connected && view.locale !== document.documentElement.lang) {
      view.locale = document.documentElement.lang;
      renderLimits(view.limits);
    }

    const profile = home && (profileNames(s, id, key).get(home) || home);
    const model = s.selectedModel || s.session?.[`${id}Target`]?.model;
    const modelName = connected && model && (s.models.find(entry => entry.model === model)?.displayName || model);
    const plan = typeof account.planType === 'string' && account.planType !== 'unknown' ? account.planType.replaceAll('_', ' ') : '';
    const identity = connected ? account.email || signInMethod(s)
      : s.connecting ? t('Connecting…') : t('{provider} disconnected', { provider });
    const details = [
      ['Profile', profile],
      ['API address', connected && s.apiConnection?.baseURL],
      ['Model', modelName],
    ].filter(([, value]) => value);
    const summary = `<div class="connection-heading"><strong>${escape(provider)}</strong>
        ${plan ? `<span title="${t('Plan')}">${escape(plan)}</span>` : ''}</div>
      <div class="connection-identity">${escape(identity)}</div>
      ${details.length ? `<dl>${details.map(([label, value]) => `<dt>${t(label)}</dt><dd>${escape(value)}</dd>`).join('')}</dl>` : ''}`;
    if (view.summary !== summary) {
      $('connection-summary').innerHTML = summary;
      view.summary = summary;
    }
  }

  button.disabled = true;
  popup.addEventListener('beforetoggle', event => {
    view = event.newState === 'open' ? {} : null;
    if (view) showDetails(state);
  });
  window.addEventListener('blur', () => { if (view) popup.hidePopover(); });

  function render(s) {
    state = s;
    button.disabled = false;
    $('connection-dot').classList.toggle('ready', s.connected);
    $('connection').textContent = s.status;
    button.title = [s.status, t('Account and limits')].filter(Boolean).join(' · ');
    if (view) showDetails(s);
  }

  return { render, profileNames, signInMethod, get open() { return !!view; } };
};
