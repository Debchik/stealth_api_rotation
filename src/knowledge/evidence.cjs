// Check the requested value in the excerpt itself. A neighbouring date,
// chapter number or timestamp is not evidence for a price or a distance.
const NUMBER = /(?:^|[^\p{L}\d])(?:\d|один(?!ак)|одна(?!ко)|одного|дв[аеух]|тр[иеё]|четыр|пят|шест|семь|восем|девят|десят|сотн|тысяч)/iu;
const PRICE = /сколько денег|сколько (?:\S+ ){0,3}(?:стои|запла|потрат|обош[её]л)|сколько рубл|how much (?:did .+ (?:cost|pay)|money)/iu;
const FREE = /бесплатн|без оплаты|free of charge/iu;
const MEASURES = [
  [/в каком году|what year/iu, /(?:18|19|20|21)\d{2}/u],
  [/во сколько (?!раз|обош)|в какое время|what time/iu, /\d{1,2}(?::\d\d|\s*час)|полноч|полдень/iu],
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
  if (/(?:звали|зовут|называется|по имени|марки)[ \t]+[«"„“]?\p{Lu}/u.test(text)) return true;
  const noun = query.match(/(?:как назыв\p{L}*|какой марки)\s+(\p{L}{3,})/iu)?.[1];
  if (!noun) return false;
  return new RegExp('(?:' + noun.toLowerCase() + '|' + noun[0].toUpperCase() + noun.slice(1) + ')[ \\t]+(?:[«"„“]|\\p{Lu}\\p{Ll})', 'u').test(text);
}

// Distinguish a count from a respondent ID, an ordinal or an unrelated
// number. A matching unit and the subject must occur in the same sentence.
const QUANTITIES = [
  [/сколько человек|состав (?:компании|группы|семьи|команды|делегации)/iu,
    /(?:^|[^\p{L}\d])(?:\d+|один|одного|два|двое|двух|три|трое|тр[её]х|четыр[её]х?|пять|шесть|семь|восемь|девять|десять)\s+(?:человек|чел\.|участник|взросл|дет|гост|сотрудник)|в состав вошли|состоит из/iu],
  [/за (?:какое|сколько) время|за сколько (?:дней|недель)|сколько (?:жд|длил|заня)|how long/iu,
    /(?:^|[^\p{L}\d])(?:\d+|один|одного|дв[ае]|двух|три|тр[её]х|четыр[её]х?|пять|несколько)\s*(?:секунд|минут|час|дн|день|сут|недел|месяц|год|лет|мин\.|ч\.|days?|hours?|minutes?)/iu],
];

function requestedQuantity(query) {
  return QUANTITIES.find(([request]) => request.test(query))?.[1];
}

function supportsFact(query, text) {
  const clean = text.replace(/\s+/gu, ' ');
  const free = PRICE.test(query) && FREE.test(clean);
  if (PRICE.test(query) && !free && !/₽|€|\$|рубл|\d\s*р\.|доллар|евро/iu.test(clean)) return false;
  const quantity = requestedQuantity(query);
  if (quantity && !quantity.test(clean)) return false;
  for (const [request, expected] of MEASURES) {
    if (request.test(query) && !expected.test(clean)) return false;
  }
  if (/процент|\bpercent\b/iu.test(query)) {
    if (!/%|процент|percent/iu.test(clean)) return false;
    if (/процентн\p{L}* ставк/iu.test(query) && !/ставк.{0,50}(?:%|процент)|%.{0,50}ставк/iu.test(clean)) return false;
  }
  const unit = UNITS.exec(query)?.[1].toLowerCase().replace(/s$/, '');
  if (unit && !free) {
    const symbol = SYMBOLS[unit] || unit;
    const matcher = new RegExp('(?:^|[^\\p{L}])(?:' + unit + '|' + symbol + '(?!\\p{L}))', 'iu');
    if (!matcher.test(clean)) return false;
  }
  if (!free && /(?:^|\s)(?:сколько |how many |размер выборки)/iu.test(query) && !NUMBER.test(clean)) return false;
  if (/как (?:звали|зовут|называ(?:л|ет))|какой марки/iu.test(query)) return namedAnswer(query, text);
  const object = query.match(/какой номер (\p{L}{4,})/iu)?.[1];
  if (object && !new RegExp(object.slice(0, -1) + '.{0,40}\\d|\\d.{0,35}' + object.slice(0, -1), 'iu').test(clean)) return false;
  return true;
}

module.exports = { supportsFact, requestedQuantity };
