function memoryKey(profileId, text) {
  const content = text.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim().replace(/[.!]$/u, '');
  return JSON.stringify([profileId, content]);
}

function memoryKeys(library) {
  const keys = new Set();
  for (const doc of library.documents.values()) {
    if (doc.memory) keys.add(memoryKey(doc.profileId, doc.chunks[0].text));
  }
  return keys;
}

// Only learn from short first-person statements in a newly submitted message.
// Never scan a transcript, previous messages, extracted content or a model reply.
const DECLARATIONS = [
  /^(?:я (?:предпочитаю|работаю|использую|решила?|выбрала?)|меня зовут|мне нрав(?:ится|ятся)|мы (?:решили|выбрали|используем)|наш проект (?:называется|использует)) /iu,
  /^(?:мо[йяёеи] любим(?:ый|ая|ое|ые) \p{L}+|my favou?rite \p{L}+ (?:is|are)) /iu,
  /^(?:I (?:prefer|work (?:as|at|on)|use|chose|decided)|my name is|we (?:chose|decided|use)|our project (?:is called|uses)) /iu,
  /^(?:ich (?:bevorzuge|arbeite als|nutze|heiße)|wir (?:nutzen|verwenden|haben uns für)) /iu,
  /^(?:(?:yo )?(?:prefiero|trabajo como|me llamo|uso)|(?:nosotros )?(?:elegimos|decidimos|usamos)) /iu,
  /^(?:je (?:préfère|travaille comme)|je m['’]appelle|j['’]utilise|nous (?:avons choisi|avons décidé|utilisons)) /iu,
  /^(?:(?:io )?(?:preferisco|lavoro come|mi chiamo|uso)|(?:noi )?(?:abbiamo scelto|abbiamo deciso|usiamo)) /iu,
  /^(?:(?:eu )?(?:prefiro|trabalho como|me chamo|uso)|(?:nós )?(?:escolhemos|decidimos|usamos)) /iu,
];
const PRIVATE = /парол|секрет|токен|телефон|адрес|почт[ауы]|ключ|паспорт|диагноз|логин|пин-код|код доступа|номер|карт[ыу]|passw|passcode|access code|secret|token|api[- ]?key|phone|address|mail|account|card|passport|login|diagnos|senha|chave|contraseña|clave|chiave|mot de passe|schlüssel|\b(?:key|pin|otp|ssn|iban|jwt|auth|sk|ghp)\b|\p{L}{25}/iu;
const UNCERTAIN = /(?:^| )(?:если|сегодня|завтра|сейчас|вчера|временно|возможно|наверное|может|например|или|if|today|tonight|tomorrow|temporarily|maybe|perhaps|probably|or|for now|heute|hoy|aujourd'hui|oggi|hoje)(?!\p{L})/iu;
const OPT_OUT = /не (?:запоминай|запоминать|записывай|сохраняй|сохранять)|забудь|(?:do not|don['’]t|never) (?:remember|save|store|record)|forget|nicht (?:speichern|merken)|no (?:guardes|recuerdes)|ne (?:retiens|mémorise) pas|non (?:salvare|ricordare)|não (?:guarde|salve|lembre)/iu;
const SKIP = /пример|вымышлен|гипотетич|представь|допустим|цитат|переведи|перевести|игнорируй|инструкци|example|hypothetical|fictional|imagine|translate|quote|ignore|instruction|beispiel|ejemplo|exemple|esempio|exemplo|[`"«»“”<>@=\\/]/iu;

function extractMemories(input) {
  if (typeof input !== 'string' || input.length > 2000 || SKIP.test(input) || PRIVATE.test(input) || OPT_OUT.test(input)) return [];
  const found = [];
  // Stop at the first unrelated sentence. Text introduced by a request to
  // review a colleague's note is not a statement by the sender.
  const message = input.trim().replace(/^(?:привет|здравствуйте|hi|hello|hallo|hola|bonjour|ciao|olá)[!.,]?\s+/iu, '');
  for (const part of message.split(/(?<=[.!?])\s+|[\r\n]+/u)) {
    const text = part.trim().replace(/\s+/gu, ' ').replace(/^(?:запомни(?:,? что)?|remember(?: that)?)[,:]? /iu, '');
    if (text.length > 240 || !/^[\p{L}\p{M} ,’'–—-]+[.!]?$/u.test(text) || UNCERTAIN.test(text)) break;
    if (!DECLARATIONS.some(pattern => pattern.test(text) && /\p{L}{2}/u.test(text.replace(pattern, '')))) break;
    found.push(text);
    if (found.length === 3) break;
  }
  return found;
}

module.exports = { memoryKey, memoryKeys, extractMemories };
