#!/usr/bin/env node
const input = require('node:readline').createInterface({ input: process.stdin });
const send = record => process.stdout.write(JSON.stringify(record) + '\n');

function queueTranscript(line) {
  const { id, source, wav } = JSON.parse(line);
  const preview = wav && Buffer.from(wav, 'base64').toString('ascii', 0, 4) === 'RIFF';
  const event = { type: 'transcript', id, source, text: preview ? 'unfinished microphone phrase' : 'preserved speech' };
  setTimeout(send, 180, event);
}

// Keep shutdown observable so the lifecycle tests can resume during it.
process.on('SIGTERM', () => setTimeout(process.exit, 60, 0));
input.on('line', queueTranscript);
send({ type: 'ready' });
