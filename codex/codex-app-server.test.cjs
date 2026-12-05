const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { captureRequest, responseFor } = require('./codex-app-server.cjs');
const { approvalOf } = require('./relay-cli.cjs');

const question = {
  id: 0, method: 'item/tool/requestUserInput',
  params: { threadId: 'child', turnId: 'turn', itemId: 'tool-call', questions: [
    { id: 'choice', question: 'Pick a color' },
    { id: 'other', question: 'Type a label', isOther: true, isSecret: true },
  ] },
};
const command = {
  id: 1, method: 'item/commandExecution/requestApproval',
  params: { threadId: 'child', turnId: 'turn', itemId: 'command', availableDecisions: ['accept', 'decline'] },
};

test('maps question IDs and positional answers with free text', () => {
  assert.deepEqual(responseFor(question, { kind: 'question', answers: { 1: ['Blue'], other: ['typed label'] } }), {
    answers: { choice: { answers: ['Blue'] }, other: { answers: ['typed label'] } },
  });
  assert.deepEqual(responseFor(question, { kind: 'question', behavior: 'deny' }), { answers: {} });
  assert.equal(captureRequest(question, 'C:/child').kind, 'question');
});

test('rejects malformed answers before building a response', () => {
  for (const answers of [{ choice: 'Blue' }, { choice: [1] }, { missing: ['Blue'] }, { choice: ['Blue'], 1: ['Green'] }]) {
    assert.equal(responseFor(question, { kind: 'question', answers }), null);
  }
  assert.equal(responseFor(question, { kind: 'approval', behavior: 'allow' }), null);
  assert.equal(responseFor(command, { kind: 'approval', behavior: 'allow', message: 1 }), null);
  assert.equal(approvalOf({ kind: 'approval', behavior: 'any' }), null);
});

test('uses the pending approval method and choices', () => {
  assert.deepEqual(responseFor(command, { kind: 'approval', behavior: 'allow' }), { decision: 'accept' });
  assert.deepEqual(responseFor(command, { kind: 'approval', behavior: 'deny' }), { decision: 'decline' });
  assert.equal(responseFor({ ...command, params: { availableDecisions: ['decline'] } },
    { kind: 'approval', behavior: 'allow' }), null);
  assert.equal(captureRequest(command, 'C:/child', true), null);
  assert.equal(captureRequest(command, 'C:/child').payload.tool_input, command.params);
  const permissions = { method: 'item/permissions/requestApproval',
    params: { permissions: { network: { enabled: true }, fileSystem: null } } };
  assert.deepEqual(responseFor(permissions, { kind: 'approval', behavior: 'allow' }), {
    permissions: { network: { enabled: true } }, scope: 'turn',
  });
});

test('unregistered startup, capture, and watch produce no output or relay state', () => {
  const relay = path.join(__dirname, '..', 'relay.js');
  const home = path.join(os.tmpdir(), 'relay-no-route-' + randomUUID());
  const env = { ...process.env };
  delete env.RELAY_UPSTREAM;
  delete env.RELAY_GOAL;
  const payload = { session_id: 'unregistered', turn_id: 'turn', cwd: __dirname,
    hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'echo test' } };
  for (const args of [
    [relay, '--home', home, 'session-start', 'codex'],
    [path.join(__dirname, 'codex-capture.cjs'), '--home', home, '--wait', '60'],
    [path.join(__dirname, 'codex-capture.cjs'), relay, '--home', home, 'ingest'],
    [path.join(__dirname, 'codex-app-server.cjs'), 'watch', '--home', home, '--thread', 'unregistered',
      '--url', 'ws://127.0.0.1:1'],
  ]) {
    const result = spawnSync(process.execPath, args, { env, input: JSON.stringify(payload),
      encoding: 'utf8', timeout: 2500, windowsHide: true });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  }
  assert.equal(fs.existsSync(home), false);
});

