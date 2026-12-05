const { execFile } = require('node:child_process');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const run = promisify(execFile);
const defaultRelay = path.join(__dirname, '..', 'relay.js');

function routeFor(threadId, { relay = defaultRelay, home } = {}) {
  const routes = path.join(home || process.env.RELAY_HOME || path.join(path.dirname(relay), 'state'), 'routes.json');
  try { return JSON.parse(readFileSync(routes, 'utf8'))[`codex:${threadId}`]; } catch { return undefined; }
}

function relayCli({ relay = defaultRelay, home } = {}) {
  const prefix = [relay, ...(home ? ['--home', home] : [])];
  function call(args, { input, signal, timeout = 10000 } = {}) {
    const processResult = run(process.execPath, [...prefix, ...args], { signal, timeout, windowsHide: true });
    processResult.child.stdin.on('error', () => {});
    processResult.child.stdin.end(input);
    return processResult;
  }

  return {
    routeFor: threadId => routeFor(threadId, { relay, home }),
    async ingest(event) {
      await call(['ingest'], { input: JSON.stringify(event) + '\n' });
    },
    async answerFor(event, seconds, signal) {
      try {
        const { stdout } = await call(['answer-for', event.event_id, '--timeout', String(seconds), '--follow-route'], {
          timeout: (seconds + 5) * 1000, signal,
        });
        const record = JSON.parse(stdout);
        if (record?.event_id !== undefined && record.event_id !== event.event_id) return null;
        return record?.answer ?? record;
      } catch (error) {
        if (error.code === 3 || error.name === 'AbortError') return null;
        throw error;
      }
    },
  };
}

function approvalOf(answer) {
  if (answer?.kind !== 'approval' || !['allow', 'deny'].includes(answer.behavior) ||
      (answer.message !== undefined && typeof answer.message !== 'string')) return null;
  const { behavior, message } = answer;
  return behavior === 'deny' && message !== undefined ? { behavior, message } : { behavior };
}

function waitSeconds(input) {
  const value = Number(input);
  if (!Number.isSafeInteger(value) || value < 1 || value > 86400) {
    throw new Error('Expected a wait in integer seconds between 1 and 86400');
  }
  return value;
}

module.exports = { approvalOf, relayCli, routeFor, waitSeconds };
