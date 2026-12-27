const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { EventEmitter, once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createWebhookStore } = require('../src/main/n8n/webhooks.cjs');
const scenario = require('./helpers/app-scenario.cjs');
const testDirectory = require('./helpers/test-directory.cjs');

async function wait(condition) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await delay(10);
  }
  assert.fail('Timed out waiting for ' + condition);
}

async function fixture(t) {
  const dataDir = await testDirectory(t, 'webhooks');
  const reviews = [], decisions = [], requests = [];
  class Review extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      ipc: new EventEmitter(), setWindowOpenHandler() {},
      send: (_, data) => {
        reviews.push(data);
        this.webContents.ipc.emit('review-ready');
      },
    });
    async loadFile() {}
    setContentProtection() {}
    show() {
      const decision = decisions.shift() ?? true;
      if (typeof decision === 'function') decision(this);
      else this.webContents.ipc.emit('review-decision', {}, decision);
    }
    isDestroyed() { return false; }
    destroy() { this.emit('closed'); }
  }
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ headers: req.headers, url: req.url, body: JSON.parse(Buffer.concat(chunks)) });
    if (req.url === '/redirect') res.writeHead(307, { location: '/unexpected' });
    else if (req.url === '/failed') res.writeHead(403);
    res.end('ignored-private-response');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const app = scenario({ dataDir, BrowserWindow: Review, fileSystem: fs });
  t.after(() => { app.application.webhooks.reset(); server.close(); });
  await app.application.webhooks.load();
  const configure = (operation, event, fields) => app.action('webhook-settings', { operation, event, ...fields });
  const save = (event, fields) => configure('save', event, { url: url + '/' + event, ...fields });
  const share = index => app.action('share-answer', { sessionId: app.chat().id, index });
  return { ...app, dataDir, requests, reviews, decisions, url, configure, save, share };
}

test('webhooks are independent of MCP, restrict IPC, validate URLs and never export tokens to renderers', async t => {
  const a = await fixture(t);
  const event = 'answer.shared';
  assert.deepEqual(await a.configure('list'), []);
  assert.equal(await a.share(0), false);
  for (const action of ['webhook-settings', 'share-answer']) {
    assert.equal((await a.ipc.get('action')({ sender: {} }, action, { operation: 'list' })).ok, false);
  }
  for (const url of ['http://example.org/hook', 'file:///tmp/x', 'https://name:pass@example.org',
    'https://example.org/?token=x', 'https://example.org/#bad']) await assert.rejects(a.save(event, { url }), /webhook/);
  await assert.rejects(a.save('other'));
  await assert.rejects(a.save(event, { secret: 'bad\nheader' }));
  const saved = await a.save(event, { secret: 'local-only-secret' });
  assert.equal(saved[0].sessionOnly, true);
  assert.equal(a.snapshot().mcp.enabled, false);
  assert.deepEqual(a.snapshot().webhooks.events, [event]);
  assert.doesNotMatch(JSON.stringify(a.snapshot()), /local-only-secret|127\.0\.0\.1/);
  assert.doesNotMatch(JSON.stringify(saved) + await fs.readFile(path.join(a.dataDir, 'webhooks.json')), /local-only-secret/);
  assert.equal(await a.configure('test', event), true);
  assert.equal(a.requests[0].body.test, true);
  assert.equal(a.requests[0].headers.authorization, 'Bearer local-only-secret');
  assert.doesNotMatch(JSON.stringify(a.reviews), /local-only-secret/);
  const restart = createWebhookStore({ dataDir: a.dataDir });
  await assert.rejects(restart.secret((await restart.load()).servers[0]), /token/);
  await a.save(event, { url: a.url + '/changed' });
  await a.configure('test', event);
  assert.equal(a.requests.at(-1).headers.authorization, undefined);
  await a.configure('remove', event);
  assert.deepEqual(await a.configure('list'), []);
});

