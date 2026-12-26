window.ArtemioPrompterSpeech = (() => {
  function tokenize(text) {
    return Array.from(text.matchAll(/[\p{L}\p{N}]+/gu), match => ({
      value: match[0].toLowerCase().replaceAll('ё', 'е'),
      start: match.index, end: match.index + match[0].length,
    }));
  }

  function alike(a, b) {
    if (a === b) return true;
    const length = Math.min(a.length, b.length);
    return length >= 6 && Math.abs(a.length - b.length) <= 2 && a.slice(0, length - 1) === b.slice(0, length - 1);
  }

  // Every hypothesis overlaps earlier audio. Match its tail against the whole
  // script, preferring continuity and requiring more evidence for a large jump.
  function locate(words, cursor, hypothesis) {
    const heard = tokenize(hypothesis).slice(-10);
    if (!heard.length) return cursor;
    let best = cursor, score = 0;
    for (let end = heard.length - 1; end >= Math.max(0, heard.length - 2); end--) {
      for (let at = Math.max(0, cursor); at < words.length; at++) {
        if (!alike(words[at].value, heard[end].value)) continue;
        let hits = 1, gaps = 0, index = at - 1;
        for (let prev = end - 1; prev >= 0 && index >= 0; prev--) {
          let i = index;
          while (i >= 0 && i >= index - 2 && !alike(words[i].value, heard[prev].value)) i--;
          if (i < 0 || i < index - 2) {
            if (++gaps > 2) break;
            continue;
          }
          hits++;
          gaps += index - i;
          index = i - 1;
          if (gaps > 3) break;
        }
        const distance = at - cursor;
        if (hits === 1 && (distance > 4 || (heard[end].value.length < 3 && distance > 1))) continue;
        if (distance > 16 && hits < 3) continue;
        const confidence = hits * 4 - gaps - (heard.length - 1 - end) * 2 - Math.min(3, distance / 12);
        if (confidence > score) {
          score = confidence;
          best = at;
        }
      }
    }
    return best;
  }

  function create({ act, onWords, onState, onError }) {
    let run;
    function stop() {
      const current = run;
      if (!current) return;
      run = undefined;
      current.stream?.getTracks().forEach(track => track.stop());
      current.worklet?.port.close();
      void current.context?.close();
      void current.send('stop');
      onState();
    }
    function fail(current, message) {
      if (current !== run) return;
      stop();
      onError(message);
    }

    // Worklet frames are 100 ms of mono PCM. Never queue stale hypotheses or
    // advance by a clock. Send one tail after speech, then wait for new sound.
    function listen(current) {
      const chunks = [];
      let quiet = 0, since = 0, busy = false, tail = false;
      let revision = 0;
      current.reset = () => {
        revision++;
        chunks.length = 0;
        quiet = 0;
        tail = false;
      };
      current.worklet.port.onmessage = async ({ data }) => {
        if (current !== run) return;
        const samples = new Int16Array(data);
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        const voiced = energy / samples.length > 150 ** 2;
        if (voiced && quiet >= 8) chunks.splice(0, Math.max(0, chunks.length - 2));
        if (voiced && quiet >= 4) onState('Listening');
        quiet = voiced ? 0 : quiet + 1;
        if (voiced) tail = true;
        chunks.push(samples);
        if (chunks.length > 40) chunks.shift();
        if (quiet === 4) onState('Paused');
        since++;
        if (busy || !tail || chunks.length < 4 || (quiet < 2 && since < 4)) return;
        busy = true;
        since = 0;
        if (quiet >= 2) tail = false;
        const pcm = new Int16Array(chunks.length * samples.length);
        chunks.forEach((chunk, index) => pcm.set(chunk, index * samples.length));
        const token = revision;
        const result = await current.send('listen', pcm);
        busy = false;
        if (current !== run) return;
        if (typeof result?.value !== 'string') return fail(current, 'Voice tracking stopped. Try again.');
        if (token === revision && result.value) onWords(result.value);
      };
    }

    async function start(sessionId) {
      stop();
      const runId = window.crypto.randomUUID();
      const current = run = {
        send: (command, pcm) => act('teleprompter-voice', { command, sessionId, runId, pcm }),
      };
      onState('Preparing…');
      try {
        const ready = await current.send('start');
        if (current !== run) return;
        if (!ready?.value) return fail(current, 'Could not load GigaAM. Check the speech model in settings.');
        const stream = await window.navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        if (current !== run) return stream.getTracks().forEach(track => track.stop());
        current.stream = stream;
        stream.getAudioTracks()[0].onended = () => fail(current, 'Microphone disconnected.');
        const context = current.context = new window.AudioContext({ sampleRate: 16000 });
        await context.audioWorklet.addModule('../browser-extension/pcm-worklet.js');
        if (current !== run) return;
        current.worklet = new window.AudioWorkletNode(context, 'artemio-pcm');
        listen(current);
        context.createMediaStreamSource(stream).connect(current.worklet).connect(context.destination);
        onState('Listening');
        await context.resume();
      } catch {
        fail(current, 'Check microphone access for Artёmio and try again.');
      }
    }
    window.addEventListener('pagehide', stop);
    return { start, stop, reset() { run?.reset?.(); }, get active() { return !!run; } };
  }
  return { create, tokenize, locate };
})();
