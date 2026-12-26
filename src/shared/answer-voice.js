(function () {
  function validSuggestions(rows) {
    return Array.isArray(rows) && rows.length > 0 && rows.length <= 9 && rows.every(value =>
      typeof value === 'string' && value.trim() && value.length <= 500 && !/[<>\p{Cc}]/u.test(value));
  }

  function jsonContent(text) {
    if (!/^\s*[[{]/.test(text)) return false;
    try { JSON.parse(text); return true; }
    catch { return false; }
  }

  // Find the end of one structured value without treating quoted braces as
  // delimiters. A zero length means that more provider chunks are needed.
  function jsonBlockSize(text) {
    let depth = 0, quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted && c === '\\') { i++; continue; }
      if (c === '"') quoted = !quoted;
      if (quoted) continue;
      if (c === '{' || c === '[') depth++;
      if ((c === '}' || c === ']') && --depth === 0) return i + 1;
    }
    return 0;
  }

  function withoutJson(text) {
    const start = /^ {0,3}(?:\{\s*"[^"\n]+"\s*:|\[\s*[{"])/gm;
    let offset = 0, spoken = '', match;
    while ((match = start.exec(text))) {
      const length = jsonBlockSize(text.slice(match.index));
      if (!length) break;
      const end = match.index + length;
      if (!jsonContent(text.slice(match.index, end))) continue;
      spoken += text.slice(offset, match.index);
      start.lastIndex = offset = end;
    }
    return spoken + text.slice(offset);
  }

  // Ordinary JSON, including objects with "answer" and "suggestions" keys,
  // always belongs to the user. Only a separate, requested footer is metadata.
  function followupFooter(text) {
    const marker = /(?:^|\n)[ \t]*<followups>[ \t]*/gi;
    const start = [...text.matchAll(marker)].at(-1);
    if (!start) return;
    const body = text.slice(0, start.index).trimEnd();
    if (!body) return;
    let fence;
    for (const token of body.matchAll(/^ {0,3}(`{3,}|~{3,})(.*)$/gm)) {
      if (!fence) fence = token[1];
      else if (token[1].startsWith(fence) && !token[2].trim()) fence = undefined;
    }
    if (fence) return;
    const footer = text.slice(start.index + start[0].length).trim();
    if (footer.length > 5000 || /<\/followups>\s*\S/i.test(footer)) return;
    const source = footer.replace(/<\/followups>$/i, '').trim()
      .replace(/^`{3}json\s*|\s*`{3}$/gi, '').replace(/,\s*([\]}])/g, '$1');
    let rows;
    try {
      const data = JSON.parse(source);
      rows = Array.isArray(data) ? data : data?.suggestions;
    } catch {
      // Recover only quoted array members. Never evaluate model output.
      const list = /["']?suggestions["']?\s*:\s*\[([^\]]*)/i.exec(source)?.[1];
      rows = [...(list || '').matchAll(/(?:^|,)\s*(['"])([^"'\n]{1,500})\1\s*(?=,|$)/g)].map(match => match[2]);
    }
    const choices = Array.isArray(rows) ? rows.filter(value => validSuggestions([value])).map(value => value.trim()) : [];
    return { text: body, choices: [...new Set(choices)].slice(0, 3) };
  }

  // Controls belong to the answer, never to an example inside a code block.
  function answerParts(text, pending = false) {
    const choices = [];
    if (/<choices>/i.test(text) && jsonContent(text)) return { text, choices };
    if (pending && /<followups>/i.test(text)) {
      const parsed = followupFooter(text);
      if (parsed) return { text: parsed.text, choices };
    }
    if (!/<choices>/i.test(text)) return { text, choices };
    let fence = '', body = '', options = '';
    for (const line of text.split(/(?<=\n)/u)) {
      const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (delimiter || fence) {
        if (!fence) fence = delimiter;
        else if (delimiter?.startsWith(fence)) fence = '';
        body += line;
        continue;
      }
      let rest = options + line;
      options = '';
      while (rest) {
        const open = rest.search(/<choices>/i);
        if (open < 0 || rest.slice(0, open).split('`').length % 2 === 0) { body += rest; break; }
        body += rest.slice(0, open);
        rest = rest.slice(open);
        const end = rest.search(/<\/choices>/i);
        if (end < 0) { options = rest; break; }
        const block = rest.slice(9, end);
        const rows = [...block.matchAll(/<choice>([^<>]{1,500})<\/choice>/gi)].map(match => match[1].trim());
        if (rows.length && rows.every(Boolean) && choices.length + rows.length <= 9 &&
            !block.replace(/<choice>[^<>]{1,500}<\/choice>/gi, '').trim()) choices.push(...rows);
        else body += rest.slice(0, end + 10);
        rest = rest.slice(end + 10);
      }
    }
    return { text: (body + (pending ? '' : options)).trimEnd(), choices };
  }

  function answerSpeechText(message) {
    if (message?.role !== 'assistant' || ![undefined, 'completed'].includes(message.state) || typeof message.text !== 'string') return '';
    let fence = '';
    const prose = answerParts(message.text, true).text.split('\n').filter(line => {
      const delimiter = /^(?: {0,3}>[ \t]?)* {0,3}(?:(?:[-+*]|\d+[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/.exec(line);
      if (!delimiter) return !fence && !jsonContent(line);
      if (!fence) fence = delimiter[1];
      else if (delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = '';
      return false;
    }).join('\n');
    return withoutJson(prose)
      .replace(/<(code|pre)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
      .replace(/^(?: {0,3}>[ \t]?)*(?: {4}|\t)[^\n]*(?:\n|$)/gm, '')
      .replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, '')
      .replace(/[ \t]+([.,!?;:])/gu, '$1').replace(/[ \t]{2,}/g, ' ')
      .replace(/!?\[([^\]]+)\]\([^\n)]*\)/g, '$1')
      .replace(/^\s*(?:#{1,6}|[-*+]|\d+\.)[ \t]+/gm, '')
      .replace(/[*_`]/g, '').trim();
  }

  function voiceOutputOptions(translate, devices, selected) {
    const options = [['', translate('Default output device')], ...devices.map(device => [device.id, device.name])];
    if (selected && !options.some(([id]) => id === selected)) {
      options.push([selected, translate('Selected audio output unavailable')]);
    }
    return options;
  }

  const voice = { jsonContent, jsonBlockSize, followupFooter, validSuggestions, answerParts, answerSpeechText, voiceOutputOptions };
  if (typeof module === 'object' && module.exports) module.exports = voice;
  else globalThis.ArtemioAnswerVoice = voice;
})();
