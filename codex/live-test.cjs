const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { connect } = require('./codex-app-server.cjs');

const [binary, caseName] = process.argv.slice(2);
const repo = path.join(__dirname, '..');
const relay = path.join(repo, 'relay.js');
const base = path.join(repo, 'test', 'sessions');
fs.mkdirSync(base, { recursive: true });
const project = fs.mkdtempSync(path.join(base, 'roundtrip-'));
const codexHome = path.join(project, 'codex-home');
const state = path.join(project, 'relay-state');
const auth = path.join(codexHome, 'auth.json');
const child = path.join(project, 'child');
const children = [];
let client;
const model = 'gpt-5.6-luna';
const quote = JSON.stringify;
const portable = value => value.replaceAll('\\', '/');
const hookCommand = 'node ' + [path.join(__dirname, 'codex-capture.cjs'), '--home', state, '--wait', '50']
  .map(value => quote(portable(value))).join(' ');
const env = { ...process.env, CODEX_HOME: codexHome, RELAY_HOME: state, RELAY_NO_FLUSH: '1', RELAY_CODEX_BIN: binary };
delete env.CLAUDE_CODE_SESSION_ID;
delete env.CODEX_THREAD_ID;
delete env.RELAY_UPSTREAM;
delete env.RELAY_GOAL;