test('each reviewed event sends just its own data, never the chat, transcript, citations or attachments', async t => {
  const a = await fixture(t);
  for (const event of ['notes.created', 'summary.created', 'action_items.created', 'answer.shared', 'session.ended']) {
    await a.save(event);
  }
  a.speak('Private transcript');
  a.chat().title = 'Private title';
  a.application.settings.state.preferences.autoNotes = false;
  a.application.recording.state.sessionRunning = true;
  await a.action('end-session');
  await a.action('end-session');
  await a.send({ kind: 'notes' });
  a.complete({ text: 'Notes [[T1]]' });
  await a.action('mode', 'meeting');
  await a.action('quick-reply', 0);
  a.complete({ text: 'Summary' });
  await a.action('quick-reply', 2);
  a.complete({ text: 'Agreed tasks' });
  await a.send({ kind: 'assist', text: 'Private question' });
  a.complete({ text: 'First version' });
  await a.action('retry');
  a.complete({ text: 'Second version' });
  const index = a.chat().messages.length - 1;
  await a.action('select-answer-version', { sessionId: a.chat().id, messageIndex: index, step: -1 });
  assert.equal(await a.share(index - 1), false);
  assert.equal(await a.share(index), true);
  assert.deepEqual(a.requests.map(({ body }) => [body.event, body.data]), [
    ['session.ended', {}], ['notes.created', { text: 'Notes' }], ['summary.created', { text: 'Summary' }],
    ['action_items.created', { text: 'Agreed tasks' }], ['answer.shared', { text: 'First version' }],
  ]);
  assert.equal(new Set(a.requests.map(r => r.body.id)).size, 5);
  for (const [i, { headers, url, body }] of a.requests.entries()) {
    assert.equal(body.test, false);
    assert.equal(body.version, 1);
    assert.equal(url, '/' + body.event);
    assert.equal(headers['idempotency-key'], body.id);
    assert.deepEqual(JSON.parse(a.reviews[i].changes[1].text), body);
    assert.doesNotMatch(JSON.stringify(body), /Private|\[\[T1\]\]/);
  }
  assert.doesNotMatch(JSON.stringify(a.snapshot()), /ignored-private-response/);
});

test('declining, disabling, changing session and incognito block delivery, redirects and errors never retry', async t => {
  const a = await fixture(t);
  const event = 'answer.shared';
  await a.save(event);
  await a.send({ text: 'Hello' });
  a.complete({ text: 'Private' });
  a.decisions.push(false);
  assert.equal(await a.share(1), false);
  a.decisions.push(() => {});
  const pending = a.share(1);
  await wait(() => a.reviews.length === 2);
  await a.configure('toggle', event, { enabled: false });
  assert.equal(await pending, false);
  assert.equal(await a.share(1), false);
  await a.save(event, { url: a.url + '/redirect' });
  await assert.rejects(a.share(1), /confirm webhook delivery/);
  await a.save(event, { url: a.url + '/failed' });
  await assert.rejects(a.share(1), /403/);
  a.decisions.push(() => {});
  const stale = a.share(1);
  await wait(() => a.reviews.length === 5);
  await a.action('new-incognito');
  assert.equal(await stale, false);
  assert.equal(a.snapshot().webhooks, undefined);
  assert.equal(await a.configure('test', event), false);
  assert.deepEqual(a.requests.map(r => r.url), ['/redirect', '/failed']);
});

test('failed turns, overridden shortcuts and ordinary replies do not emit generated events', async t => {
  const a = await fixture(t);
  await a.save('action_items.created');
  await a.save('summary.created');
  await a.save('notes.created');
  await a.action('mode', 'meeting');
  a.speak('Hello');
  await a.send({ kind: 'notes' });
  a.complete({ status: 'failed', text: 'incomplete' });
  await a.action('quick-reply', 0);
  a.complete({ status: 'interrupted', text: 'partial' });
  a.application.settings.state.preferences.quickReplies[2] = 'Custom action';
  await a.action('quick-reply', 2);
  a.complete({ text: 'private' });
  await a.send({ text: 'Question' });
  a.complete({ text: 'private' });
  await a.action('mode', 'general');
  await a.action('quick-reply', 5);
  a.complete({ text: 'Summary' });
  await wait(() => a.requests.length);
  assert.deepEqual(a.requests.map(r => r.body.data.text), ['Summary']);
});