test('Codex self-service uses the current Codex ID even when a Claude ID is inherited', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-codex-self-service-'));
  t.after(() => {
    if (path.dirname(home) === os.tmpdir()) fs.rmSync(home, { recursive: true, force: true });
  });
  const env = { ...process.env, CODEX_HOME: home, CODEX_THREAD_ID: 'codex-child',
    CLAUDE_CODE_SESSION_ID: 'inherited-claude', RELAY_NO_FLUSH: '1' };
  fs.writeFileSync(path.join(home, 'session_index.jsonl'),
    JSON.stringify({ id: 'codex-child', thread_name: 'Codex test thread' }) + '\n');
  const run = (...args) => {
    const result = spawnSync(process.execPath, [path.join(__dirname, 'relay.cjs'), '--home', home, ...args],
      { env, encoding: 'utf8', timeout: 3000, windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  run('upstream', 'claude:parent');
  assert.match(run('upstream'), /codex:codex-child -> claude:parent/);
  run('goal', 'Check launch handoff');
  const row = JSON.parse(run('sessions', '--json')).find(entry => entry.session === 'codex:codex-child');
  assert.deepEqual([row.name, row.goal, row.status, row.upstream],
    ['Codex test thread', 'Check launch handoff', 'active', 'claude:parent']);
  fs.writeFileSync(path.join(home, 'events.jsonl'), JSON.stringify({
    event_id: 'test-event', kind: 'question', source: { harness: 'codex', session_id: 'codex-child' },
    context: { title: 'Codex test thread' }, payload: { questions: [{ question: 'Ready?' }] }, created_at: 'now',
  }) + '\n');
  run('answer', 'test-event', '--text', 'Ready');
  assert.match(run('ledger', '--source', 'codex-child'), /by codex:codex-child/);
  run('upstream', '--remove');
  assert.match(run('upstream'), /codex:codex-child has no upstream/);
});

test('Codex prelays and open requests follow the current route', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-route-'));
  t.after(() => {
    if (path.dirname(home) === os.tmpdir()) fs.rmSync(home, { recursive: true, force: true });
  });
  const env = { ...process.env, CODEX_THREAD_ID: 'child', CLAUDE_CODE_SESSION_ID: 'inherited',
    RELAY_NO_FLUSH: '1', RELAY_CODEX_BIN: process.execPath };
  const invoke = (args, input) => spawnSync(process.execPath, [path.join(__dirname, 'relay.cjs'), '--home', home, ...args],
    { env, input, encoding: 'utf8', timeout: 4000, windowsHide: true });
  const run = (args, input) => {
    const result = invoke(args, input);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const event = captureRequest(question, home);
  run(['upstream', 'claude:parent']);
  run(['prelay', 'Expired note', '--ttl-hours', '0']);
  for (const note of ['First note', 'Second note', 'Third note', 'Fourth note']) run(['prelay', note]);
  run(['ingest'], JSON.stringify({ ...event, context: { title: 'Codex thread' } }));
  const stored = JSON.parse(fs.readFileSync(path.join(home, 'events.jsonl'), 'utf8'));
  assert.equal(stored.context.title, 'Codex thread');
  assert.deepEqual(stored.context.prelay_notes.map(note => note.text), ['Second note', 'Third note', 'Fourth note']);
  assert.deepEqual(stored.context.prelays, stored.context.prelay_notes.map(note => note.id));
  assert.match(run(['wait', '--timeout', '1', '--harness', 'claude', '--session', 'parent']), /Fourth note/);

  run(['upstream', 'codex:parent']);
  assert.match(run(['status']), /codex:child -> codex:parent\s+queued/);
  assert.match(run(['inbox', '--harness', 'claude', '--session', 'parent']), /no pending requests/);
  assert.ok(run(['wait', '--timeout', '1', '--harness', 'codex', '--session', 'parent']).includes(event.event_id));

  run(['upstream', '--remove']);
  assert.match(run(['inbox', '--harness', 'codex', '--session', 'parent']), /no pending requests/);
  const waiting = invoke(['answer-for', event.event_id, '--timeout', '120', '--follow-route']);
  assert.equal(waiting.status, 3, waiting.stderr);
  assert.equal(waiting.stdout, '');

  fs.writeFileSync(path.join(home, 'exec'), "process.stdout.write('test delivery');\n");
  run(['upstream', 'codex:new-parent']);
  assert.match(run(['flush']), /codex:new-parent: delivered/);
  assert.equal(run(['flush']), '');
});
