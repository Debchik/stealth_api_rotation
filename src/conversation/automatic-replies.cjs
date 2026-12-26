const { groupTranscript, transcriptKey } = require('./transcript-groups.cjs');
const { automaticTranscriptEntries } = require('./transcript-window.cjs');
const { QUESTION_END, expectsContinuation, isFillerWord, speechWords } = require('./speech-content.cjs');

const REPLY_WINDOW_SECONDS = 20;
const CONFIRMATIONS = new Set(['да', 'нет', 'ок', 'окей', 'ага', 'угу', 'согласен', 'согласна', 'yes', 'no', 'ok', 'okay', 'sure', 'yep', 'nope']);
const ACKNOWLEDGMENTS = new Set(['спасибо', 'понял', 'поняла', 'понятно', 'ясно', 'хорошо', 'ладно', 'thanks', 'right', 'understood']);
const SHORT_REQUEST = /^(?:покажи(?:те)?|объясни(?:те)?|поясни(?:те)?|уточни(?:те)?|повтори(?:те)?|продолжай(?:те)?|помоги(?:те)?|explain|clarify|continue|repeat|help)$/u;
const OPEN_QUESTION = /^(?:а )?(?:(?:в|на|с|у|для|по) )?(?:кто|кого|кому|кем|что|чего|чем|где|когда|почему|зачем|как(?:ой|ая|ое|ие|ого|ому|им|ую|ом|ими|их)?|сколько|куда|откуда|who|what|where|when|why|how|which)(?: |$)/u;
const QUESTION_START = /^(?:do|did|can|could|would|will|are|is|should|have) (?:you|we|it|i)(?: |$)/u;

function turnKind(text) {
  const words = speechWords(text);
  const meaningful = words.filter(word => !isFillerWord(word));
  const content = meaningful.filter(word => !CONFIRMATIONS.has(word) && !ACKNOWLEDGMENTS.has(word));
  if (!content.length) {
    return meaningful.some(word => CONFIRMATIONS.has(word)) ? 'confirmation' : 'background';
  }
  if (expectsContinuation(text, words)) return 'unfinished';
  if (content.length > 1 || (content[0].length > 2 && QUESTION_END.test(text)) ||
      OPEN_QUESTION.test(content[0]) || SHORT_REQUEST.test(content[0])) return 'substantive';
  return 'short';
}

function questionWords(text = '') {
  const lastSentence = text.split(/(?<=[.!?…])\s+|\n+/u).filter(part => speechWords(part).length).at(-1)?.trim();
  if (!lastSentence || turnKind(lastSentence) !== 'substantive') return '';
  const words = speechWords(lastSentence).join(' ');
  return QUESTION_END.test(lastSentence) || OPEN_QUESTION.test(words) || QUESTION_START.test(words) ? words : '';
}

function isRecent(at, previousAt) {
  const age = at - previousAt;
  // Capture includes up to a quarter second before the first voiced frame.
  return age >= -0.25 && age <= REPLY_WINDOW_SECONDS;
}

function previousQuestion(session, group, lastSpeech, previousGroup) {
  const lastMessage = session.messages.findLast(message => !message.transcriptQuote);
  if (group.source === 'Me' && lastMessage?.role === 'assistant' && lastMessage.state === 'completed' &&
      !['notes', 'recap', 'email'].includes(lastMessage.kind) && lastMessage.completedAt >= (lastSpeech?.at ?? -Infinity) &&
      isRecent(group.at, lastMessage.completedAt)) return questionWords(lastMessage.text);
  if (!lastSpeech || (lastSpeech.source === group.source && lastSpeech.speaker === group.speaker)) return '';
  const previousEnd = lastSpeech.at + (lastSpeech.duration || 0);
  if (!isRecent(group.at, Math.min(group.at, previousEnd))) return '';
  const text = previousGroup?.keys.at(-1) === transcriptKey(lastSpeech) ? previousGroup.text : lastSpeech.text;
  return questionWords(text);
}

const QUESTION_MODES = new Set(['interview', 'recruiter', 'behavioral', 'coding', 'case', 'system-design', 'exam', 'exam-practice', 'assessment', 'project-defense']);
const REQUEST = /^(?:расскажите|расскажи|объясните|объясни|назовите|назови|опишите|опиши|поясните|поясни|покажите|покажи|сравните|сравни|напишите|напиши|предложите|предложи|решите|реши|приведите|приведи|спроектируйте|спроектируй|уточните|уточни|разберите|разбери|продолжай|повтори|explain|describe|compare|give me|tell (?:me|us)|walk (?:me|us) through|show (?:me|us)|implement|write|design|solve|list)(?: |$)/u;
const INDIRECT = /^(?:можете|можешь|можно ли|есть ли|были ли|был ли|приходилось ли|знакомы ли|как насчёт|have you|what about|how about|is there|are there)(?: |$)/u;
const LOGISTICS = /^(?:(?:звук есть|есть звук|сейчас видно демонстрацию экрана|видно (?:ли )?демонстрацию экрана|is (?:my|the) (?:screen|presentation) visible|can (?:everyone|you) see (?:the |my )?presentation)|(?:всем |все |вы |вам |нас |меня |мне |тебе |ты |хорошо |сейчас |ли )*(?:слышно|слышите|слышишь|видно|видите|видишь)(?: ли| меня| нас| мой| наш| экран| презентацию| слайды| хорошо| нормально| теперь| всем)*|давайте (?:пока )?(?:подождём|подождем|дождёмся|дождемся)(?: .*)?|(?:can|could) (?:you|everyone|everybody) (?:hear (?:me|us)|see (?:my |the )?(?:screen|slides))(?: clearly| now| well| okay)?)$/u;

