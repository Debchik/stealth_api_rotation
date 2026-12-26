const chrome = globalThis.chrome;
const locale = ArtemioI18n.resolveLocale(...navigator.languages, navigator.language);
const t = ArtemioI18n.translator(locale);
const allow = document.getElementById('allow');
const status = document.getElementById('status');
ArtemioI18n.localizeDocument(document, locale);
document.title = t('extension.title');
document.querySelector('h1').textContent = t('extension.heading');
document.getElementById('description').textContent = t('extension.description');
allow.textContent = t('extension.allow');

allow.onclick = async () => {
  allow.disabled = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach(track => track.stop());
    await chrome.storage.local.set({ enabled: true });
    status.textContent = t('extension.ready');
  } catch {
    await chrome.storage.local.set({ enabled: false });
    status.textContent = t('extension.denied');
  } finally { allow.disabled = false; }
};
