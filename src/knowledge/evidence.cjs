const { queryTerms } = require('./library.cjs');

// Bind a value to its unit. A year elsewhere in a paragraph about money is
// insufficient, as is a currency without an amount.
const CARDINALS = [
  /ноль|нул[яю]|один|одн(?:а|о|у|ого|ой|ом|им)|дв(?:а|е|ух|ум|ое)|три|трое|тр[её][хм]|четыр(?:е|[её][хм])/,
  /(?:пят|шест|сем|восем|девят|десят)(?:ь|и)|восьми|(?:один|две|три|четыр|пят|шест|сем|восем|девят)надцат[ьи]/,
  /(?:два|три)дцат[ьи]|сорок[а]?|(?:пять|шесть|семь|восемь)десят|девяносто|сто|двести|триста|сотн[яию]|тысяч[аиу]?|несколько/,
  /zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen/,
  /(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand/,
].map(pattern => pattern.source).join('|');
const VALUE = '(?:^|[^\\p{L}\\d])(?:\\d+|(?:' + CARDINALS + ')(?!\\p{L}))';
const NUMBER = new RegExp(VALUE, 'iu');
const measured = units => new RegExp(VALUE + '\\s*(?:' + units.source + ')', 'iu');
const PRICE = /сколько денег|сколько (?:\S+ ){0,3}(?:стои|запла|потрат|обош[её]л|обходит)|сколько рубл|(?:какая|какова|какую) (?:цена|стоимость)|(?:лимит|ограничени\p{L}*) (?:по |на )?сумм|how much (?:.{0,80}\b(?:cost|pay|paid)\b|money)|\bwhat (?:is )?(?:the )?price\b/iu;
const FREE = /бесплатн|без оплаты|\bfree(?: of charge)?\b|no charge/iu;
const CURRENCY = /[₽€$£¥₹]|(?:USD|EUR|GBP|RUB|RUR|CNY|JPY|INR|CAD|AUD|CHF|KZT|UAH)\b|руб(?:\.|л)|р\.|доллар|евро|фунт|dollars?|euros?|pounds?|credits?/iu;
const AMOUNT = measured(CURRENCY);
const PREFIX_AMOUNT = new RegExp('(?:' + CURRENCY.source + ')\\s*\\d', 'iu');
const PROCEDURE = /как (?:подключить|установить|включить|отключить|настроить|зарегистрироваться)|how (?:to|do I) (?:connect|install|enable|disable|configure|register)/iu;
const REQUIREMENT = /обязател|требуется|необходим[аоы]? (?:для|всем)|\b(?:mandatory|required|compulsory)\b/iu;
const INSTRUCTION = /перейдите|нажмите|выберите|откройте|введите|заполните|отправьте|скачайте|обратитесь|через |раздел|меню|настройк|https?:|(?:^|\s)\d+[.)] |\b(?:open|click|select|enter|via|settings|menu|fill|send|download)\b/iu;
const MEASURES = [
  [/на каком этаже|какой этаж|\b(?:which|what) floor\b/iu,
    /(?:\d+(?:-?[йм]|-?ом)?|(?:перв|втор|трет|четв[её]рт|пят|шест|седьм|восьм|девят|десят|цокольн|последн)\p{L}{1,3})\s+этаж|этаж\s*[:№-]?\s*\d+|(?:\d+(?:st|nd|rd|th)?|ground|first|second|third|fourth|top)\s+floor|floor\s+\d+/iu],
  [/(?:какая|како[йв]а?) (?:вес|масса|нагрузка)|сколько весит|\b(?:how heavy|how much .{0,45}weigh|weight limit|maximum weight)\b/iu,
    measured(/кг|килограмм|грамм|тонн|г(?!\p{L})|kg|kilograms?|lb|pounds?|grams?|tons?/iu)],
  [/(?:какая|како(?:й|ва|е|во)) (?:длин[аы]|ширин[аы]|высот[аы]|глубин[аы]|расстояние)|\b(?:how tall|how wide|how deep|what .{0,30}(?:length|height|width|depth))\b/iu,
    measured(/(?:кило|милли|санти)?метр|[скм]?м(?!\p{L})|inch|feet|ft|(?:milli|centi|kilo)?met(?:er|re)|[cmk]?m\b/iu)],
  [/когда (?:открыва|закрыва)|до скольки (?:открыт|работа)/iu,
    /\d{1,2}(?::\d\d|\s*час)|(?:до|после|с|в) \d{1,2}(?!\d)|круглосуточ|полноч|полдень|утром|вечером|выходн|будням|ежедневно|завтра|сегодня|\d{1,2} (?:янв|фев|мар|апр|мая|июн|июл|авг|сен|окт|ноя|дек)/iu],
  [/адрес электронн\p{L}* почт|какой (?:e-?mail|имейл)|\be-?mail address\b/iu, /[^\s@]+@[^\s@]+\.[^\s@]+/u],
  [/когда .{0,55}(?:открыли?|открыла|открылся|основан|основал|создал)|when .{0,40}(?:open|found|establish)ed/iu,
    /\d|год|лет |дн[яей] |вчера|сегодня|недел|месяц|весной|зимой|осенью|летом|ago|last |yesterday|today/iu],
  [/в каком году|what year/iu, /(?:18|19|20|21)\d{2}/u],
  [/во сколько (?!раз|обош|обходит|стои)|в какое время|what time/iu, /\d{1,2}(?::\d\d|\s*(?:час|[ap]\.?m\b))|полноч|полдень|\b(?:noon|midnight)\b/iu],
  [/точн\p{L}* (?:срок|дедлайн)|на какой день|какого числа/iu,
    /\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2} (?:янв|фев|мар|апр|мая|июн|июл|авг|сен|окт|ноя|дек)|понедельник|вторник|среду|четверг|пятниц|суббот|воскресен/iu],
  [/точн\p{L}* адрес|почтовый адрес|street address/iu, /улиц|проспект|переул|шоссе|(?:ул|пер|просп)\.|street|avenue/iu],
  [/в каком городе|which city/iu, /(?:^|\s)(?:[вВ]|[гГ]ороде|[гГ]\.|in)\s+\p{Lu}\p{Ll}{2,}/u],
  [/средн\p{L}* оценк/iu, /(?:средн\p{L}* оценк|рейтинг|звезд|звёзд).{0,25}\d|\d.{0,15}(?:из (?:5|10)|звезд|звёзд)/iu],
  [/сколько баллов мне|какую оценку мне/iu, /(?:получил|поставил|выставил|набра|оценен|оценён|начисл).{0,45}\d|\d+\s+(?:из\s+\d|балл.{0,15}(?:получ|постав|начисл))/iu],
];
const UNITS = /(?:^|\s)(?:сколько |в |во |how many )(минут|секунд|час|километр|метр|мегабайт|гигабайт|рубл|страниц|балл|minutes?|hours?|pages?)/iu;
const SYMBOLS = { минут: 'мин', секунд: 'сек', час: 'ч', километр: 'км', метр: 'м', мегабайт: 'мб', гигабайт: 'гб', страниц: 'стр', рубл: '₽' };

