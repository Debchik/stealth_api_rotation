function selectedAnswerIndex(answer) {
  const latest = answer.answerVersions?.length ?? 0;
  return answer.state === 'working' ? latest : answer.selectedAnswerVersion ?? latest;
}

function selectedAnswer(answer) {
  return answer?.answerVersions?.[selectedAnswerIndex(answer)] ?? answer;
}

// Keep failed turns available for explicit retries, but exclude both the
// question (including its attachments) and the answer from future context.
function historyMessage(messages, index, { keepPartialLive = false } = {}) {
  const message = selectedAnswer(messages[index]);
  if (message.transcriptQuote) return;
  if (message.role !== 'user' && !(message.role === 'assistant' && message.text)) return;
  const answer = message.role === 'user' ? selectedAnswer(messages[index + 1]) : message;
  if (answer?.role === 'assistant') {
    if (answer.state === 'failed' || answer.state === 'working') return;
    if (answer.state === 'interrupted' && !(keepPartialLive && answer.live)) return;
  }
  return message;
}

function carryAnswerVersions(previous, answer, question, requestContext) {
  if (previous.state !== 'completed' && !previous.text?.trim()) return;
  const { answerVersions = [], selectedAnswerVersion, ...version } = previous;
  // The UI lists sources on the question. Once it has multiple answers each
  // version needs its own citation mapping, including versions with no hits.
  if (question?.role === 'user' && !question.transcriptQuote) {
    version.knowledgeSources ??= question.context?.knowledgeSources ?? [];
    answer.knowledgeSources = requestContext.knowledgeSources ?? [];
  }
  answer.answerVersions = [...answerVersions, version];
  answer.selectedAnswerVersion = selectedAnswerVersion;
}

function showAnswerSources(messages, index) {
  const question = messages[index - 1];
  if (question?.role !== 'user' || question.transcriptQuote || !question.context) return;
  const sources = selectedAnswer(messages[index]).knowledgeSources;
  // Do not write into lastPreparedRequest.context, which may be shared with
  // this question and must never carry sources into the next retry.
  const { knowledgeSources: _old, ...context } = question.context;
  if (sources?.length) context.knowledgeSources = sources;
  question.context = context;
}

function finishAnswer(messages, index, state, error) {
  const answer = messages[index];
  if (answer?.state !== 'working') return;
  answer.state = state;
  if (error) answer.error = error;

  if (state === 'completed') {
    delete answer.selectedAnswerVersion;
  } else if (answer.answerVersions?.length) {
    // Keep the earlier answer if the replacement never completed.
    const { answerVersions, selectedAnswerVersion } = answer;
    const restored = { ...answerVersions.at(-1) };
    if (answerVersions.length > 1) {
      restored.answerVersions = answerVersions.slice(0, -1);
      restored.selectedAnswerVersion = selectedAnswerVersion;
    }
    messages[index] = restored;
    showAnswerSources(messages, index);
  }
  return answer;
}

module.exports = { carryAnswerVersions, finishAnswer, historyMessage, selectedAnswer, selectedAnswerIndex, showAnswerSources };
