const { spawn } = require('node:child_process');
const { readFileSync } = require('node:fs');
const readline = require('node:readline');
const { parseArgs } = require('node:util');
const { captureServerRequest } = require('./codex-capture.cjs');
const { threadContext, userMessage } = require('./codex-context.cjs');
const { approvalOf, relayCli, waitSeconds } = require('./relay-cli.cjs');

const approvalMethods = new Map([
  ['item/commandExecution/requestApproval', 'commandExecution'],
  ['item/fileChange/requestApproval', 'fileChange'],
  ['item/permissions/requestApproval', 'request_permissions'],
  ['execCommandApproval', 'execCommandApproval'],
  ['applyPatchApproval', 'applyPatchApproval'],
]);

function captureRequest(frame, cwd, questionsOnly = false) {
  const question = captureServerRequest(frame, cwd);
  if (question) return question;
  const toolName = approvalMethods.get(frame.method);
  const params = frame.params ?? {};
  const sessionId = params.threadId ?? params.conversationId;
  const turnId = params.turnId ?? params.callId;
  if (questionsOnly || !toolName || frame.id == null || !sessionId || !turnId || !cwd) return null;
  const key = ['codex', sessionId, 'approval', turnId, params.approvalId ?? params.itemId ?? params.callId, frame.id];
  return {
    v: 1, event_id: key.map(encodeURIComponent).join(':'), kind: 'approval',
    source: { harness: 'codex', session_id: sessionId, cwd },
    payload: { tool_name: toolName, tool_input: params },
    created_at: new Date().toISOString(),
  };
}

function questionResult(questions, answer) {
  if (answer?.kind !== 'question') return null;
  if (answer.behavior === 'deny') {
    return answer.answers === undefined && (answer.message === undefined || typeof answer.message === 'string') ?
      { answers: {} } : null;
  }
  if (answer.behavior !== undefined && answer.behavior !== 'allow') return null;
  const map = answer.answers;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
  const entries = [];
  for (const [key, value] of Object.entries(map)) {
    if (!Array.isArray(value) || !value.every(text => typeof text === 'string')) return null;
    const ordinal = /^Q?([1-9][0-9]*)$/.exec(key);
    const positioned = ordinal && questions[Number(ordinal[1]) - 1];
    const matches = positioned ? [positioned] :
      questions.filter(question => [question.id, question.question, question.header].includes(key));
    if (matches.length !== 1 || entries.some(([id]) => id === matches[0].id)) return null;
    entries.push([matches[0].id, { answers: value }]);
  }
  return { answers: Object.fromEntries(entries) };
}

function responseFor(frame, answer) {
  const { method, params } = frame;
  if (method === 'item/tool/requestUserInput') return questionResult(params.questions, answer);
  if (!approvalMethods.has(method)) return null;
  const approval = approvalOf(answer);
  if (!approval) return null;
  const allow = approval.behavior === 'allow';
  if (method === 'item/permissions/requestApproval') {
    const requested = params.permissions;
    if (allow && (!requested || typeof requested !== 'object' || Array.isArray(requested))) return null;
    const permissions = allow ? Object.fromEntries(
      ['network', 'fileSystem'].filter(key => requested[key] != null).map(key => [key, requested[key]]),
    ) : {};
    return { permissions, scope: 'turn' };
  }
  if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
    return { decision: allow ? 'approved' : { denied: { rejection: approval.message ?? 'Declined' } } };
  }
  const decision = allow ? 'accept' : 'decline';
  if (Array.isArray(params.availableDecisions) && !params.availableDecisions.includes(decision)) return null;
  return { decision };
}