function namedAnswer(query, text) {
  if (/(?:[—–-]|:)\s*[«"„“]?\p{Lu}\p{Ll}/u.test(text)) return true;
  if (/(?:звали|зовут|называется|по имени|марки)[ \t]+[«"„“]?\p{Lu}/u.test(text)) return true;
  const noun = query.match(/(?:как назыв\p{L}*|какой марки)\s+(\p{L}{3,})/iu)?.[1];
  if (!noun) return false;
  return new RegExp('(?:' + noun.toLowerCase() + '|' + noun[0].toUpperCase() + noun.slice(1) + ')[ \\t]+(?:[«"„“]|\\p{Lu}\\p{Ll})', 'u').test(text);
}

const QUANTITIES = [
  [/сколько человек|состав (?:компании|группы|семьи|команды|делегации)/iu,
    new RegExp(measured(/человек|чел\.|участник|взросл|дет|гост|сотрудник/iu).source + '|в состав вошли|состоит из', 'iu')],
  [/за (?:какое|сколько) время|за сколько (?:дней|недель)|сколько (?:времени|жд|длил|заня)|как долго|how long/iu,
    measured(/секунд|минут|час|дн|день|сут|недел|месяц|год|лет|мин\.|ч\.|seconds?|days?|hours?|minutes?|weeks?|months?|years?/iu)],
];

function requestedQuantity(query) {
  return QUANTITIES.find(([request]) => request.test(query))?.[1];
}

// Keep subject words out of the evidence provided by a unit or question
// template. If the text paraphrases the subject completely, leave topic
// verification to the pair scorer. Explicitly conflicting names always lose.
const GENERIC = /^(?:цен|стоим|стои|обход|обош|врем|длит|длил|занял|минут|секунд|час|человек|дней|недел|зовут|звали|наз[ыв]|марк|каков|cost|price|take|long|many|day|hour|minute)/iu;
const quoted = text => Array.from(text.matchAll(/[«"“„]([^»"”“,\n]{1,100})[»"”“]/gu), match => match[1].toLowerCase());

function conflictingNames(names, text) {
  if (!names.length) return false;
  const mentioned = quoted(text);
  return mentioned.length > 0 && !mentioned.some(name => names.includes(name));
}

// A value may have the right format without identifying what it refers
// to. Only a confident pair match can resolve a fully paraphrased subject.
function needsConfirmation(query, text) {
  if (PRICE.test(query) || requestedQuantity(query)) {
    const subjects = queryTerms(query).filter(term => !GENERIC.test(term));
    const terms = new Set(queryTerms(text));
    return subjects.length > 0 && !subjects.some(term => terms.has(term));
  }
  return PROCEDURE.test(query) && !INSTRUCTION.test(text);
}

function verifiesSubject(query, text, matches, requireSubject = false) {
  const subjects = queryTerms(query).filter(term => !GENERIC.test(term));
  const names = quoted(query);
  const sentences = text.split(/(?<=[.!?;])\s+/u);
  const terms = new Set(queryTerms(text));
  const shared = subjects.filter(term => terms.has(term));
  if (requireSubject && subjects.length && !shared.length) return false;
  return sentences.some(sentence => {
    if (!matches(sentence)) return false;
    if (conflictingNames(names, sentence)) return false;
    if (!shared.length) return true;
    const local = queryTerms(sentence);
    return shared.some(term => local.includes(term));
  });
}

function supportsFact(query, text) {
  const clean = text.replace(/\s+/gu, ' ');
  // A policy by itself does not describe the steps to perform the action.
  if (PROCEDURE.test(query) && REQUIREMENT.test(clean) && !INSTRUCTION.test(clean) &&
      !/[.!?]\s+\p{L}/u.test(clean)) return false;
  const price = PRICE.test(query);
  const names = quoted(query);
  if (conflictingNames(names, clean)) return false;
  if (price && !verifiesSubject(query, clean, sentence =>
    FREE.test(sentence) || AMOUNT.test(sentence) || PREFIX_AMOUNT.test(sentence))) return false;
  const quantity = requestedQuantity(query);
  if (quantity && !verifiesSubject(query, clean, sentence => quantity.test(sentence))) return false;
  for (const [request, expected] of MEASURES) {
    if (request.test(query) && !expected.test(clean)) return false;
  }
  if (/(?:какая|каков[аы]?|размер) скидк|how much .{0,30}discount/iu.test(query) && !/скидк|снижен|discount|%/iu.test(clean)) return false;
  if (/процент|\bpercent\b/iu.test(query)) {
    if (!/%|процент|percent/iu.test(clean)) return false;
    if (/процентн\p{L}* ставк/iu.test(query) && !/ставк.{0,50}(?:%|процент)|%.{0,50}ставк/iu.test(clean)) return false;
  }
  const unit = UNITS.exec(query)?.[1].toLowerCase().replace(/s$/, '');
  if (unit && !price) {
    const symbol = SYMBOLS[unit] || unit;
    const matcher = measured(new RegExp(unit + '|' + symbol + '(?!\\p{L})', 'iu'));
    if (!verifiesSubject(query, clean, sentence => matcher.test(sentence))) return false;
  }
  if (!price && /(?:^|\s)(?:сколько |how many |размер выборки)/iu.test(query) && !NUMBER.test(clean)) return false;
  if (/как (?:звали|зовут|называ(?:л|ет))|какой марки/iu.test(query)) return verifiesSubject(query, clean, sentence => namedAnswer(query, sentence), true);
  const object = query.match(/какой номер (\p{L}{4,})/iu)?.[1];
  if (object && !new RegExp(object.slice(0, -1) + '.{0,40}\\d|\\d.{0,35}' + object.slice(0, -1), 'iu').test(clean)) return false;
  return true;
}

module.exports = { supportsFact, requestedQuantity, needsConfirmation };
