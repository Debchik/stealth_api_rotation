// Snapshots arrive during streaming too. Only touch the cascade when colors change.
window.createArtemioAppearance = (onChange = () => {}) => {
  const { getTheme, themeVariables, stock, themeSource, accentOverride } = globalThis.ArtemioThemes;
  const root = document.documentElement;
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  let lastTheme, lastAccent, lastCustom, customThemes = [], variables = {};

  function apply() {
    const source = themeSource(lastTheme, customThemes);
    const dark = source === 'system' ? media?.matches : source === 'dark';
    const palette = getTheme(lastTheme, customThemes);
    if (palette) root.dataset.palette = palette.base || palette.id;
    else delete root.dataset.palette;
    root.toggleAttribute('data-accent', !!lastAccent);
    const next = themeVariables({ theme: lastTheme, accentColor: lastAccent, customThemes }, dark);
    for (const key of Object.keys(variables)) if (!(key in next)) root.style.removeProperty(key);
    for (const [key, value] of Object.entries(next)) root.style.setProperty(key, value);
    variables = next;
    onChange(next['--accent'] || stock[dark ? 'dark' : 'light'].accent);
  }

  media?.addEventListener('change', () => { if (lastTheme === 'system') apply(); });
  return (preferences = {}) => {
    const { theme = 'dark' } = preferences;
    const accentColor = accentOverride(preferences);
    const saved = preferences.customThemes?.find(item => item.id === theme);
    const custom = JSON.stringify(saved);
    if (lastTheme === theme && lastAccent === accentColor && lastCustom === custom) return;
    lastCustom = custom;
    customThemes = saved ? [saved] : [];
    lastTheme = theme;
    lastAccent = accentColor;
    apply();
  };
};
