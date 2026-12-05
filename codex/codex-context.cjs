const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function readJsonLines(file) {
  if (!file) return [];
  let lines;
  try { lines = fs.readFileSync(file, 'utf8').split('\n'); } catch { return []; }
  return lines.flatMap(line => {
    if (!line) return [];
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

function codexHome(transcriptPath) {
  if (transcriptPath) {
    let dir = path.dirname(path.resolve(transcriptPath));
    while (path.dirname(dir) !== dir) {
      if (['sessions', 'archived_sessions'].includes(path.basename(dir))) return path.dirname(dir);
      dir = path.dirname(dir);
    }
  }
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

function indexedThreads(transcriptPath) {
  const seen = new Map();
  for (const row of readJsonLines(path.join(codexHome(transcriptPath), 'session_index.jsonl'))) {
    if (typeof row?.id === 'string' && typeof row.thread_name === 'string') seen.set(row.id, row.thread_name);
  }
  return seen;
}

function clip(value) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > 400 ? text.slice(0, 400) + '…' : text || null;
}

function userInput(content) {
  if (!Array.isArray(content)) return null;
  return clip(content.filter(part => part?.type === 'text' || part?.type === 'input_text')
    .map(part => part.text).join(' '));
}

function userMessage(item) {
  if (item?.type === 'userMessage' || item?.type === 'UserMessage') return userInput(item.content);
  return null;
}

function gitBranch(cwd, fallback) {
  if (cwd) {
    const result = spawnSync('git', ['-C', cwd, 'branch', '--show-current'], {
      encoding: 'utf8', timeout: 1500, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (result.status === 0) return clip(result.stdout);
  }
  return clip(fallback);
}

function transcriptContext(hook) {
  const title = indexedThreads(hook.transcript_path).get(hook.session_id);
  const prompts = [];
  let recordedBranch;
  for (const { type, payload } of readJsonLines(hook.transcript_path)) {
    if (type === 'session_meta') recordedBranch = payload?.git?.branch;
    if (type !== 'event_msg' || !payload) continue;
    const prompt = payload.type === 'user_message' ? clip(payload.message) :
      payload.type === 'item_completed' ? userMessage(payload.item) : null;
    if (prompt) prompts.push(prompt);
  }
  return { title: clip(title), first_prompt: prompts[0] ?? null, latest_prompt: prompts.at(-1) ?? null,
    branch: gitBranch(hook.cwd, recordedBranch) };
}

function threadContext(thread, observed) {
  const prompts = (thread.turns ?? []).flatMap(turn => (turn.items ?? []).map(userMessage)).filter(Boolean);
  return {
    title: clip(thread.name),
    first_prompt: prompts[0] ?? observed.first_prompt ?? null,
    latest_prompt: observed.latest_prompt ?? prompts.at(-1) ?? null,
    branch: gitBranch(thread.cwd, thread.gitInfo?.branch),
  };
}

module.exports = { indexedThreads, threadContext, transcriptContext, userMessage };
