const QUESTION_LIMIT = 64 * 1024;

// Both ends validate this vocabulary. Never forward a user-supplied action name.
const commands = {
  status: { summary: 'Show the active chat ID, model, recording and window state' },
  show: { summary: 'Show the chat panel', choices: ['full', 'compact', 'mini'], optional: true },
  hide: { summary: 'Hide all windows and keep recording' },
  open: { summary: 'Open the dashboard', choices: ['home', 'history', 'modes', 'materials', 'settings'], optional: true },
  chats: { summary: 'List saved chats' },
  chat: { summary: 'Open a chat from the list', arg: 'ID' },
  new: { summary: 'Open a fresh chat' },
  export: { summary: 'Print a chat, its notes and transcript', arg: 'ID', optional: true },
  modes: { summary: 'List conversation modes' },
  mode: { summary: 'Select a mode for the active chat', arg: 'ID' },
  models: { summary: 'List models for the current provider' },
  model: { summary: 'Select a model for the active chat', arg: 'ID' },
  ask: { summary: 'Send a question or read stdin and print the answer', arg: '"QUESTION" | -' },
  cancel: { summary: 'Cancel the current answer or pending preview' },
  record: { summary: 'Start or resume, pause, or finish a recording', choices: ['start', 'pause', 'stop'] },
  quit: { summary: 'Quit Artёmio when idle' },
};

class CliError extends Error {}

function usage(name) {
  const { arg, choices, optional } = commands[name];
  const value = arg || choices?.join('|');
  if (!value) return name;
  return name + ' ' + (optional ? '[' + value + ']' : value);
}

function validateCommand(argv) {
  if (!Array.isArray(argv) || typeof argv[0] !== 'string' || !Object.hasOwn(commands, argv[0])) {
    throw new CliError('Invalid command. Run artemio-cli --help.');
  }
  const [name, value] = argv;
  const { arg, choices, optional } = commands[name];
  if (argv.length === 1 && (optional || (!arg && !choices))) return;
  if (argv.length !== 2 || typeof value !== 'string' || !value.trim() || value.includes('\0') ||
      (choices ? !choices.includes(value) : !arg) || (name !== 'ask' && value.length > 1024)) {
    throw new CliError('Usage: artemio-cli ' + usage(name));
  }
  if (name === 'ask' && Buffer.byteLength(value) > QUESTION_LIMIT) throw new CliError('The question exceeds 64 KiB.');
}

module.exports = { CliError, commands, usage, validateCommand, QUESTION_LIMIT };
