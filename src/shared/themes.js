(function () {
  // Syntax colors by family, in keyword, function, value and string order.
  const syntax = {
    artemio: ['#bb9af7', '#8acaff', '#ffb678', '#89dfbd'],
    paper: ['#8839ef', '#165fbc', '#b33164', '#377548'],
    catppuccin: ['#f38ba8', '#89b4fa', '#fab387', '#a6e3a1'],
    github: ['#ffa198', '#d2a8ff', '#a5d6ff', '#a8d7a1'],
    tokyo: ['#bb9af7', '#7aa2f7', '#ff9e64', '#9ece6a'],
    one: ['#c678dd', '#61afef', '#d19a66', '#98c379'],
    dracula: ['#ff79c6', '#50fa7b', '#bd93f9', '#f1fa8c'],
    nord: ['#b48ead', '#81a1c1', '#ebcb8b', '#a3be8c'],
    gruvbox: ['#fb4934', '#83a598', '#d3869b', '#b8bb26'],
    earth: ['#9d261d', '#076678', '#8f3f71', '#596900'],
    rose: ['#eb6f92', '#9ccfd8', '#c4a7e7', '#f6c177'],
    dawn: ['#9a385b', '#286983', '#77519e', '#875517'],
    monokai: ['#ff6188', '#78dce8', '#ab9df2', '#a9dc76'],
    material: ['#c792ea', '#82aaff', '#f78c6c', '#c3e88d'],
    kanagawa: ['#957fb8', '#7e9cd8', '#ffa066', '#98bb6c'],
    forest: ['#e67e80', '#7fbbb3', '#d699b6', '#dbbc7f'],
    solarized: ['#b58900', '#45a5e5', '#d481c3', '#99ad2b'],
    ayu: ['#ffad66', '#73d0ff', '#dfbfff', '#d5ff80'],
    soft: ['#eeaf91', '#c9cad1', '#c5afd6', '#a6c198'],
    studio: ['#c586c0', '#4ec9b0', '#b5cea8', '#ce9178'],
    teal: ['#aa9fef', '#5de4c7', '#f4b6a2', '#a6e3cf'],
    neutral: ['#61538f', '#315f83', '#93445f', '#466334'],
    fox: ['#b48ead', '#8cbeed', '#f5bd88', '#9ac6a0'],
    purple: ['#ff87c7', '#bdabff', '#ffc290', '#8ee5cf'],
    matrix: ['#85ff9e', '#49ea8e', '#c5ffd5', '#94dfad'],
    amber: ['#ffca78', '#eda851', '#ffe4b0', '#f2c387'],
    highDark: ['#ffff00', '#00ffff', '#ffffff', '#7aff91'],
    highLight: ['#820040', '#002997', '#000000', '#00531d'],
    graphite: ['#ffffff', '#d8d8dc', '#bcbcc0', '#e8e8ed'],
    christmas: ['#ff9390', '#ffe1a0', '#8ddfff', '#88e6af'],
  };

  function palette(id, name, scheme, bg, panel, ink, accent, [keyword, symbol, value, string]) {
    const dark = scheme === 'dark';
    // Keep the supplied accent unchanged on raised controls, even in softer themes.
    let raised = mix(panel, ink, .05);
    if (readable(accent, raised, dark) !== accent) raised = mix(panel, bg, .45);
    return { id, name, scheme, bg, panel, raised, ink, accent, keyword, symbol, value, string };
  }

  const palettes = [
    palette('artemio-dark', 'Artёmio Dark', 'dark', '#12141a', '#1c2029', '#e9ecf3', '#a99bff', syntax.artemio),
    palette('artemio-light', 'Artёmio Light', 'light', '#f9fafc', '#f0f2f7', '#202330', '#5842c4', syntax.paper),
    palette('artemio-midnight', 'Artёmio Midnight', 'dark', '#0a1021', '#101c34', '#e2ecff', '#73c9ff', syntax.artemio),
    palette('artemio-oled', 'Artёmio OLED', 'dark', '#000000', '#0d0d10', '#f2f2f5', '#b6a6ff', syntax.artemio),
    palette('artemio-glass', 'Artёmio Glass', 'dark', '#161a24', '#232938', '#f1f3fb', '#baafff', syntax.artemio),
    palette('artemio-graphite', 'Artёmio Graphite', 'dark', '#1b1b1c', '#272729', '#e5e5e5', '#cbcbcd', syntax.graphite),
    palette('christmas', 'Christmas', 'dark', '#081f1d', '#123931', '#fff8e9', '#ffc65a', syntax.christmas),
    palette('tokyo-night', 'Tokyo Night', 'dark', '#1a1b26', '#24283b', '#c0caf5', '#7aa2f7', syntax.tokyo),
    palette('catppuccin', 'Catppuccin Mocha', 'dark', '#1e1e2e', '#313244', '#cdd6f4', '#cba6f7', syntax.catppuccin),
    palette('dracula', 'Dracula', 'dark', '#282a36', '#343746', '#f8f8f2', '#bd93f9', syntax.dracula),
    palette('github-dimmed', 'GitHub Dark Dimmed', 'dark', '#22272e', '#2d333b', '#d1d7e0', '#79b8ff', syntax.github),
    palette('flexoki-light', 'Flexoki Light', 'light', '#fffcf0', '#f2f0e5', '#282726', '#196b67', syntax.earth),
    palette('rose-pine', 'Rosé Pine', 'dark', '#191724', '#1f1d2e', '#e0def4', '#ebbcba', syntax.rose),
    palette('nord', 'Nord', 'dark', '#2e3440', '#3b4252', '#eceff4', '#88c0d0', syntax.nord),
    palette('everforest', 'Everforest Dark', 'dark', '#2d353b', '#374247', '#d3c6aa', '#a7c080', syntax.forest),
    palette('kanagawa', 'Kanagawa Wave', 'dark', '#1f1f28', '#2a2a37', '#dcd7ba', '#7e9cd8', syntax.kanagawa),
    palette('catppuccin-latte', 'Catppuccin Latte', 'light', '#eff1f5', '#e6e9ef', '#4c4f69', '#8134e7', syntax.paper),
    palette('high-contrast-dark', 'High Contrast Dark', 'dark', '#000000', '#111111', '#ffffff', '#ffff00', syntax.highDark),
    palette('high-contrast-light', 'High Contrast Light', 'light', '#ffffff', '#f4f4f4', '#000000', '#002997', syntax.highLight),
    palette('catppuccin-macchiato', 'Catppuccin Macchiato', 'dark', '#24273a', '#363a4f', '#cad3f5', '#c6a0f6', syntax.catppuccin),
    palette('catppuccin-frappe', 'Catppuccin Frappé', 'dark', '#303446', '#414559', '#c6d0f5', '#cea6ed', syntax.catppuccin),
    palette('github-dark', 'GitHub Dark', 'dark', '#0d1117', '#161b22', '#e6edf3', '#58a6ff', syntax.github),
    palette('github-light', 'GitHub Light', 'light', '#ffffff', '#f6f8fa', '#1f2328', '#0969da', syntax.paper),
    palette('tokyo-night-storm', 'Tokyo Night Storm', 'dark', '#24283b', '#2f3549', '#c0caf5', '#89b4ff', syntax.tokyo),
    palette('tokyo-night-moon', 'Tokyo Night Moon', 'dark', '#222436', '#2f334d', '#c8d3f5', '#c099ff', syntax.tokyo),
    palette('tokyo-night-day', 'Tokyo Night Day', 'light', '#e1e2e7', '#edeef3', '#343b58', '#2747a0', syntax.paper),
    palette('one-dark', 'One Dark Pro', 'dark', '#282c34', '#21252b', '#abb2bf', '#61afef', syntax.one),
    palette('one-light', 'One Light', 'light', '#fafafa', '#f0f1f4', '#383a42', '#215ab0', syntax.paper),
    palette('dracula-soft', 'Dracula Soft', 'dark', '#2b2d3a', '#383a4c', '#e6e6e0', '#c5abf5', syntax.dracula),
    palette('gruvbox', 'Gruvbox Dark', 'dark', '#282828', '#3c3836', '#ebdbb2', '#fabd2f', syntax.gruvbox),
    palette('gruvbox-light', 'Gruvbox Light', 'light', '#fbf1c7', '#f2e5bc', '#3c3836', '#8e3b06', syntax.earth),
    palette('rose-pine-moon', 'Rosé Pine Moon', 'dark', '#232136', '#2a273f', '#e0def4', '#ea9a97', syntax.rose),
    palette('rose-pine-dawn', 'Rosé Pine Dawn', 'light', '#faf4ed', '#fffaf3', '#575279', '#93445f', syntax.dawn),
    palette('monokai-pro', 'Monokai Pro', 'dark', '#2d2a2e', '#403d40', '#fcfcfa', '#ffd866', syntax.monokai),
    palette('material-theme-ui', 'Material Theme UI · Oceanic', 'dark', '#263238', '#303e45', '#eeffff', '#80cbc4', syntax.material),
    palette('material-palenight', 'Material Theme UI · Palenight', 'dark', '#292d3e', '#34394f', '#dce3fa', '#c3a8ff', syntax.material),
    palette('material-darker', 'Material Theme UI · Darker', 'dark', '#212121', '#2b2b2b', '#e8e8e8', '#82aaff', syntax.material),
    palette('material-lighter', 'Material Theme UI · Lighter', 'light', '#fafafa', '#edf1f3', '#37474f', '#006b64', syntax.paper),
    palette('kanagawa-dragon', 'Kanagawa Dragon', 'dark', '#181616', '#282727', '#c5c9c5', '#8ba4b0', syntax.kanagawa),
    palette('kanagawa-lotus', 'Kanagawa Lotus', 'light', '#f2ecbc', '#e7dba0', '#43436c', '#294879', syntax.earth),
    palette('everforest-light', 'Everforest Light', 'light', '#fdf6e3', '#f4f0d9', '#455a60', '#526918', syntax.earth),
    palette('solarized', 'Solarized Dark', 'dark', '#002b36', '#073642', '#a8bdbe', '#51b5e4', syntax.solarized),
    palette('solarized-light', 'Solarized Light', 'light', '#fdf6e3', '#eee8d5', '#485d63', '#00649c', syntax.earth),
    palette('ayu-dark', 'Ayu Dark', 'dark', '#0b0e14', '#151a22', '#bfbdb6', '#e6b450', syntax.ayu),
    palette('ayu', 'Ayu Mirage', 'dark', '#1f2430', '#292f3d', '#cccac2', '#ffcc66', syntax.ayu),
    palette('ayu-light', 'Ayu Light', 'light', '#fafafa', '#f0f2f5', '#424b54', '#895200', syntax.earth),
    palette('vesper', 'Vesper', 'dark', '#101010', '#1b1b1b', '#e6e6e6', '#ffc799', syntax.soft),
    palette('night-owl', 'Night Owl', 'dark', '#011627', '#0b253a', '#d6deeb', '#82aaff', syntax.material),
    palette('light-owl', 'Light Owl', 'light', '#fbfbfb', '#eff3f5', '#344b5c', '#2456a3', syntax.paper),
    palette('darcula', 'JetBrains Darcula', 'dark', '#2b2b2b', '#3c3f41', '#d4d7dc', '#81b6ff', syntax.studio),
    palette('poimandres', 'Poimandres', 'dark', '#1b1e28', '#252a37', '#e4f0fb', '#5de4c7', syntax.teal),
    palette('vitesse-dark', 'Vitesse Dark', 'dark', '#121212', '#1c1c1c', '#dbdbd7', '#4ec9b0', syntax.teal),
    palette('vitesse-black', 'Vitesse Black', 'dark', '#000000', '#101010', '#e0e0dc', '#65cda9', syntax.teal),
    palette('vitesse-light', 'Vitesse Light', 'light', '#ffffff', '#f5f5f2', '#353535', '#00765e', syntax.neutral),
    palette('flexoki-dark', 'Flexoki Dark', 'dark', '#100f0f', '#1c1b1a', '#cecdc3', '#3aa99f', syntax.forest),
    palette('min-dark', 'Min Dark', 'dark', '#1f1f1f', '#292929', '#e2e2e2', '#a9c3e8', syntax.soft),
    palette('min-light', 'Min Light', 'light', '#ffffff', '#f4f4f4', '#333333', '#325e98', syntax.neutral),
    palette('horizon-dark', 'Horizon Dark', 'dark', '#1c1e26', '#232530', '#e0e0e0', '#efb38a', syntax.soft),
    palette('horizon-bright', 'Horizon Bright', 'light', '#fdf0ed', '#fadad1', '#403c42', '#982d52', syntax.dawn),
    palette('nightfox', 'Nightfox', 'dark', '#192330', '#212e3f', '#cdcecf', '#86b6e9', syntax.fox),
    palette('dayfox', 'Dayfox', 'light', '#f6f2ee', '#ede5df', '#3d2b5a', '#315f83', syntax.dawn),
    palette('duskfox', 'Duskfox', 'dark', '#232136', '#302d45', '#e0def4', '#c4a7e7', syntax.rose),
    palette('carbonfox', 'Carbonfox', 'dark', '#161616', '#252525', '#f2f4f8', '#78a9ff', syntax.fox),
    palette('sonokai', 'Sonokai', 'dark', '#2c2e34', '#363944', '#e2e2e3', '#fc9867', syntax.monokai),
    palette('dark-purple', 'Dark Purple Theme', 'dark', '#211d30', '#302940', '#e4def5', '#bfa0ff', syntax.purple),
    palette('studio-light', 'Studio Themes · Cloudy Blue', 'light', '#f4f8fd', '#e6effa', '#26384f', '#245b9f', syntax.paper),
    palette('studio-themes', 'Studio Themes · Islands Darcula', 'dark', '#202124', '#2b2d30', '#dfe1e5', '#82b1ff', syntax.studio),
    palette('vscode-dark', 'VS Code Dark+', 'dark', '#1e1e1e', '#252526', '#d4d4d4', '#75beff', syntax.studio),
    palette('vscode-light', 'VS Code Light+', 'light', '#ffffff', '#f3f3f3', '#242424', '#005fb8', syntax.paper),
    palette('monokai-classic', 'Monokai Classic', 'dark', '#272822', '#34352d', '#f8f8f2', '#a6e22e', syntax.monokai),
    palette('panda', 'Panda Theme', 'dark', '#292a2b', '#333537', '#e6e6e6', '#19f9d8', syntax.teal),
    palette('synthwave-84', 'SynthWave ’84', 'dark', '#262335', '#34294f', '#f4eaf6', '#ff80d4', syntax.purple),
    palette('cyberpunk-2077', 'Cyberpunk 2077', 'dark', '#000814', '#09172a', '#e1f4ff', '#ffdd00', syntax.purple),
    palette('laserwave', 'LaserWave', 'dark', '#27212e', '#352d40', '#ffffff', '#eb9ad2', syntax.purple),
    palette('andromeda', 'Andromeda', 'dark', '#23262e', '#2c303a', '#e5e8f0', '#00e8c6', syntax.teal),
    palette('aurora-x', 'Aurora X', 'dark', '#07090f', '#101623', '#d9e2ff', '#86a5ff', syntax.tokyo),
    palette('shades-of-purple', 'Shades of Purple', 'dark', '#2d2b55', '#393769', '#f3efff', '#fad000', syntax.purple),
    palette('cobalt2', 'Cobalt2', 'dark', '#193549', '#122738', '#ffffff', '#ffc600', syntax.ayu),
    palette('popping-and-locking', 'Popping and Locking', 'dark', '#181921', '#242733', '#ebdbb2', '#fabd2f', syntax.gruvbox),
    palette('matrix', 'Matrix', 'dark', '#020904', '#07170d', '#bcf7c8', '#36ff78', syntax.matrix),
    palette('terminal-green', 'Terminal Green', 'dark', '#0b120e', '#111e17', '#c5e4ca', '#81d899', syntax.matrix),
    palette('retro-amber', 'Retro Amber', 'dark', '#150f09', '#241a0d', '#ffe4b0', '#ffb84d', syntax.amber),
  ];
  const stock = {
    dark: { bg: '#090c0d', panel: '#11161a', raised: '#182026', ink: '#ffffff', accent: '#b7b6e9' },
    light: { bg: '#f6f7f8', panel: '#ffffff', raised: '#eef1f3', ink: '#171e23', accent: '#514b84' },
  };
  const THEMES = ['system', 'light', 'dark', ...palettes.map(item => item.id)];
  const presets = new Map(palettes.map(p => [p.id, p]));
  const THEME_NAME_LIMIT = 60;
  const themeNameKey = name => name.trim().normalize('NFKC').toLowerCase();
  const reservedNames = new Set(['Same as system', 'Dark', 'Light', ...palettes.map(p => p.name)].map(themeNameKey));
  function themeNameTaken(name, customThemes = [], exceptId) {
    const key = themeNameKey(name);
    return reservedNames.has(key) || customThemes.some(p => p.id !== exceptId && themeNameKey(p.name) === key);
  }

  const isTheme = (id, customThemes = []) => THEMES.includes(id) || customThemes.some(p => p.id === id);
  const themeSource = (id, customThemes = []) => getTheme(id, customThemes)?.scheme || (id === 'system' || id === 'light' ? id : 'dark');
  const isHexColor = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  const isAccent = value => value === '' || value === 'system' || isHexColor(value);

  // Only store the four editable colors and a built-in base for syntax and effects.
  // A copy must still work if the user later deletes the theme it came from.
  function normalizeCustomThemes(input) {
    if (!Array.isArray(input)) return [];
    const result = [], ids = new Set(), names = new Set(reservedNames);
    for (const item of input) {
      if (!item || typeof item.name !== 'string' || typeof item.id !== 'string') continue;
      const { id, base, bg, panel, ink, accent } = item;
      const name = item.name.trim();
      if (!/^custom-[a-zA-Z0-9-]{1,48}$/.test(id) || ids.has(id) || !name || name.length > THEME_NAME_LIMIT ||
          /[\r\n\t]/.test(name) || names.has(themeNameKey(name)) || base === 'system' || !THEMES.includes(base) ||
          ![bg, panel, ink, accent].every(isHexColor)) continue;
      ids.add(id);
      names.add(themeNameKey(name));
      result.push({ id, name, base, bg: bg.toLowerCase(), panel: panel.toLowerCase(),
        ink: ink.toLowerCase(), accent: accent.toLowerCase() });
    }
    return result;
  }

  function getTheme(id, customThemes = []) {
    const preset = presets.get(id);
    if (preset) return preset;
    const saved = customThemes.find(p => p.id === id);
    if (!saved) return;
    const { name, base, bg } = saved;
    const parent = presets.get(base);
    const highlights = parent ? [parent.keyword, parent.symbol, parent.value, parent.string]
      : base === 'light' ? syntax.paper : syntax.github;
    const dark = luminance(bg) < .179;
    // A single foreground must be legible on both surfaces. If they have opposite
    // brightness, tint the panel just enough for the foreground to work on both.
    const panel = readable(saved.panel, dark ? '#ffffff' : '#000000', !dark);
    const surface = (luminance(bg) > luminance(panel)) === dark ? bg : panel;
    const ink = readable(saved.ink, surface, dark);
    const accent = readable(saved.accent, surface, dark);
    const p = palette(id, name, dark ? 'dark' : 'light', bg, panel, ink, accent, highlights);
    if (!hasContrast(ink, p.raised, dark) || !hasContrast(accent, p.raised, dark)) p.raised = panel;
    return { ...p, base };
  }

  // Profiles keep the choice, while each device supplies its own color at runtime.
  function accentOverride({ accentColor, systemAccentColor }) {
    const color = accentColor === 'system' ? systemAccentColor : accentColor;
    return isHexColor(color) ? color.toLowerCase() : '';
  }

  function rgb(hex) {
    return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  }
  function mix(from, to, amount) {
    const end = rgb(to);
    return '#' + rgb(from).map((n, i) => Math.round(n + amount * (end[i] - n)).toString(16).padStart(2, '0')).join('');
  }
  function luminance(hex) {
    const [r, g, b] = rgb(hex).map(n => n <= 10 ? n / 3294.6 : ((n / 255 + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b;
  }

  function hasContrast(color, surface, dark) {
    const a = luminance(color) + .05, b = luminance(surface) + .05;
    return (dark ? a / b : b / a) >= 4.5;
  }

  // Keep the stored color intact. Only adjust its displayed shade if it would
  // disappear on this theme, including the tinted background of selected rows.
  function readable(color, surface, dark, selected = false) {
    const target = dark ? '#ffffff' : '#000000';
    for (let step = 0; step < 100; step++) {
      const candidate = step ? mix(color, target, step / 100) : color;
      const background = selected ? mix(surface, candidate, .19) : surface;
      if (hasContrast(candidate, background, dark)) return candidate;
    }
    return target;
  }

  function themeVariables(preferences, isDark) {
    const { theme, customThemes } = preferences;
    const custom = getTheme(theme, customThemes);
    const override = accentOverride(preferences);
    if (!custom && !override) return {};
    const source = custom?.scheme || themeSource(theme);
    const dark = source === 'system' ? isDark : source === 'dark';
    const p = custom || stock[dark ? 'dark' : 'light'];
    const surfaces = [p.bg, p.panel, p.raised].sort((a, b) => luminance(a) - luminance(b));
    const surface = dark ? surfaces[2] : surfaces[0];
    const accent = override ? readable(override, surface, dark) : p.accent;
    const highContrast = custom && (custom.base || theme).startsWith('high-contrast-');
    const variables = {
      '--accent': accent,
      '--accent-text': dark ? (custom?.base ? '#000000' : '#0c0d12') : '#ffffff',
      '--active-text': readable(accent, p.bg, dark, true),
      '--accent-hover': mix(accent, dark ? '#ffffff' : '#000000', .16),
    };
    if (custom) Object.assign(variables, {
      '--bg': p.bg, '--panel': p.panel, '--raised': p.raised,
      '--ink': rgb(p.ink).join(' '), '--text': p.ink,
      '--muted': readable(mix(p.panel, p.ink, highContrast ? .91 : .78), surface, dark),
      '--line': mix(p.panel, p.ink, highContrast ? .60 : .12),
      '--field-line': mix(p.panel, p.ink, highContrast ? .78 : .24),
      '--code-bg': p.panel, '--code-comment': readable(mix(p.panel, p.ink, highContrast ? .9 : .68), p.panel, dark),
      '--code-keyword': readable(p.keyword, p.panel, dark),
      '--code-name': readable(p.symbol, p.panel, dark),
      '--code-value': readable(p.value, p.panel, dark),
      '--code-string': readable(p.string, p.panel, dark),
    });
    return variables;
  }

  const api = { THEMES, palettes, stock, getTheme, themeSource, isTheme, isHexColor, isAccent, accentOverride,
    themeVariables, normalizeCustomThemes, themeNameTaken, themeNameKey, THEME_NAME_LIMIT };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.ArtemioThemes = api;
})();
