// Auto-allow policies: `relay policy` + automatic answers applied before the upstream is woken.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const RELAY = path.join(__dirname, '..', 'relay.js');
const LEAD = 'lead-0001';
const STEWART = 'C:\\Users\\mrmal\\le dev\\Stewart';

function home() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'relay-policy-'));
}
function relay(h, args, { input, env = {} } = {}) {
  const r = spawnSync(process.execPath, [RELAY, '--home', h, ...args], {
    input, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: '', CODEX_THREAD_ID: '', RELAY_NO_FLUSH: '1', ...env },
  });
  return { out: r.stdout, err: r.stderr, code: r.status };
}
const asLead = { CLAUDE_CODE_SESSION_ID: LEAD };
const lines = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
const answers = h => lines(path.join(h, 'answers.jsonl'));

let n = 0;
function event(h, { kind = 'approval', child = 'lane-1', harness = 'codex', cwd = STEWART, tool = 'Bash', input = { command: 'git diff --check' }, context = {} } = {}) {
  relay(h, ['register', harness, child, 'claude', LEAD]);
  const ev = {
    v: 1, event_id: `${harness}:${child}:${kind}:t:${++n}`, kind,
    source: { harness, session_id: child, cwd },
    payload: kind === 'question' ? { questions: [{ question: 'Ship it?', options: [{ label: 'Yes' }] }] } : { tool_name: tool, tool_input: input },
    context,
  };
  const r = relay(h, ['ingest'], { input: JSON.stringify(ev) });
  assert.equal(r.code, 0, r.err);
  return ev.event_id;
}
function stewartPolicy(h, extra = []) {
  const r = relay(h, ['policy', 'set', '--id', 'stewart', '--cwd-prefix', STEWART, '--harness', 'codex', '--allow-tools', 'Bash,mcp__codex_app__send_message_to_thread', ...extra], { env: asLead });
  assert.equal(r.code, 0, r.err);
  return r;
}

test('routine approval under the cwd prefix is auto-allowed and ledgered as auto:<policy id>', () => {
  const h = home();
  stewartPolicy(h);
  const id = event(h);
  const [a] = answers(h).filter(x => x.event_id === id);
  assert.ok(a, 'answered at capture time');
  assert.equal(a.answer.behavior, 'allow');
  assert.equal(a.answer.kind, 'approval');
  assert.equal(a.answered_by.harness, 'policy');
  assert.equal(a.answered_by.auto, 'auto:stewart');
  assert.match(relay(h, ['ledger']).out, /by auto:stewart/);
  // Nothing left for the upstream: wait times out instead of waking it for the routine request.
  const w = relay(h, ['wait', '--timeout', '1'], { env: asLead });
  assert.equal(w.code, 3);
  assert.match(w.out, /auto-allowed 1 request/i);
});

test('subfolders and slash or case differences in the cwd still match; sibling folders do not', () => {
  const h = home();
  stewartPolicy(h);
  const inLane = event(h, { child: 'a', cwd: 'c:/users/mrmal/le dev/Stewart/.worktrees/lane-3' });
  const sibling = event(h, { child: 'b', cwd: 'C:\\Users\\mrmal\\le dev\\Stewart-worktrees\\x' });
  const none = event(h, { child: 'c', cwd: null });
  const got = new Set(answers(h).map(x => x.event_id));
  assert.ok(got.has(inLane));
  assert.ok(!got.has(sibling));
  assert.ok(!got.has(none));
});

test('questions are never auto-answered, even with a matching policy', () => {
  const h = home();
  stewartPolicy(h, ['--allow-tools', '*']);
  const q = event(h, { kind: 'question' });
  assert.equal(answers(h).length, 0);
  const w = relay(h, ['wait', '--timeout', '5'], { env: asLead });
  assert.equal(w.code, 0);
  assert.ok(w.out.includes(q));
});

test('risky requests wake the upstream; the child prompt text in context is ignored', () => {
  const h = home();
  stewartPolicy(h);
  const risky = [
    'gh pr merge 12 --squash', 'git push origin main', 'git -C x push origin HEAD:main', 'git push --force origin feat',
    'git push -f', 'git reset --hard HEAD~1', 'rm -rf build', 'Remove-Item -Path x -Recurse -Force', 'git clean -fdx',
    'gh pr merge --admin 3', 'type chirp.env', 'Unprotect DPAPI blob', 'sqlite3 db.sqlite', 'cat credentials.json', 'echo $SECRET',
  ].map((command, i) => event(h, { child: 'r' + i, input: { command } }));
  // The lead's bug: "No pushing main" in the child's latest prompt must not block a routine request.
  const fine = event(h, { child: 'ok', input: { command: 'gh pr list' }, context: { latest_prompt: 'No pushing main. No force push.' } });
  const got = new Set(answers(h).map(x => x.event_id));
  for (const id of risky) assert.ok(!got.has(id), `should not auto-allow ${id}`);
  assert.ok(got.has(fine));
});

test('a lane-to-lane message that merely mentions pushing is still routine', () => {
  const h = home();
  stewartPolicy(h);
  const id = event(h, { tool: 'mcp__codex_app__send_message_to_thread', input: { threadId: 't', prompt: 'Rebase, run tests. No pushing to main; open a PR.' } });
  assert.ok(answers(h).some(x => x.event_id === id));
});