const MEETING_CHECK = /^(?:можно (?:уже )?(?:начинать|начать)|все (?:уже )?(?:подключились|собрались)|(?:давайте )?(?:сделаем|устроим) (?:перерыв|паузу)|(?:у всех |у вас )?(?:работает (?:ли )?(?:звук|микрофон|камера)|(?:звук|микрофон|камера) работает)|can we (?:start|begin)|is everyone (?:here|connected)|(?:shall we |can we )?take a break|is (?:the )?audio working)$/u;
const { score, clauseKeys, sentencesOf } = require('./question-intent.cjs');

function detectQuestion(text, preferences = {}, context = '', semantic) {
  const threshold = 90 - (preferences.questionSensitivity ?? 50) * 0.48;
  const sentences = sentencesOf(text);
  const parts = [];
  let confidence = 0;
  for (const sentence of sentences) {
    const words = speechWords(sentence).join(' ').replace(/^(?:(?:и|ну|так|тогда|пожалуйста|please|so|okay) )+/u, '');
    if (!words || turnKind(sentence) === 'background') continue;
    const check = words.replace(/^(?:(?:а|теперь|как|сейчас) )+/u, '').replace(/ (?:сейчас|теперь|уже)$/u, '');
    const cues = {
      logistics: preferences.ignoreLogistics !== false && (LOGISTICS.test(check) || MEETING_CHECK.test(check)),
      request: REQUEST.test(words),
      open: OPEN_QUESTION.test(words) || QUESTION_START.test(words) || INDIRECT.test(words),
    };
    const prediction = semantic instanceof Map ? semantic.get(sentence)?.prediction : semantic;
    const result = score(sentence, words, cues, context,
      prediction?.intent === 'logistics' && preferences.ignoreLogistics === false ? undefined : prediction);
    if (result.intent === 'logistics' && preferences.ignoreLogistics !== false) continue;
    if (result.intent !== 'statement' && result.confidence >= threshold) {
      confidence = Math.max(confidence, result.confidence);
      parts.push(sentence);
    } else if (parts.length && result.intent === 'statement' && turnKind(sentence) !== 'background' &&
        expectsContinuation(parts.at(-1))) parts.push(sentence);
  }
  if (!confidence) return;
  const question = parts.join(' ');
  const keys = clauseKeys(parts, context);
  const clauses = parts.map((text, i) => ({ text, key: JSON.stringify(keys[i]), vector: semantic?.get?.(text)?.vector }));
  return { question, confidence, signature: JSON.stringify(keys), clauses };
}

function planAutomaticReply(session, pendingKeys, preferences = {}, mode = session.modeId, semantic) {
  const entries = automaticTranscriptEntries(session).filter(entry => pendingKeys.has(transcriptKey(entry)));
  const groups = groupTranscript(entries, { legacyGaps: false });
  const filter = preferences.questionFilter;
  if (filter === 'questions' || (filter === 'mode' && QUESTION_MODES.has(mode))) {
    const group = groups.findLast(entry => turnKind(entry.text) !== 'background' && (preferences.micQuestions || entry.source !== 'Me'));
    if (!group || (group.source === 'Me' && !preferences.micQuestions)) return;
    if (turnKind(group.text) === 'unfinished') return { awaitContinuation: true };
    const first = session.transcript.findIndex(row => transcriptKey(row) === group.keys[0]);
    const prior = preferences.questionContext !== false && first > 0 &&
      session.transcript.slice(0, first).findLast(row => !row.duringVoicePlayback && isRecent(group.at, row.at));
    const context = prior?.text || '';
    // A sequence of pending questions by one speaker is one request, including
    // earlier clauses split off by a long pause in speech recognition.
    const intent = new Map();
    function includePredictions(item) {
      for (const id of item.keys) {
        for (const record of semantic?.get?.(id) || []) if (record) intent.set(record.text, record);
      }
    }
    includePredictions(group);
    const currentQuestion = detectQuestion(group.text, preferences, context, intent);
    const fragments = [group.text];
    for (let i = groups.indexOf(group) - 1; i >= 0; i--) {
      const earlier = groups[i];
      if (earlier.source !== group.source || earlier.speaker !== group.speaker || !isRecent(group.at, earlier.at)) break;
      if (!currentQuestion && turnKind(earlier.text) !== 'unfinished') break;
      includePredictions(earlier);
      if (!detectQuestion(earlier.text, preferences, context, intent) && turnKind(earlier.text) !== 'unfinished') break;
      fragments.unshift(earlier.text);
    }
    const result = detectQuestion(fragments.join(' '), preferences, context, intent);
    if (result) return { end: group.keys.at(-1), ...result, at: group.at };
    return;
  }
  const speech = session.transcript.filter(entry => !entry.duringVoicePlayback);
  for (let index = groups.length - 1; index >= 0; index--) {
    const group = groups[index];
    const kind = turnKind(group.text);
    if (kind === 'unfinished') return { awaitContinuation: true };
    if (kind === 'substantive') return { end: group.keys.at(-1) };
    if (kind === 'background') continue;
    const first = speech.findIndex(entry => transcriptKey(entry) === group.keys[0]);
    const question = previousQuestion(session, group, speech[first - 1], groups[index - 1]);
    const needsDetails = OPEN_QUESTION.test(question) || /(?:^| )(?:или|or)(?: |$)/u.test(question);
    if (question && (kind === 'short' || !needsDetails)) return { end: group.keys.at(-1) };
  }
}

module.exports = { questionWords, planAutomaticReply, detectQuestion };