test('Jira and Linear use independent approvals, URLs and tokens alongside the original tasks webhook', async t => {
  const a = await fixture(t);
  const event = 'action_items.created';
  await a.save(event, { secret: 'original' });
  await a.save(event, { template: 'tasks-jira', url: a.url + '/jira', secret: 'jira-only' });
  await assert.rejects(a.save(event, { template: 'tasks-linear', url: a.url + '/jira' }), /already in use/);
  await a.save(event, { template: 'tasks-linear', url: a.url + '/linear', secret: 'linear-only' });
  assert.deepEqual(a.snapshot().webhooks.events, [event]);
  const store = createWebhookStore({ dataDir: a.dataDir });
  assert.deepEqual((await store.load()).servers.map(s => s.name), [event, 'tasks-jira', 'tasks-linear']);
  const { servers } = await a.configure('catalog');
  assert.deepEqual(servers.map(s => s.template), ['tasks-github', 'tasks-jira', 'tasks-linear']);
  assert.doesNotMatch(JSON.stringify(servers), /jira-only|linear-only|original/);
  assert.equal(await a.configure('test', event, { template: 'tasks-jira' }), true);
  assert.deepEqual(a.requests.map(r => [r.url, r.body.test]), [['/jira', true]]);
  a.decisions.push(false, true, true);
  a.application.webhooks.publish(a.chat(), event, 'Follow up');
  await wait(() => a.requests.length === 3);
  assert.equal(a.reviews.length, 4);
  const [, jira, linear] = a.requests;
  assert.equal(jira.headers.authorization, 'Bearer jira-only');
  assert.equal(linear.headers.authorization, 'Bearer linear-only');
  assert.equal(jira.body.event, event);
  assert.equal(jira.body.test, false);
  assert.deepEqual(jira.body, linear.body);
  assert.equal(jira.body.data.text, 'Follow up');
  await a.configure('remove', event, { template: 'tasks-jira' });
  await a.configure('toggle', event, { template: 'tasks-linear', enabled: false });
  assert.equal(await a.configure('test', event, { template: 'tasks-jira' }), false);
  assert.equal(await a.configure('test', event), true);
  assert.equal(a.requests.at(-1).headers.authorization, 'Bearer original');
});

test('notes delivery continues after a failed destination and stops on a session change', async t => {
  const a = await fixture(t);
  const event = 'notes.created';
  await a.save(event, { template: 'notes-notion', url: a.url + '/failed' });
  await a.save(event, { template: 'notes-confluence', url: a.url + '/draft' });
  a.application.webhooks.publish(a.chat(), event, 'Notes');
  await wait(() => a.requests.length === 2);
  assert.deepEqual(a.requests.map(r => r.url), ['/failed', '/draft']);
  a.decisions.push(() => {});
  a.application.webhooks.publish(a.chat(), event, 'More notes');
  await wait(() => a.reviews.length === 3);
  await a.action('new-incognito');
  assert.equal(a.reviews.length, 3);
  assert.equal(a.requests.length, 2);
});

test('Outlook can receive a selected answer without sharing it in Slack or posting to Teams', async t => {
  const a = await fixture(t);
  const event = 'answer.shared';
  await a.save(event, { url: a.url + '/slack' });
  await a.save(event, { template: 'answer-outlook', url: a.url + '/draft', secret: 'outlook-only' });
  await a.save('summary.created', { template: 'summary-teams', url: a.url + '/teams' });
  await a.send({ text: 'Write a reply' });
  a.complete({ text: 'Selected draft' });
  await a.action('retry');
  a.complete({ text: 'Unused draft' });
  await a.action('select-answer-version', { sessionId: a.chat().id, messageIndex: 1, step: -1 });
  a.decisions.push(false, true);
  assert.equal(await a.share(1), true);
  assert.deepEqual(a.reviews.map(r => r.changes[0].text), [a.url + '/slack', a.url + '/draft']);
  assert.deepEqual(a.requests.map(r => [r.url, r.body.data.text, r.headers.authorization]),
    [['/draft', 'Selected draft', 'Bearer outlook-only']]);
  assert.equal(await a.configure('test', 'summary.created', { template: 'summary-teams' }), true);
  assert.equal(a.requests[1].url, '/teams');
  assert.equal(a.requests[1].body.test, true);
  assert.equal(a.requests[1].headers.authorization, undefined);
});

test('Discord and Airtable can be reviewed and tested separately for the same summary', async t => {
  const a = await fixture(t);
  const event = 'summary.created';
  await a.save(event, { template: 'summary-discord', url: a.url + '/channel', secret: 'discord-only' });
  await a.save(event, { template: 'summary-airtable', url: a.url + '/record', secret: 'airtable-only' });
  await a.configure('test', event, { template: 'summary-discord' });
  a.decisions.push(false, true);
  a.application.webhooks.publish(a.chat(), event, 'Meeting recap');
  await wait(() => a.requests.length === 2);
  assert.deepEqual(a.requests.map(r => [r.url, r.body.test, r.headers.authorization]), [
    ['/channel', true, 'Bearer discord-only'], ['/record', false, 'Bearer airtable-only'],
  ]);
  assert.equal(a.requests[1].body.data.text, 'Meeting recap');
  assert.deepEqual(a.reviews.slice(1).map(r => r.source), ['summary.created · Discord', 'summary.created · Airtable']);
});