async function connect({ url, codex = process.env.RELAY_CODEX_BIN ?? 'codex' }) {
  let transport;
  let write;
  let close;
  let read;
  let disconnected;
  let connectTimer;
  const closed = new Promise(resolve => { disconnected = resolve; });
  if (url) {
    transport = new WebSocket(url);
    write = frame => transport.send(frame);
    close = () => transport.close();
    transport.addEventListener('close', disconnected, { once: true });
    read = receive => transport.addEventListener('message', event => receive(event.data));
    try {
      await new Promise((resolve, reject) => {
        transport.addEventListener('open', resolve, { once: true });
        transport.addEventListener('error', () => reject(new Error('Cannot connect to App Server')), { once: true });
        connectTimer = setTimeout(() => reject(new Error('App Server connection timed out')), 10000);
      });
    } catch (error) {
      close();
      throw error;
    } finally { clearTimeout(connectTimer); }
  } else {
    transport = spawn(codex, ['app-server', 'proxy'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    transport.on('error', disconnected);
    transport.on('close', disconnected);
    transport.stdin.on('error', disconnected);
    write = frame => transport.stdin.write(frame + '\n');
    close = () => transport.kill();
    read = receive => readline.createInterface({ input: transport.stdout }).on('line', receive);
  }

  let counter = 0;
  const requests = new Map();
  const handlers = new Set();
  const send = value => write(JSON.stringify(value));
  function call(method, params) {
    const id = `relay-${++counter}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        requests.delete(id);
        reject(new Error(`${method} timed out`));
      }, 15000);
      requests.set(id, { resolve, reject, timer });
      send({ id, method, params });
    });
  }
  read(raw => {
    let frame;
    try { frame = JSON.parse(raw); } catch { return; }
    if (frame.method) {
      for (const handler of handlers) handler(frame);
      return;
    }
    const request = requests.get(frame.id);
    if (!request) return;
    clearTimeout(request.timer);
    requests.delete(frame.id);
    if (frame.error) request.reject(new Error(frame.error.message));
    else request.resolve(frame.result);
  });
  closed.then(() => {
    for (const request of requests.values()) {
      clearTimeout(request.timer);
      request.reject(new Error('App Server disconnected'));
    }
    requests.clear();
  });
  try {
    await call('initialize', { clientInfo: { name: 'upstream-relay', version: '1' }, capabilities: { experimentalApi: true } });
    send({ method: 'initialized' });
  } catch (error) {
    close();
    throw error;
  }
  return { call, close, closed, send, handlers };
}

async function watch(client, options) {
  const relay = relayCli(options);
  const threadId = options.thread;
  if (!relay.routeFor(threadId)) return;
  const seconds = waitSeconds(options.wait ?? '120');
  const { thread } = await client.call('thread/read', { threadId, includeTurns: false });
  const observed = {};
  const pending = new Map();
  const stop = id => {
    pending.get(id)?.controller.abort();
    pending.delete(id);
  };
  client.handlers.add(frame => {
    const { params = {}, method, id } = frame;
    if ((params.threadId ?? params.conversationId) !== threadId) return;
    if (method === 'item/completed') {
      const prompt = userMessage(params.item);
      if (prompt) {
        observed.first_prompt ??= prompt;
        observed.latest_prompt = prompt;
      }
    }
    if (method === 'serverRequest/resolved') return stop(params.requestId);
    if (method === 'thread/closed' || method === 'turn/completed') {
      for (const [requestId, entry] of pending) {
        if (method === 'thread/closed' || entry.turnId === params.turn?.id) stop(requestId);
      }
    }
    if (!relay.routeFor(threadId)) return;
    const event = captureRequest(frame, params.cwd ?? thread.cwd, options['questions-only']);
    if (!event || pending.has(id)) return;
    const controller = new AbortController();
    pending.set(id, { controller, turnId: params.turnId });
    (async () => {
      let snapshot = thread;
      try { snapshot = (await client.call('thread/read', { threadId, includeTurns: true })).thread; } catch {}
      if (controller.signal.aborted || !relay.routeFor(threadId)) return;
      await relay.ingest({ ...event, context: threadContext(snapshot, observed) });
      if (controller.signal.aborted) return;
      const answer = await relay.answerFor(event, seconds, controller.signal);
      if (controller.signal.aborted || !answer || !relay.routeFor(threadId)) return;
      const result = responseFor(frame, answer);
      if (result) client.send({ id, result });
      else process.stderr.write('Relay answer shape does not match the pending Codex request.\n');
    })().catch(() => {
      if (!controller.signal.aborted) process.stderr.write('Relay could not process a pending Codex request.\n');
    }).finally(() => {
      if (pending.get(id)?.controller === controller) pending.delete(id);
    });
  });
  try {
    await client.call('thread/resume', { threadId, excludeTurns: true });
    console.log(`Watching Codex thread ${threadId}`);
    await client.closed;
  } finally {
    for (const id of pending.keys()) stop(id);
  }
}

async function notify(client, { thread: threadId }) {
  const text = readFileSync(0, 'utf8');
  if (!text.trim()) throw new Error('Expected the rendered relay request on stdin');
  const { thread } = await client.call('thread/resume', { threadId, excludeTurns: true });
  if (thread.status?.type !== 'idle') {
    process.exitCode = 3;
    return;
  }
  await client.call('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] });
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      thread: { type: 'string' }, url: { type: 'string' }, codex: { type: 'string' },
      home: { type: 'string' }, relay: { type: 'string' }, wait: { type: 'string' },
      'questions-only': { type: 'boolean' },
    },
  });
  const [mode] = positionals;
  if (!values.thread || positionals.length !== 1 || !['watch', 'notify'].includes(mode)) {
    throw new Error('Use watch or notify with --thread ID and optionally --url URL');
  }
  if (mode === 'watch' && !relayCli(values).routeFor(values.thread)) return;
  const client = await connect(values);
  try {
    if (mode === 'watch') await watch(client, values);
    else await notify(client, values);
  } finally { client.close(); }
}

module.exports = { captureRequest, connect, responseFor, watch };
if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
