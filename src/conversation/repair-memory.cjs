const { repairClaim } = require('./speech-repair.cjs');
const { expectsContinuation, isSpeechFiller } = require('./speech-content.cjs');

const REVISION = /(?:^|[ ,.…—–-])(?:(?:ой|oops|sorry)[ ,]+)?(точнее|вернее|поправлюсь|more precisely|more accurately|let me correct that)(?:[ ,—–-]+|$)/iu;
// A short, impersonal statement is a better candidate than a personal
// detail or a time-sensitive fact. ASR may spell out dates and amounts.
const EXCLUDE = new Set([
  ...'или либо наверное возможно кажется наверно or maybe perhaps probably'.split(' '),
  ...'я мы мне меня мой моя моё мое имя код пин i we me my our name card code pin'.split(' '),
  ...'сегодня завтра вчера today tomorrow yesterday monday tuesday wednesday thursday friday saturday sunday'.split(' '),
  ...'january february march april may june july august september october november december'.split(' '),
  ...'один одна две сто one two three ten eleven twelve twenty thirty forty fifty'.split(' '),
]);
const PRIVATE = /^(?:наш|фамил|парол|секрет|токен|почт|телефон|адрес|номер|карт[аыу]$|паспорт|диагноз|логин|цен[аыу]$|сумм|рубл|доллар|евро|passw|secret|token|phone|email|address|number|account|diagnos|login|price|amount|dollar|euro)/u;
const CALENDAR = /^(?:встреч|январ|феврал|март|апрел|ма[йяе]|ию[нл]|август|сентябр|октябр|ноябр|декабр|понедельник|вторник|сред[ау]$|четверг|пятниц|суббот|воскресень|meeting)/u;
const NUMBER = /^(?:два|три|четыр|пят|шест|семь|восем|девят|десят|тысяч|миллион|four|five|six|seven|eight|nine|hundred|thousand|million)/u;
const plain = text => /^[\p{L}\p{M} –—-]+$/u.test(text);
const unsafe = word => EXCLUDE.has(word) || PRIVATE.test(word) || CALENDAR.test(word) || NUMBER.test(word);

function microphone(line) {
  return line?.source === 'Me' && !line.duringVoicePlayback && !line.superseded && line.text?.length <= 240;
}

function adjacent(first, next) {
  if (!microphone(first) || !microphone(next) || first.speaker !== next.speaker) return false;
  const end = first.speechEndedAt ?? first.at + (first.duration || 0);
  return next.at > first.at && next.at >= end - 0.25 && next.at <= end + 2.5;
}

// Look up a single correction on demand in this turn's existing transcript
// window. No cache or inferred association survives a chat change.
function rememberedRepair(recent, claim) {
  if (!claim || claim.length > 150 || !plain(claim)) return;
  const words = claim.split(' ');
  if (words.length < 3 || words.some(unsafe)) return;
  let answer, key;
  for (let i = Math.max(0, recent.length - 64); i < recent.length; i++) {
    const line = recent[i];
    if (!microphone(line)) continue;
    const text = line.text.trim().replace(/\s+/gu, ' ');
    const marker = REVISION.exec(text);
    if (!marker) continue;
    let before = text.slice(0, marker.index).trim();
    if (!before) {
      if (!adjacent(recent[i - 1], line)) continue;
      before = recent[i - 1].text.trim();
    }
    before = before.replace(/[.,…—–-]+$/u, '').trim();
    if (!plain(before) || repairClaim(before) !== claim) continue;
    const next = recent[i + 1];
    if (adjacent(line, next) && REVISION.exec(next.text.trim())?.index === 0) return;
    const detail = text.slice(marker.index + marker[0].length).replace(/\.$/u, '').trim();
    if (!detail || detail.length > 60 || REVISION.test(detail) || !plain(detail) || !/\p{L}$/u.test(detail) ||
        isSpeechFiller(detail) || expectsContinuation(detail)) return;
    const corrected = repairClaim(detail);
    if (!corrected || corrected.split(' ').some(unsafe) || (' ' + claim + ' ').includes(' ' + corrected + ' ')) return;
    if (key && key !== corrected) return;
    key = corrected;
    answer = (/[а-яё]/iu.test(marker[1]) ? 'Точнее, ' : 'More precisely, ') + detail + '.';
  }
  return answer;
}

module.exports = { rememberedRepair };
