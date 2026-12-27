const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { inspect, validFolderPath } = require('../knowledge/folders.cjs');
const { documentBytes, documentStatus, sameVersion } = require('./local-document.cjs');
const { prompt } = require('../prompts/registry.cjs');
const { interfaceLocales } = require('../shared/i18n.js');
const { UiError } = require('../shared/errors.cjs');

const digest = text => createHash('sha256').update(text).digest('hex').slice(0, 24);
const taskTitles = new Set(['задачи', 'поручения', 'действия', 'tasks', 'action items', 'actions à mener', 'ações']);
// Both built-in templates put the action list in the third section.
for (const { id } of interfaceLocales) {
  for (const template of ['system/notes', 'system/custom-notes']) {
    const heading = prompt(template, id).split('\n')[2];
    if (heading) taskTitles.add(heading.toLowerCase());
  }
}
const taskLine = /^\s*(?:(?:[-+*•]|\d+[.)])\s+)?\[([^\]])\]\s+(.+)$/u;
const noTasks = /^(?:none|no (?:agreed )?(?:tasks|action items)|(?:согласованных )?задач нет|нет(?: (?:согласованных )?задач)?|задачи не (?:определены|согласованы)|keine aufgaben|sin tareas|sem tarefas|aucune tâche|nessuna attività)[.!]?$/iu;
const taskKey = text => text.trim().replace(/\s+/gu, ' ').replace(/[.;]+$/u, '').toLowerCase();
const endTasks = '<!-- /artemio-tasks -->';
const defaultMeetingFolder = 'Artemio/Meetings';

function folderPath(root, relative) {
  if (relative === '') return root;
  if (!validFolderPath(relative) || relative.split('/').some(part =>
    part.startsWith('.') || part.startsWith('~$') || part.toLowerCase().endsWith('.app'))) {
    throw new Error('Choose the Obsidian vault itself or a visible folder inside it.');
  }
  return path.join(root, relative);
}

// Only the native directory chooser supplies a path. Persist its location
// relative to the vault so the vault itself can be renamed.
async function selectedMeetingFolder(root, selected) {
  const relative = path.relative(root, selected).split(path.sep).join('/');
  const folder = folderPath(root, relative);
  const { identity } = await inspect(folder, true);
  if (!identity) throw new Error('The folder could not be found.');
  return { relative, identity };
}

// The prompt requests checkboxes. Also accept models that follow the notes
// template but return a numbered or bulleted list under the task heading.
function splitMeeting(text, tasksOnly) {
  const notes = [], tasks = [];
  let inTasks = tasksOnly, code = false;
  const lines = text.replaceAll('\r\n', '\n').replace(/[ \t]*\[\[T\d+\]\]/g, '')
    .replace(/<!--\s*\/?artemio/gi, '&lt;!-- artemio').trim().split('\n');
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/u.test(line)) code = !code;
    if (code || !line.trim()) { notes.push(line); continue; }
    const heading = line.trim().replace(/^#{1,6}\s+/, '').replaceAll('**', '').replace(/:$/, '').toLowerCase();
    const item = /^\s*(?:[-*+•]|\d+[.)])\s+(.+)$/u.exec(line);
    if (taskTitles.has(heading)) { inTasks = true; continue; }
    const check = taskLine.exec(line);
    if (check || (inTasks && item)) {
      const text = check ? check[2] : item[1];
      if (!noTasks.test(text.trim())) tasks.push({ state: check?.[1] ?? ' ', text });
    } else {
      if (!item && !tasksOnly) inTasks = false;
      notes.push(line);
    }
  }
  const body = notes.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { body: tasksOnly ? '' : body, tasks };
}

function managedText(previous, key, heading, body) {
  // Only update our own delimited text. Hand edits within the section become
  // ordinary user text, and everything outside it (including checks) survives.
  const block = value => `<!-- artemio:${key}:${digest(value)} -->\n${value}\n<!-- /artemio -->`;
  let content = previous ?? heading + '\n\n' + block(body) + '\n';
  const section = /<!-- artemio:([a-f0-9]{24}):([a-f0-9]{24}) -->\n([\s\S]*?)\n<!-- \/artemio -->/u.exec(content);
  if (!section || section[1] !== key) throw new Error('Unrecognized meeting file');
  if (body && digest(body) !== section[2]) {
    const edited = digest(section[3]) !== section[2];
    const replacement = (edited ? section[3] + '\n\n' : '') + block(body);
    content = content.replace(section[0], () => replacement);
  }
  return content;
}

