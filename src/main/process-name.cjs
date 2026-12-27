const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { APP_ID, APP_NAME } = require('../shared/branding.cjs');

// Twelve random ASCII characters fit within Linux's 15-byte comm limit.
function randomProcessName() {
  return randomBytes(6).toString('hex');
}

// Recognize links from previous releases for cleanup and direct launches.
const sessionImage = /^(?:[a-f0-9]{12}|artemio-[a-z0-9]{7})\.exe$/i;
const namedLaunch = '--artemio-named-launch';

function sameFile(file, original) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stat?.isFile() && stat.ino !== 0n && stat.ino === original.ino && stat.dev === original.dev;
}

// Shortcuts, Jump Lists and crash recovery must always start the installed file.
function windowsLauncher(executable) {
  if (!sessionImage.test(path.basename(executable))) return executable;
  const installed = path.join(path.dirname(executable), APP_ID + '.exe');
  try {
    if (sameFile(installed, fs.lstatSync(executable, { bigint: true }))) return installed;
  } catch { /* A manually renamed portable executable has no installed sibling. */ }
  return executable;
}

// Only clean links created by this profile. A similarly named file, another
// profile's running image or even a user's own hard link must survive.
function clearSessionLinks(launcher, records) {
  try {
    const entries = fs.readdirSync(records);
    const original = fs.lstatSync(launcher, { bigint: true });
    for (const entry of entries) {
      if (!sessionImage.test(entry + '.exe')) continue;
      const file = path.join(path.dirname(launcher), entry + '.exe');
      try {
        if (sameFile(file, original)) fs.unlinkSync(file);
        fs.unlinkSync(path.join(records, entry));
      } catch { /* Retry locked files at the next launch. */ }
    }
  } catch { /* No previous session links for this profile. */ }
}

function windowsName(app, runtime, random) {
  const { execPath, argv } = runtime;
  const launcher = windowsLauncher(execPath);
  const installed = path.basename(launcher).toLowerCase() === APP_ID + '.exe';
  const session = launcher !== execPath;
  if (argv.includes(namedLaunch)) {
    if (session && random) {
      const processName = path.basename(execPath);
      return { processName, title: path.parse(processName).name };
    }
    // A runtime that resolved the link back to its original path must never loop.
    return;
  }
  if (!installed) return;
  try {
    // Opening an old link directly must also use the current preferences.
    if (session) {
      app.relaunch({ execPath: launcher, args: argv.slice(1) });
      return { relaunch: true };
    }
    const records = path.join(app.getPath('userData'), 'process-links');
    clearSessionLinks(launcher, records);
    if (!random) return;

    // Windows takes Image Name from the executable at process creation. Link
    // only our installed image, in its own folder. Never use the custom title.
    const name = randomProcessName();
    const next = path.join(path.dirname(launcher), name + '.exe');
    fs.mkdirSync(records, { recursive: true });
    fs.linkSync(launcher, next);
    try {
      fs.writeFileSync(path.join(records, name), '', { flag: 'wx' });
      app.relaunch({ execPath: next, args: [...argv.slice(1), namedLaunch] });
    } catch {
      fs.unlinkSync(next);
      return;
    }
    return { relaunch: true };
  } catch { /* Keep the original process usable if the volume disallows links. */ }
}

function unixProcessName(runtime, name) {
  try {
    runtime.title = name;
    if (runtime.platform !== 'linux') return runtime.title === name;
  } catch {
    if (runtime.platform !== 'linux') return false;
  }
  // An embedded Node runtime can have too little argv space for process.title.
  // comm is independent of the command line and is what ps -o comm reads.
  try {
    const file = '/proc/self/comm';
    const matches = () => fs.readFileSync(file, 'utf8').trimEnd() === name;
    if (matches()) return true;
    fs.writeFileSync(file, name);
    return matches();
  } catch { return false; }
}

// Called once by the primary instance, after restoring preferences and before
// opening windows. Only the mode and custom window title belong in storage.
function launchName(app, preferences, runtime = process) {
  const random = preferences.processNameMode === 'random';
  if (runtime.platform === 'win32' && app.isPackaged) {
    const result = windowsName(app, runtime, random);
    if (result) return result;
  }
  if (!random) return { title: preferences.processNameMode === 'custom' ? preferences.customWindowTitle : '' };
  const title = randomProcessName();
  const applied = ['darwin', 'linux'].includes(runtime.platform) && unixProcessName(runtime, title);
  return applied ? { title, processName: title } : { title, failed: true };
}

function bindWindowTitle(window, title) {
  if (!title) return;
  const format = value => value.replaceAll(APP_NAME, () => title);
  window.setTitle(format(window.getTitle()));
  window.on('page-title-updated', (event, value) => {
    if (!value.includes(APP_NAME)) return;
    event.preventDefault();
    window.setTitle(format(value));
  });
}

module.exports = { launchName, windowsLauncher, bindWindowTitle };