test('all twenty workflows export unchanged and accept only their own production events or MCP calls', async t => {
  const app = await fixture(t);
  const output = await testDirectory(t, 'n8n-export');
  const paths = new Set();
  const { templates } = await app.configure('catalog');
  assert.equal(templates.length, 20);
  assert.deepEqual(templates.map(t => t.file + '.json').sort(), (await fs.readdir(path.join(__dirname, '../src/main/n8n/workflows'))).sort());
  for (const { event, file: name } of templates) {
    const filePath = path.join(output, name + '.json');
    app.electron.dialog.showSaveDialog = async () => ({ filePath });
    assert.equal(await app.configure('export', event, { template: name }), true);
    const workflow = JSON.parse(await fs.readFile(filePath, 'utf8'));
    assert.deepEqual(workflow, require('../src/main/n8n/workflows/' + name + '.json'));
    assert.equal(workflow.active, false);
    assert.ok(workflow.nodes.every(node => !node.credentials));
    assert.equal(workflow.settings.saveDataSuccessExecution, 'none');
    assert.equal(workflow.settings.saveDataErrorExecution, 'none');
    const find = type => workflow.nodes.find(node => node.type === 'n8n-nodes-base.' + type);
    const trigger = find('webhook');
    const mcp = workflow.nodes.find(node => node.type.endsWith('.mcpTrigger'));
    if (mcp) paths.add(mcp.parameters.path);
    if (!event) {
      assert.equal(name, 'meeting-google-calendar');
      assert.equal(trigger, undefined);
      assert.equal(mcp.parameters.authentication, 'bearerAuth');
      const tool = find('googleCalendarTool');
      assert.equal(tool.name, 'schedule_meeting');
      assert.equal(workflow.connections[tool.name].ai_tool[0][0].node, mcp.name);
      assert.equal(tool.parameters.additionalFields.visibility, 'private');
      assert.equal(tool.parameters.additionalFields.sendUpdates, 'none');
      assert.equal(tool.parameters.additionalFields.attendees, undefined);
      assert.equal(tool.parameters.calendar.value, 'REPLACE_CALENDAR_ID');
      for (const arg of ['title', 'start', 'end']) assert.ok(JSON.stringify(tool).includes("$fromAI('" + arg + "'"));
      continue;
    }
    assert.equal(trigger.parameters.httpMethod, 'POST');
    assert.equal(trigger.parameters.authentication, 'headerAuth');
    paths.add(trigger.parameters.path);
    const filter = find('filter');
    assert.equal(workflow.connections[trigger.name].main[0][0].node, filter.name);
    const condition = filter.parameters.conditions.conditions[0];
    assert.match(condition.leftValue, /body.test === false/);
    assert.ok(condition.leftValue.includes("body.event === '" + event + "'"));
    assert.equal(condition.operator.operation, 'true');
    assert.ok(workflow.connections[filter.name].main[0].length);
    if (name === 'answer-slack') {
      assert.equal(mcp.parameters.authentication, 'bearerAuth');
      assert.equal(workflow.connections[find('slackTool').name].ai_tool[0][0].node, mcp.name);
    }
    if (name === 'answer-outlook' || name === 'answer-gmail') {
      assert.equal(event, 'answer.shared');
      assert.equal(mcp.parameters.authentication, 'bearerAuth');
      const gmail = name === 'answer-gmail';
      const type = gmail ? 'gmail' : 'microsoftOutlook';
      const body = gmail ? 'message' : 'bodyContent';
      const draft = find(type);
      const tool = find(type + 'Tool');
      assert.equal(workflow.connections[filter.name].main[0][0].node, draft.name);
      assert.equal(workflow.connections[tool.name].ai_tool[0][0].node, mcp.name);
      assert.equal(draft.parameters[body], '={{ $json.body.data.text }}');
      assert.equal(tool.name, gmail ? 'create_gmail_draft' : 'draft_outlook_email');
      assert.match(tool.parameters.subject, /\$fromAI\('subject'/);
      assert.match(tool.parameters[body], /\$fromAI\('body'/);
      for (const { parameters } of [draft, tool]) {
        assert.equal(parameters.resource, 'draft');
        assert.equal(parameters.operation, 'create');
        if (gmail) {
          assert.equal(parameters.emailType, 'text');
          assert.deepEqual(parameters.options, {});
        } else assert.deepEqual(parameters.additionalFields, { bodyContentType: 'Text' });
      }
    }
    if (name === 'summary-teams') {
      assert.equal(event, 'summary.created');
      const teams = find('microsoftTeams').parameters;
      assert.equal(teams.resource, 'channelMessage');
      assert.equal(teams.contentType, 'text');
      assert.equal(teams.options.includeLinkToWorkflow, false);
      assert.equal(teams.channelId.value, 'REPLACE_CHANNEL_ID');
      assert.equal(teams.message, '={{ $json.part }}');
    }
    if (name === 'summary-discord') {
      assert.equal(event, 'summary.created');
      const request = find('httpRequest').parameters;
      assert.equal(request.url, 'https://discord.com/api/v10/channels/REPLACE_CHANNEL_ID/messages');
      assert.equal(request.nodeCredentialType, 'discordBotApi');
      assert.match(request.jsonBody, /allowed_mentions: \{ parse: \[\] \}/);
      assert.equal(request.options.redirect.redirect.followRedirects, false);
    }
    if (name === 'summary-airtable') {
      assert.equal(event, 'summary.created');
      const fields = find('set').parameters;
      assert.equal(fields.includeOtherFields, false);
      assert.deepEqual(fields.assignments.assignments.map(a => [a.name, a.value]), [
        ['event_id', '={{ $json.body.id }}'], ['created_at', '={{ $json.body.at }}'], ['summary', '={{ $json.body.data.text }}'],
      ]);
      assert.equal(find('airtable').parameters.columns.mappingMode, 'autoMapInputData');
    }
    if (name === 'tasks-todoist') {
      assert.equal(event, 'action_items.created');
      const task = find('todoist').parameters;
      assert.equal(task.project.value, 'REPLACE_PROJECT_ID');
      assert.equal(task.options.description, '={{ $json.part.text }}');
      assert.equal(task.content, '={{ $json.part.title }}');
    }
    if (name === 'notes-google-drive') {
      assert.equal(event, 'notes.created');
      const file = find('googleDrive').parameters;
      assert.equal(file.operation, 'createFromText');
      assert.equal(file.folderId.value, 'REPLACE_FOLDER_ID');
      assert.equal(file.content, '={{ $json.body.data.text }}');
    }
    if (name === 'tasks-trello') {
      assert.equal(event, 'action_items.created');
      const card = find('trello').parameters;
      assert.equal(card.resource, 'card');
      assert.equal(card.listId, 'REPLACE_LIST_ID');
      assert.equal(card.description, '={{ $json.part.text }}');
    }
    if (name === 'tasks-asana' || name === 'tasks-clickup') {
      assert.equal(event, 'action_items.created');
      const task = find(name === 'tasks-asana' ? 'asana' : 'clickUp').parameters;
      assert.equal(task.resource, 'task');
      assert.equal(task.operation, 'create');
      assert.equal(task.otherProperties?.notes ?? task.additionalFields?.content, '={{ $json.body.data.text }}');
    }
    if (name === 'notes-confluence') {
      assert.equal(find('confluence').parameters.options.createAsDraft, true);
      assert.equal(find('confluence').parameters.bodyFormat, 'plainText');
    }
    if (name === 'notes-notion') assert.match(find('notion').parameters.blocksJson, /body.data.text/);
    if (name === 'tasks-jira' || name === 'tasks-linear') {
      const issue = find(name.slice(6)).parameters;
      assert.equal(issue.resource, 'issue');
      assert.equal(issue.additionalFields.description, '={{ $json.body.data.text }}');
    }
  }
  assert.equal(paths.size, 23);
  await assert.rejects(app.configure('export', '../other'));
  await assert.rejects(app.configure('export', 'notes.created', { template: '../other' }));
  await assert.rejects(app.configure('export', 'notes.created', { template: 'tasks-jira' }));
  await assert.rejects(app.save('notes.created', { template: 'meeting-google-calendar' }));
  await assert.rejects(app.save(undefined, { template: 'meeting-google-calendar' }));
});