test('tools outside --allow-tools, other harnesses and other upstreams are not auto-allowed', () => {
  const h = home();
  stewartPolicy(h);
  const tool = event(h, { child: 'a', tool: 'mcp__codex_app__automation_update', input: { id: 'x', mode: 'update' } });
  const harness = event(h, { child: 'b', harness: 'claude' });
  relay(h, ['register', 'codex', 'c', 'claude', 'someone-else']);
  relay(h, ['ingest'], { input: JSON.stringify({ v: 1, event_id: 'codex:c:approval:t:x', kind: 'approval', source: { harness: 'codex', session_id: 'c', cwd: STEWART }, payload: { tool_name: 'Bash', tool_input: { command: 'ls' } } }) });
  const got = new Set(answers(h).map(x => x.event_id));
  assert.ok(!got.has(tool) && !got.has(harness) && !got.has('codex:c:approval:t:x'));
});

test('extra --deny-pattern is applied on top of the built-in list, and tool globs work', () => {
  const h = home();
  stewartPolicy(h, ['--allow-tools', 'Bash,mcp__codex_app__*', '--deny-pattern', 'npm\\s+publish']);
  const denied = event(h, { child: 'a', input: { command: 'npm publish' } });
  const glob = event(h, { child: 'b', tool: 'mcp__codex_app__send_message_to_thread', input: { prompt: 'hi' } });
  const got = new Set(answers(h).map(x => x.event_id));
  assert.ok(!got.has(denied));
  assert.ok(got.has(glob));
});

test('requests captured before the policy was set are auto-allowed by inbox and wait', () => {
  const h = home();
  const early = event(h, { child: 'a' });
  const q = event(h, { kind: 'question', child: 'b' });
  stewartPolicy(h);
  const r = relay(h, ['inbox'], { env: asLead });
  assert.ok(!r.out.includes(`Event ${early}.`), 'routine request not shown');
  assert.ok(r.out.includes(q));
  assert.match(r.out, /auto-allowed 1 request/i);
  assert.ok(answers(h).some(x => x.event_id === early && x.answered_by.auto === 'auto:stewart'));
});

test('policy list, remove and expiry', () => {
  const h = home();
  stewartPolicy(h);
  assert.match(relay(h, ['policy', 'list'], { env: asLead }).out, /stewart/);
  assert.equal(relay(h, ['policy', 'remove', 'stewart'], { env: asLead }).code, 0);
  assert.match(relay(h, ['policy', 'list'], { env: asLead }).out, /no policies/);
  event(h, { child: 'a' });
  assert.equal(answers(h).length, 0);
  stewartPolicy(h, ['--ttl-hours', '0']);
  event(h, { child: 'b' });
  assert.equal(answers(h).length, 0, 'expired policy does nothing');
});

test('policy check explains the verdict without answering', () => {
  const h = home();
  const early = event(h, { input: { command: 'git push origin main' } });
  stewartPolicy(h);
  // Set after capture and nothing has run inbox/wait: check must not answer it.
  const r = relay(h, ['policy', 'check', early], { env: asLead });
  assert.match(r.out, /not auto-allowed/i);
  assert.match(r.out, /deny pattern/i);
  assert.equal(answers(h).length, 0);
});

test('the child hook gets the auto-allow straight back, without waiting on the upstream', () => {
  const h = home();
  relay(h, ['register', 'claude', 'kid', 'claude', LEAD]);
  relay(h, ['policy', 'set', '--id', 'p', '--cwd-prefix', STEWART, '--allow-tools', 'Bash'], { env: asLead });
  const t0 = Date.now();
  const r = relay(h, ['hook', 'claude'], { env: { RELAY_WAIT: '20' }, input: JSON.stringify({
    hook_event_name: 'PermissionRequest', session_id: 'kid', cwd: STEWART + '\\lane', tool_name: 'Bash', tool_input: { command: 'npm test' },
  }) });
  assert.ok(Date.now() - t0 < 10000, 'did not wait for the upstream');
  assert.deepEqual(JSON.parse(r.out), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
});

test('policy set refuses bad input', () => {
  const h = home();
  assert.notEqual(relay(h, ['policy', 'set', '--cwd-prefix', STEWART, '--allow-tools', 'Bash']).code, 0, 'no owner session');
  assert.notEqual(relay(h, ['policy', 'set', '--allow-tools', 'Bash'], { env: asLead }).code, 0, 'no cwd prefix');
  assert.notEqual(relay(h, ['policy', 'set', '--cwd-prefix', STEWART], { env: asLead }).code, 0, 'no tools');
  assert.notEqual(relay(h, ['policy', 'set', '--cwd-prefix', STEWART, '--allow-tools', 'Bash', '--deny-pattern', '('], { env: asLead }).code, 0, 'bad regex');
  assert.notEqual(relay(h, ['policy', 'set', '--cwd-prefix', STEWART, '--allow-tools', 'Bash', '--harness', 'gemini'], { env: asLead }).code, 0, 'bad harness');
});
