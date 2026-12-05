const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { approvalOf, relayCli, routeFor, waitSeconds } = require('./relay-cli.cjs');
const { transcriptContext } = require('./codex-context.cjs');

function makeEvent(kind, sessionId, turnId, cwd, captureId, payload) {
  if (![sessionId, turnId, cwd, captureId].every(value => typeof value === 'string' && value)) {
    return null;
  }
  const eventId = ['codex', sessionId, kind, turnId, captureId]
    .map(encodeURIComponent).join(':');
  return {
    v: 1,
    event_id: eventId,
    kind,
    source: { harness: 'codex', session_id: sessionId, cwd },
    payload,
    created_at: new Date().toISOString(),
  };
}

function captureQuestion(sessionId, turnId, cwd, itemId, questions) {
  if (!Array.isArray(questions) || questions.length === 0 ||
      !questions.every(question => typeof question?.question === 'string' && question.question.trim())) {
    return null;
  }
  return makeEvent('question', sessionId, turnId, cwd, itemId, { questions });
}

function captureHook(input) {
  if (!input || typeof input.tool_name !== 'string') return null;
  const { session_id, turn_id, cwd, hook_event_name, tool_name, tool_input, tool_use_id } = input;

  if (hook_event_name === 'PermissionRequest') {
    return makeEvent('approval', session_id, turn_id, cwd, randomUUID(), { tool_name, tool_input });
  }
  if (hook_event_name === 'PreToolUse' && tool_name === 'request_user_input') {
    return captureQuestion(session_id, turn_id, cwd, tool_use_id, tool_input?.questions);
  }
  return null;
}

function captureServerRequest(message, cwd) {
  if (message?.method !== 'item/tool/requestUserInput' || message.id == null) return null;
  const { threadId, turnId, itemId, questions } = message.params ?? {};
  return captureQuestion(threadId, turnId, cwd, itemId, questions);
}

async function runHook(sinkArgs) {
  let input;
  try { input = JSON.parse(readFileSync(0, 'utf8')); } catch { return; }
  const envelope = captureHook(input);
  if (!envelope) return;
  if (!sinkArgs.length || sinkArgs[0].startsWith('--')) {
    const { values } = parseArgs({ args: sinkArgs, options: {
      relay: { type: 'string' }, home: { type: 'string' }, wait: { type: 'string' },
    } });
    const relay = relayCli(values);
    if (!relay.routeFor(envelope.source.session_id)) return;
    if (values.wait === undefined) return relay.ingest({ ...envelope, context: transcriptContext(input) });
    if (envelope.kind !== 'approval') return;
    const seconds = waitSeconds(values.wait);
    await relay.ingest({ ...envelope, context: transcriptContext(input) });
    const decision = approvalOf(await relay.answerFor(envelope, seconds));
    if (decision && relay.routeFor(envelope.source.session_id)) console.log(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision },
    }));
    return;
  }

  const homeIndex = sinkArgs.indexOf('--home');
  const home = homeIndex < 0 ? undefined : sinkArgs[homeIndex + 1];
  if (!routeFor(envelope.source.session_id, { relay: sinkArgs[0], home })) return;

  const result = spawnSync(process.execPath, sinkArgs, {
    input: JSON.stringify({ ...envelope, context: transcriptContext(input) }) + '\n',
    stdio: ['pipe', 'ignore', 'ignore'],
    timeout: 2000,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) throw new Error('Relay sink failed');
}

module.exports = { captureHook, captureServerRequest };

if (require.main === module) {
  runHook(process.argv.slice(2)).catch(() => {
    process.stderr.write('Upstream relay could not capture this Codex event.\n');
  });
}