function log(name, details) { console.log(name, quote(details)); }
function start(exe, args, options = {}) {
  const proc = spawn(exe, args, { env, windowsHide: true, ...options });
  children.push(proc);
  return proc;
}
function runRelay(...args) {
  const result = spawnSync(process.execPath, [relay, '--home', state, ...args], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
function checkHandoff(sessionId, upstream) {
  const route = JSON.parse(runRelay('list'))[`codex:${sessionId}`];
  assert.deepEqual(route?.upstream, { harness: 'claude', session_id: upstream });
  assert.equal(route?.registered_by, 'launch:RELAY_UPSTREAM');
  const goals = JSON.parse(fs.readFileSync(path.join(state, 'goals.json'), 'utf8'));
  assert.equal(goals[`codex:${sessionId}`].goal, env.RELAY_GOAL);
}
function records(file) {
  const fullPath = path.join(state, file);
  if (!fs.existsSync(fullPath)) return [];
  try { return fs.readFileSync(fullPath, 'utf8').split('\n').filter(Boolean).map(JSON.parse); } catch { return []; }
}
async function until(predicate, ms = 40000) {
  const deadline = Date.now() + ms;
  do {
    const hit = predicate();
    if (hit) return hit;
    await sleep(150);
  } while (Date.now() < deadline);
  throw new Error('Timed out awaiting live relay evidence');
}
async function endpoint() {
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return 'ws://127.0.0.1:' + port;
}
async function codexThread(cwd, sandbox, name, approvalPolicy = 'on-request') {
  const { thread } = await client.call('thread/start', { cwd, model, sandbox, approvalPolicy, approvalsReviewer: 'user' });
  await client.call('thread/name/set', { threadId: thread.id, name });
  return thread.id;
}
async function turn(threadId, mode, text) {
  return (await client.call('turn/start', {
    threadId, collaborationMode: { mode, settings: { model, reasoning_effort: 'low', developer_instructions: null } },
    input: [{ type: 'text', text, text_elements: [] }],
  })).turn.id;
}
function runClaude(threadId, prompt) {
  const claude = process.env.RELAY_TEST_CLAUDE_BIN ?? 'claude.cmd';
  const session = start(claude, ['-p', '--session-id', threadId, '--model', 'haiku', '--output-format', 'json',
    '--allowedTools', 'Bash(node:*)'], {
    cwd: repo, shell: claude.endsWith('.cmd'), stdio: ['pipe', 'pipe', 'inherit'],
  });
  let result = '';
  session.stdout.on('data', chunk => { result += chunk; });
  session.stdin.on('error', () => {});
  session.stdin.end(prompt);
  return new Promise((resolve, reject) => {
    session.once('error', reject);
    session.once('close', status => {
      try {
        const reply = JSON.parse(result);
        assert.equal(status, 0, reply.result);
        assert.equal(reply.session_id, threadId);
        resolve(reply.result);
      } catch (error) { reject(error); }
    });
  });
}

function createIdleCodexUpstream() {
  const child = spawnSync(binary, [
    'exec', '--skip-git-repo-check', '--json', '--sandbox', 'danger-full-access',
    '-m', model, '-c', 'model_reasoning_effort="low"',
    'You are the upstream agent for a dedicated relay test. If you receive a relay approval request for the harmless Write-Output test command, use its exact relay.js answer command to allow it, then stop. For this setup turn, reply READY without using tools.',
  ], { env, encoding: 'utf8', cwd: project, windowsHide: true, timeout: 35000 });
  assert.equal(child.status, 0, child.stderr?.slice(-800));
  const event = child.stdout.split('\n').filter(Boolean).map(JSON.parse).find(row => row.type === 'thread.started');
  assert.ok(event?.thread_id);
  return event.thread_id;
}

process.on('exit', () => fs.rmSync(auth, { force: true }));
const deadline = setTimeout(() => {
  process.exitCode = 1;
  client?.close();
  for (const proc of children) proc.kill();
}, 155000);

(async () => {
  try {
    assert.ok(['claude', 'app-approval', 'hook', 'hook-allow', 'local-first',
      'handoff', 'handoff-hook', 'handoff-cli', 'reroute'].includes(caseName));
    const handoff = caseName.startsWith('handoff');
    const launchUpstream = handoff ? randomUUID() : null;
    if (handoff) {
      env.RELAY_UPSTREAM = `claude:${launchUpstream}`;
      env.RELAY_GOAL = 'Verify Codex launch handoff and request context';
    }
    const viaFlush = caseName === 'hook-allow';
    const isHook = caseName === 'hook' || caseName === 'handoff-hook' || viaFlush;
    const isQuestion = caseName === 'claude' || caseName === 'handoff';
    const localFirst = caseName === 'local-first';
    const reroute = caseName === 'reroute';
    fs.mkdirSync(path.join(child, '.codex'), { recursive: true });
    fs.mkdirSync(codexHome, { recursive: true });
    fs.writeFileSync(path.join(child, '.codex', 'config.toml'), 'approval_policy = "on-request"\n');
    const hooks = handoff ? JSON.parse(fs.readFileSync(path.join(repo, '.codex', 'hooks.json'), 'utf8')).hooks : {};
    if (isHook) hooks.PermissionRequest = [{ hooks: [{ type: 'command', command: hookCommand, timeout: 60 }] }];
    if (Object.keys(hooks).length) fs.writeFileSync(path.join(child, '.codex', 'hooks.json'), quote({ hooks }));
    const config = path.join(codexHome, 'config.toml');
    fs.writeFileSync(config, `project_root_markers = [".codex"]\n[projects.${quote(child.toLowerCase())}]\ntrust_level = "trusted"\n`);
    fs.copyFileSync(path.join(process.env.USERPROFILE, '.codex', 'auth.json'), auth, fs.constants.COPYFILE_EXCL);
    const url = await endpoint();
    const server = start(binary, ['app-server', '--listen', url], { cwd: child, stdio: ['ignore','ignore','ignore'] });
    server.on('error', () => {});
    await sleep(950);
    client = await connect({ url });
    const frames = [];
    client.handlers.add(frame => frames.push(frame));
    if (Object.keys(hooks).length) {
      const discovered = await client.call('hooks/list', { cwds: [child] });
      const testHooks = discovered.data.flatMap(group => group.hooks)
        .filter(candidate => candidate.sourcePath === path.join(child, '.codex', 'hooks.json'));
      assert.equal(testHooks.length, Object.keys(hooks).length, 'test hooks are discoverable');
      for (const hook of testHooks) {
        fs.appendFileSync(config, `\n[hooks.state.${quote(hook.key)}]\ntrusted_hash = ${quote(hook.currentHash)}\n`);
      }
    }
    const title = 'Relay live child ' + caseName;
    const firstPrompt = 'Launch handoff first prompt. Reply only with HANDOFF-READY.';
    if (caseName === 'handoff-cli') {
      const cli = spawnSync(binary, [
        'exec', '--skip-git-repo-check', '--json', '-m', model, '-c', 'model_reasoning_effort="low"', firstPrompt,
      ], { cwd: child, env, encoding: 'utf8', timeout: 40000, windowsHide: true });
      assert.equal(cli.status, 0, cli.stderr?.slice(-1000));
      const sessionId = cli.stdout.split('\n').filter(Boolean).map(JSON.parse)
        .find(frame => frame.type === 'thread.started')?.thread_id;
      assert.ok(sessionId);
      checkHandoff(sessionId, launchUpstream);
      log('passed', { caseName, launcherRegistered: true, sessionId });
      return;
    }
    const threadId = await codexThread(child, 'read-only', title);
    const upstream = launchUpstream ?? (isQuestion ? randomUUID() : viaFlush ? createIdleCodexUpstream() :
      await codexThread(project, 'danger-full-access', 'Relay live Codex upstream', 'never'));
    const harness = isQuestion || handoff ? 'claude' : 'codex';
    if (handoff) {
      const firstTurn = await turn(threadId, 'default', firstPrompt);
      const completed = await until(() => frames.find(frame => frame.method === 'turn/completed' && frame.params.turn.id === firstTurn));
      assert.equal(completed.params.turn.status, 'completed');
      checkHandoff(threadId, upstream);
    } else runRelay('register', 'codex', threadId, reroute ? 'claude' : harness, upstream, '--by', 'codex-live-test');
    if (reroute) {
      runRelay('prelay', 'Already expired', '--ttl-hours', '0', '--harness', 'codex', '--session', threadId);
      for (const note of ['Initial setup', 'Captured first prompt', 'Ready to reroute', 'Watching approval']) {
        runRelay('prelay', note, '--harness', 'codex', '--session', threadId);
      }
    }
    if (!isHook) {
      const watcher = start(process.execPath, [path.join(__dirname, 'codex-app-server.cjs'), 'watch', '--url', url,
        '--thread', threadId, '--home', state], { stdio: ['ignore', 'pipe', 'inherit'] });
      let ready = false;
      watcher.stdout.on('data', chunk => { ready ||= chunk.toString().includes('Watching'); });
      await until(() => ready, 12000);
    }
    const marker = 'relay-roundtrip-output';
    const ask = isQuestion ?
      'Use request_user_input now. Ask which test label the relay should use with options Blue and Green and isOther true. Report the exact returned label in the final answer.' :
      `As your only tool call, use the shell tool with exact PowerShell command Write-Output "${marker}", sandbox_permissions=require_escalated, and justification "Can I run this harmless round-trip relay test?" Wait for its real decision, then stop. Do not retry.`;
    const turnId = await turn(threadId, isQuestion ? 'plan' : 'default', ask);
    log('thread', { caseName, child: threadId, upstream, model, state });
    const event = await until(() => records('events.jsonl').find(row => row.source.session_id === threadId));
    if (handoff) {
      assert.deepEqual(event.context, {
        title, goal: env.RELAY_GOAL, branch: 'feat/round-trip', first_prompt: firstPrompt, latest_prompt: ask,
      });
      log('passed', { caseName, launcherRegistered: true, context: event.context });
      await client.call('turn/interrupt', { threadId, turnId });
      return;
    }
    const requestMethod = isQuestion ? 'item/tool/requestUserInput' : 'item/commandExecution/requestApproval';
    const localPrompt = frames.find(frame => frame.method === requestMethod && frame.params.threadId === threadId);
    if (!isHook) assert.ok(localPrompt);
    if (reroute) {
      assert.deepEqual(event.context.prelay_notes.map(note => note.text),
        ['Captured first prompt', 'Ready to reroute', 'Watching approval']);
      assert.deepEqual(event.context.prelays, event.context.prelay_notes.map(note => note.id));
      assert.match(runRelay('wait', '--timeout', '1', '--harness', 'claude', '--session', upstream), /Watching approval/);
      runRelay('register', 'codex', threadId, harness, upstream, '--by', 'codex-live-test');
      assert.match(runRelay('inbox', '--harness', 'claude', '--session', upstream), /no pending requests/);
      assert.ok(runRelay('wait', '--timeout', '1', '--harness', 'codex', '--session', upstream).includes(event.event_id));
      assert.equal(frames.some(frame =>
        frame.method === 'serverRequest/resolved' && frame.params.requestId === localPrompt.id), false);
    }
    if (localFirst) {
      client.send({ id: localPrompt.id, result: { decision: 'decline' } });
      await until(() => frames.find(frame =>
        frame.method === 'serverRequest/resolved' && frame.params.requestId === localPrompt.id));
    }
    const answerFlag = isQuestion ? '--text relay-free-text-731' : caseName === 'hook' ? '--deny' : '--allow';
    const answerCommand = `node "${portable(relay)}" --home "${portable(state)}" answer ${event.event_id} ${answerFlag}`;
    const upstreamPrompt = `Dedicated relay integration test. Run this exact command using the shell now, then stop. It updates only the test relay state.\n${answerCommand}\n\n${runRelay('render', event.event_id)}`;
    let claudeResult;
    if (isQuestion) {
      claudeResult = runClaude(upstream, upstreamPrompt);
      claudeResult.catch(error => log('claude_error', error.message));
    } else if (viaFlush) {
      start(process.execPath, [relay, '--home', state, 'flush'], { stdio: ['ignore', 'ignore', 'inherit'] });
    } else {
      const notification = start(process.execPath, [path.join(__dirname, 'codex-app-server.cjs'), 'notify',
        '--url', url, '--thread', upstream], { stdio: ['pipe', 'ignore', 'inherit'] });
      notification.stdin.end(upstreamPrompt);
    }
    const response = await until(() => records('answers.jsonl').find(row => row.event_id === event.event_id));
    const completed = await until(() => frames.find(frame => frame.method === 'turn/completed' && frame.params.turn.id === turnId));
    if (claudeResult) await claudeResult;
    const items = frames.filter(frame => frame.method === 'item/completed' && frame.params.threadId === threadId).map(frame => frame.params.item);
    const output = items.some(item => item.type === 'commandExecution' && item.aggregatedOutput?.includes(marker));
    const exactText = items.some(item => item.type === 'agentMessage' && item.text.includes('relay-free-text-731'));
    assert.equal(completed.params.turn.status, 'completed');
    if (isQuestion) assert.equal(exactText, true);
    else assert.equal(output, caseName !== 'hook' && !localFirst);
    if (isHook) assert.equal(frames.some(frame => frame.method === requestMethod && frame.params.threadId === threadId), false);
    else assert.ok(frames.some(frame => frame.method === 'serverRequest/resolved' && frame.params.threadId === threadId));
    assert.equal(records('events.jsonl').filter(row => row.event_id === event.event_id).length, 1);
    assert.equal(response.answered_by.harness, harness);
    assert.equal(response.answered_by.session_id, upstream);
    log('passed', { caseName, capturedOnce: true,
      behavior: response.answer.behavior, answeredByHarness: response.answered_by.harness,
      answeredByExpectedSession: response.answered_by.session_id === upstream, output, exactText });
  } catch (error) {
    console.error(error.stack);
    process.exitCode = 1;
  } finally {
    clearTimeout(deadline);
    client?.close();
    for (const proc of children) proc.kill();
  }
})();
