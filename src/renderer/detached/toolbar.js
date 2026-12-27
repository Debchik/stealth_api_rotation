const root = document.documentElement;
const buttons = document.querySelectorAll('button');
for (const button of buttons) {
  button.disabled = true;
  button.onclick = () => button.id === 'dock' ? window.tab.dock() : window.tab.toolbar(button.id);
}
window.tab.onContent(content => {
  root.lang = content.locale;
  const t = ArtemioI18n.translator(content.locale);
  document.title = t('Floating toolbar') + ' · Artёmio';
  const labels = {
    listen: content.listening ? 'Pause' : 'Listen', screen: 'Attach screenshot',
    'toggle-privacy': 'Privacy mode', show: 'Show / hide Artёmio', dock: 'Return to panel',
  };
  for (const button of buttons) {
    button.disabled = content.disabled || (button.id === 'listen' && content.audioDisabled);
    button.title = t(labels[button.id]);
    button.setAttribute('aria-label', button.title);
  }
  document.querySelector('#listen span').textContent = t(labels.listen);
  document.getElementById('listen').setAttribute('aria-pressed', String(content.listening));
  document.getElementById('toggle-privacy').setAttribute('aria-pressed', String(content.locked));
  document.body.hidden = false;
});