function mergeMeeting(previous, { key, title, taskHeading, body, tasks }) {
  let content = managedText(previous, key, '# ' + title, body);
  const seen = new Set();
  for (const line of content.split('\n')) {
    const match = taskLine.exec(line);
    if (match) seen.add(taskKey(match[2]));
  }
  const additions = [];
  for (const task of tasks) {
    const id = taskKey(task.text);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    additions.push(`- [${task.state}] ${task.text.trim()}`);
  }
  if (additions.length) {
    const heading = taskHeading ? '## ' + taskHeading + '\n\n' : '';
    if (!content.includes(endTasks)) content = content.trimEnd() + '\n\n' + heading + endTasks + '\n';
    content = content.replace(endTasks, () => additions.join('\n') + '\n' + endTasks);
  }
  return content;
}

async function saveMeeting(meeting) {
  const { body, tasks } = splitMeeting(meeting.text, meeting.tasksOnly);
  if ((!body && !tasks.length) || !meeting.current()) return;
  const { notes, tasks: taskFolder } = meeting.output;
  const shared = !taskFolder || taskFolder.relative === (notes?.relative ?? defaultMeetingFolder);
  if (shared && notes && taskFolder && notes.identity !== taskFolder.identity) throw new Error('Meeting folder changed');
  if (meeting.output.individualTasks === true) {
    // Tasks may arrive first. Reserve the real meeting note so every link
    // resolves immediately and later notes can fill its empty section.
    const file = await writeMeeting(meeting, notes ?? (shared ? taskFolder : undefined), body, []);
    if (file && tasks.length && meeting.current()) {
      await writeTaskNotes(meeting, taskFolder ?? notes, tasks, file);
    }
    return;
  }
  if (shared) return writeMeeting(meeting, notes ?? taskFolder, body, tasks);
  // A missing task folder must not discard the notes, or vice versa. Wait
  // for both writes before allowing the next answer to update either file.
  const writes = [];
  if (body) writes.push(writeMeeting(meeting, notes, body, []));
  if (tasks.length) writes.push(writeMeeting(meeting, taskFolder, '', tasks, true));
  const failed = (await Promise.allSettled(writes)).find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
}

