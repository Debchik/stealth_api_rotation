#!/usr/bin/env node
const os = require('node:os');
const path = require('node:path');
const { parseArgs, stripVTControlCharacters } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { APP_NAME, APP_VERSION } = require('../shared/branding.cjs');
const { CliError, commands, usage, validateCommand, QUESTION_LIMIT } = require('./commands.cjs');
const { request } = require('./connection.cjs');

const helpLine = (command, summary) => '  ' + command.padEnd(46) + summary;
const help = [
  'Artёmio CLI',
  '  artemio-cli [--json] COMMAND [ARGUMENT]',
  '  npm run --silent cli -- COMMAND [ARGUMENT]',
  '',
  helpLine('launch', 'Start Artёmio with CLI access for this run'),
  ...Object.entries(commands).map(([name, { summary }]) => helpLine(usage(name), summary)),
  '',
  helpLine('--json', 'Print JSON for scripts'),
  helpLine('-h, --help', 'Show this help'),
  helpLine('-v, --version', 'Show the CLI version'),
  '',
  'Use launch or start the desktop app with --enable-cli. Set ARTEMIO_DATA_DIR',
  'to the same folder for both processes if you use a separate profile.',
  'ask uses the current chat, attachments and context. Confirm any previews in the app.',
].join('\n');

function profile() {
  const { ARTEMIO_DATA_DIR, APPDATA, XDG_CONFIG_HOME } = process.env;
  if (ARTEMIO_DATA_DIR) return path.resolve(ARTEMIO_DATA_DIR);
  const home = os.homedir();
  const base = process.platform === 'win32' ? APPDATA || path.join(home, 'AppData', 'Roaming')
    : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
      : XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(base, APP_NAME);
}

async function launch(directory) {
  const current = await request(directory, ['status']).catch(() => null);
  if (current) return current;
  const { spawn, execFileSync } = require('node:child_process');
  const root = path.resolve(__dirname, '../..');
  const env = { ...process.env };
  if (env.ARTEMIO_DATA_DIR) env.ARTEMIO_DATA_DIR = directory;
  delete env.ELECTRON_RUN_AS_NODE;
  const bundled = !!process.versions.electron;
  if (!bundled) execFileSync(process.execPath, [path.join(root, 'scripts/locales.cjs'), '--build']);
  const executable = bundled ? process.execPath : require('electron');
  const args = bundled ? ['--enable-cli'] : [root, '--enable-cli'];
  const child = spawn(executable, args, { env, stdio: 'ignore', detached: true });
  let stopped = false;
  child.once('error', () => { stopped = true; });
  child.once('exit', () => { stopped = true; });
  child.unref();
  const deadline = Date.now() + 30_000;
  do {
    await delay(150);
    const ready = await request(directory, ['status']).catch(() => null);
    if (ready) return ready;
    if (stopped) break;
  } while (Date.now() < deadline);
  throw new CliError('Could not start CLI access. If Artёmio is already running without --enable-cli, quit it and run launch again.');
}

async function input() {
  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > QUESTION_LIMIT) throw new CliError('The question exceeds 64 KiB.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

function plain(result) {
  if (typeof result === 'string') return result;
  if (result.text !== undefined) return result.text;
  if (Array.isArray(result)) return result.map(({ active, id, title }) =>
    (active ? '* ' : '  ') + id + '\t' + title.replace(/\s+/g, ' ')).join('\n');
  return Object.entries(result).map(([key, value]) => key + '\t' + (value ?? '-')).join('\n');
}

// Chat titles and model output can contain terminal control sequences.
function safeText(value) {
  return stripVTControlCharacters(value).replace(/\p{Cc}/gu, char => char === '\n' || char === '\t' ? char : '');
}

async function main() {
  let json = process.argv.slice(2).includes('--json');
  let parsing = true;
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true, options: {
        help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' }, json: { type: 'boolean' },
      },
    });
    json = !!values.json;
    let result;
    if (values.version) result = APP_VERSION;
    else if (!positionals.length || values.help || positionals[0] === 'help') result = help;
    else if (positionals[0] === 'launch' && positionals.length === 1) {
      parsing = false;
      result = await launch(profile());
    } else {
      if (positionals[0] === 'ask' && positionals[1] === '-' && positionals.length === 2) positionals[1] = await input();
      validateCommand(positionals);
      parsing = false;
      result = await request(profile(), positionals);
    }
    const output = json ? JSON.stringify(result) : safeText(plain(result));
    if (output) process.stdout.write(output.endsWith('\n') ? output : output + '\n');
  } catch (error) {
    const message = error instanceof CliError ? error.message
      : parsing ? 'Invalid arguments. Run artemio-cli --help.' : 'Could not run the command. Check your Artёmio installation.';
    console.error(json ? JSON.stringify({ error: message }) : 'artemio-cli: ' + safeText(message));
    process.exitCode = parsing ? 2 : 1;
  }
}

process.stdout.on('error', error => { if (error.code !== 'EPIPE') process.exitCode = 1; });
void main();