async function destination({ root, output, current }, folder) {
  const verifyRoot = async () => {
    if (!output.identity || (await inspect(root, true)).identity !== output.identity) throw new Error('Vault changed');
  };
  await verifyRoot();
  const directory = folderPath(root, folder ? folder.relative : defaultMeetingFolder);
  if (!folder) {
    let parent = root;
    for (const segment of defaultMeetingFolder.split('/')) {
      if (!current()) return;
      parent = path.join(parent, segment);
      try { await fs.mkdir(parent, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      await inspect(parent, true);
    }
  }
  const verifyFolder = async () => {
    const found = await inspect(directory, true).catch(() => undefined);
    if (folder && (!found?.identity || found.identity !== folder.identity)) {
      throw new UiError('The Obsidian folder “{folder}” is unavailable. Select it again in Context.', {folder:folder.relative});
    }
    if (!found) throw new Error('Meeting folder changed');
  };
  await verifyFolder();
  return { directory, current, async verify() { await verifyRoot(); await verifyFolder(); } };
}

async function writeMeeting(meeting, folder, body, tasks, separateTasks = false) {
  const { sessionId, profileId, createdAt, title, taskHeading } = meeting;
  const key = digest(JSON.stringify(separateTasks ? [profileId, sessionId, 'tasks'] : [profileId, sessionId]));
  const date = new Date(createdAt);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ');
  const target = await destination(meeting, folder);
  if (!target || !target.current()) return;
  // Keep the original meeting's local time if the user later changes time zone.
  const suffix = ' - ' + key.slice(0, 10) + '.md';
  const prefix = separateTasks ? 'Tasks - ' : '';
  const existing = (await fs.readdir(target.directory)).filter(name =>
    name.startsWith(prefix) && name.endsWith(suffix) && /^\d{4}-\d{2}-\d{2} \d{2}-\d{2}$/u.test(name.slice(prefix.length, -suffix.length)));
  if (existing.length > 1) throw new Error('Ambiguous meeting file');
  const name = existing[0] ?? (prefix + local.replace(':', '-') + suffix);
  const heading = separateTasks ? [taskHeading, title].filter(Boolean).join(' · ') : title || meeting.notesHeading;
  return updateNote(target, name, previous => mergeMeeting(previous, { key, title: heading + ' · ' + local,
    taskHeading: separateTasks ? undefined : taskHeading, body, tasks }));
}

async function meetingLink({ root, notesHeading }, directory, file) {
  const relative = path.relative(root, file).split(path.sep).join('/');
  if (directory === path.dirname(file)) return '[[' + path.basename(file, '.md') + '|' + notesHeading + ']]';
  // A connected subfolder need not be the vault root. Markdown links are
  // relative to the task file and also handle reserved wikilink characters.
  const vault = await fs.lstat(path.join(root, '.obsidian')).catch(() => undefined);
  if (vault?.isDirectory() && !/[[\]#^|\r\n]/u.test(relative)) {
    return '[[' + relative.slice(0, -3) + '|' + notesHeading + ']]';
  }
  const url = path.relative(directory, file).split(path.sep).map(part =>
    encodeURIComponent(part).replaceAll('(', '%28').replaceAll(')', '%29')).join('/');
  return '[' + notesHeading + '](' + url + ')';
}

async function writeTaskNotes(meeting, folder, tasks, meetingFile) {
  const target = await destination(meeting, folder);
  if (!target || !target.current()) return;
  const link = await meetingLink(meeting, target.directory, meetingFile);
  // Use the stable suffix to recognize an existing task even when the
  // response changes capitalization, punctuation or the order of the list.
  const files = new Map();
  for (const name of await fs.readdir(target.directory)) {
    const id = / - ([a-f0-9]{16})\.md$/u.exec(name)?.[1];
    if (id) files.set(id, files.has(id) ? null : name);
  }
  const seen = new Set();
  let failure;
  for (const task of tasks) {
    if (!target.current()) return;
    const text = task.text.trim().normalize('NFC');
    const normalized = taskKey(text);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    const key = digest(JSON.stringify([meeting.profileId, meeting.sessionId, 'task', normalized]));
    const id = key.slice(0, 16);
    const readable = text.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, ' ').trim();
    const stem = [...readable].slice(0, 55).join('').trim() || 'Task';
    const name = files.get(id);
    try {
      if (name === null) throw new Error('Ambiguous task file');
      // Only the link is managed. The entire checklist line belongs to the
      // user once created, including later changes to its text and status.
      await updateNote(target, name ?? (stem + ' - ' + id + '.md'),
        previous => managedText(previous, key, '- [' + task.state + '] ' + text, link));
    } catch (error) { failure ??= error; }
  }
  if (failure) throw failure;
}

async function updateNote({ directory, current, verify }, name, render) {
  const file = path.join(directory, name);
  let before, previous;
  try {
    before = await documentStatus(file);
    if (!before || before.file !== file) throw new Error('Invalid meeting file');
    const bytes = await documentBytes(file, before.info);
    if (!bytes) throw new Error('Meeting file changed');
    previous = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replaceAll('\r\n', '\n');
  } catch (error) {
    if (error.code !== 'ENOENT' || before) throw error;
  }
  const content = render(previous);
  if (previous === content) return file;
  if (!current()) return;
  await verify();
  if (!current()) return;
  const options = { flag: 'wx', mode: 0o600, flush: true };
  if (!before) {
    await fs.writeFile(file, content, options);
    return file;
  }
  const temporary = path.join(directory, '.artemio-' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(temporary, content, options);
    await verify();
    const latest = await documentStatus(file);
    if (latest?.file !== file || !sameVersion(before.info, latest.info)) throw new Error('Meeting file changed');
    if (!current()) return;
    await fs.rename(temporary, file);
    return file;
  } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
}

module.exports = { saveMeeting, selectedMeetingFolder, defaultMeetingFolder };
