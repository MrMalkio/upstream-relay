#!/usr/bin/env node
// Upstream Relay — shared registry, capture hook, and delivery for Claude Code and Codex.
//
//   node relay.js register <child_harness> <child_session_id> <upstream_harness> <upstream_session_id> [--by <who>]
//   node relay.js unregister <child_harness> <child_session_id>
//   node relay.js list
//   node relay.js upstream <claude|codex>:<id> | --remove      (inside a session: name or clear its own upstream)
//   node relay.js goal "<what this session is for>"            (inside a session: say what it is working on)
//   node relay.js prelay "<progress note>" [--ttl-hours N]       (inside a session: leave a short temporary progress note)
//   node relay.js sessions [--json]                             (every known session, its goal, status and upstream)
//   node relay.js ledger [--source <id>]                        (what was asked and how it was answered)
//   node relay.js session-start <harness>   (SessionStart hook: registers RELAY_UPSTREAM given at launch)
//   node relay.js answer <event_id> --allow | --deny [--message M] | --answers '<json>' | --text 'T'
//   node relay.js answer-for <event_id> [--timeout s]           (block until answered; prints the answer)
//   node relay.js wait | inbox                                  (upstream: pick up pending requests)
//   node relay.js policy set --cwd-prefix <dir> [--harness h] --allow-tools <list> [--deny-pattern re]... | list | remove <id> | check <event_id>
//                                                               (upstream: auto-allow routine child approvals)
//   node relay.js hook <harness>        (PermissionRequest hook: copies the prompt upstream, waits for an answer, returns it; no route = no-op)
//   node relay.js ingest               (stdin: one v1 event from another capture, e.g. codex-capture.cjs)
//   node relay.js flush                 (deliver queued events; safe to run any time)
//   node relay.js mark-delivered <event_id> [note]  (reconcile an event confirmed in the upstream transcript)
//   node relay.js status                (events and their latest delivery state)
//   node relay.js version
//
// Files (RELAY_HOME, default <project>/state):
//   routes.json       { "<harness>:<child_session_id>": { upstream:{harness,session_id}, registered_by, registered_at } }
//   events.jsonl      append-only captured events
//   deliveries.jsonl  append-only delivery attempts, keyed by event_id
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const hi = process.argv.indexOf('--home');
if (hi >= 0) { process.env.RELAY_HOME = process.argv[hi + 1]; process.argv.splice(hi, 2); }
const HOME = process.env.RELAY_HOME || path.join(__dirname, 'state');
const ROUTES = path.join(HOME, 'routes.json');
const EVENTS = path.join(HOME, 'events.jsonl');
const DELIV = path.join(HOME, 'deliveries.jsonl');
const LOCK = path.join(HOME, 'flush.lock');
const ANSWERS = path.join(HOME, 'answers.jsonl');
const GOALS = path.join(HOME, 'goals.json');          // { "<harness>:<id>": { goal, set_by, at } }
const HARNESSES = ['claude', 'codex'];
const MAX_ATTEMPTS = Number(process.env.RELAY_MAX_ATTEMPTS || 288); // ~24h at 5 min
const CLAUDE_BIN = process.env.RELAY_CLAUDE_BIN || (process.platform === 'win32' ? 'claude.cmd' : 'claude');

if (process.argv[2] !== 'session-start' || process.env.RELAY_UPSTREAM) fs.mkdirSync(HOME, { recursive: true });
let CODEX_BIN_CACHED;
const codexBin = () => CODEX_BIN_CACHED || (CODEX_BIN_CACHED = process.env.RELAY_CODEX_BIN || findBundledCodex() || 'codex');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const readLines = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const append = (f, o) => fs.appendFileSync(f, JSON.stringify(o) + '\n');
const now = () => new Date().toISOString();
const key = (h, id) => `${h}:${id}`;

// The desktop app bundles a newer Codex than the npm CLI; the older CLI is refused for current models.
// WindowsApps can't be listed, so resolve the install folder through the Appx package and cache it.
function findBundledCodex() {
  if (process.platform !== 'win32') return null;
  const cache = path.join(HOME, 'codex-bin.txt');
  try { const p = fs.readFileSync(cache, 'utf8').trim(); if (p && fs.existsSync(p)) return p; } catch {}
  try {
    const r = spawnSync('powershell', ['-NoProfile', '-Command', '(Get-AppxPackage OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation'], { encoding: 'utf8', timeout: 20000, windowsHide: true });
    const p = path.join((r.stdout || '').trim(), 'app', 'resources', 'codex.exe');
    if ((r.stdout || '').trim() && fs.existsSync(p)) { fs.writeFileSync(cache, p); return p; }
  } catch {}
  return null;
}
function writeRoutes(r) { const tmp = ROUTES + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(r, null, 2)); fs.renameSync(tmp, ROUTES); }
function checkHarness(h) { if (!HARNESSES.includes(h)) throw new Error(`harness must be one of ${HARNESSES.join(', ')}: ${h}`); }
const sourceKey = ev => key(ev.source.harness, ev.source.session_id);
const sameSession = (left, right) =>
  left != null && right != null && left.harness === right.harness && left.session_id === right.session_id;

// ---------- registry ----------
function register(ch, cid, uh, uid, by, quiet = false) {
  checkHarness(ch); checkHarness(uh);
  if (!cid || !uid) throw new Error('child and upstream session ids are required');
  if (ch === uh && cid === uid) throw new Error('a session cannot be its own upstream');
  const r = readJson(ROUTES, {});
  const k = key(ch, cid), prev = r[k];
  r[k] = { upstream: { harness: uh, session_id: uid }, registered_by: by || process.env.USERNAME || 'unknown', registered_at: now() };
  writeRoutes(r);
  if (!quiet) console.log(`${prev ? 'updated' : 'registered'} ${k} -> ${uh}:${uid}`);
}
function unregister(ch, cid) {
  const r = readJson(ROUTES, {}), k = key(ch, cid);
  if (!r[k]) return console.log(`no route for ${k}`);
  delete r[k]; writeRoutes(r); console.log(`removed ${k}`);
}

// ---------- session context ----------
// What a parent needs to answer well: who the child is and what it is working on.
const clip = (t, n = 400) => t == null ? null : (t = String(t).replace(/\s+/g, ' ').trim()).length > n ? t.slice(0, n) + '…' : t;
function userText(m) {
  const c = m && m.message && m.message.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c) && !c.some(x => x.type === 'tool_result')) return c.filter(x => x.type === 'text').map(x => x.text).join(' ') || null;
  return null;
}
function claudeContext(transcriptPath, sid) {
  const ctx = { title: null, first_prompt: null, latest_prompt: null };
  try {
    for (const line of fs.readFileSync(transcriptPath, 'utf8').split('\n')) {
      if (!line) continue; let j; try { j = JSON.parse(line); } catch { continue; }
      if (j.type === 'custom-title' && j.customTitle) ctx.title = j.customTitle;
      else if (j.type === 'agent-name' && j.agentName && !ctx.title) ctx.title = j.agentName;
      else if (j.type === 'user' && !j.isSidechain && !j.isMeta) { const t = userText(j); if (t && !t.startsWith('<')) { if (!ctx.first_prompt) ctx.first_prompt = clip(t); ctx.latest_prompt = clip(t); } }
    }
  } catch {}
  if (!ctx.title) { const live = liveClaudeSessions().find(x => x.sessionId === sid); if (live && live.name) ctx.title = live.name; }
  return ctx;
}
function gitBranch(cwd) {
  try { const r = spawnSync('git', ['-C', cwd, 'branch', '--show-current'], { encoding: 'utf8', timeout: 5000, windowsHide: true }); return r.status === 0 ? r.stdout.trim() || null : null; } catch { return null; }
}
function liveClaudeSessions() {
  const dir = path.join(require('os').homedir(), '.claude', 'sessions'); const out = [];
  try { for (const f of fs.readdirSync(dir)) if (f.endsWith('.json')) { try { const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); let alive = false; try { process.kill(j.pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; } if (alive) out.push(j); } catch {} } } catch {}
  return out;
}
function goalOf(harness, id) { const g = readJson(GOALS, {})[key(harness, id)]; return g ? g.goal : null; }
// Prelays: short, temporary progress notes a session leaves for whoever may have to answer for it later.
// Each has an id; a request carries the ids of the session's last 3 live prelays, and shows their text.
const PRELAYS = path.join(HOME, 'prelays');
const PRELAY_TTL_H = Number(process.env.RELAY_PRELAY_TTL_HOURS || 24);
function prelaysOf(harness, id, n = 3) {
  return readLines(path.join(PRELAYS, `${harness}__${id}.jsonl`)).filter(p => Date.parse(p.expires_at) > Date.now()).slice(-n);
}
function prelayCmd(args) {
  const me = whoami(args);
  const ttlI = args.indexOf('--ttl-hours'); const ttl = ttlI >= 0 ? Number(args[ttlI + 1]) : PRELAY_TTL_H;
  const text = args.filter((x, i) => !x.startsWith('--') && !['--session', '--harness', '--ttl-hours'].includes(args[i - 1])).join(' ').trim();
  if (!text) { const p = prelaysOf(me.harness, me.session_id, 10); return console.log(p.length ? p.map(x => `${x.at}  ${x.id}  ${x.text}`).join('\n') : 'no current prelays'); }
  fs.mkdirSync(PRELAYS, { recursive: true });
  const f = path.join(PRELAYS, `${me.harness}__${me.session_id}.jsonl`);
  const keep = readLines(f).filter(p => Date.parse(p.expires_at) > Date.now()).slice(-19); // expired ones drop; at most 20 kept
  const p = { id: 'pr-' + crypto.randomBytes(4).toString('hex'), session: key(me.harness, me.session_id), text: clip(text, 600), at: now(), expires_at: new Date(Date.now() + ttl * 3600000).toISOString() };
  fs.writeFileSync(f, keep.concat(p).map(x => JSON.stringify(x)).join('\n') + '\n');
  console.log(`prelay ${p.id} saved (expires ${p.expires_at})`);
}
function sessionContext(harness, sid, extra = {}) {
  const pre = prelaysOf(harness, sid, 3);
  return { ...extra, goal: goalOf(harness, sid) || extra.goal || null, prelays: pre.map(p => p.id), prelay_notes: pre.map(p => ({ id: p.id, at: p.at, text: p.text })) };
}

// ---------- capture ----------
function hook(harness) {
  checkHarness(harness);
  let raw = ''; try { raw = fs.readFileSync(0, 'utf8'); } catch {}
  let h; try { h = JSON.parse(raw); } catch { return; }
  if (h.hook_event_name && h.hook_event_name !== 'PermissionRequest') return; // only real human prompts
  const sid = h.session_id; if (!sid) return;
  const route = readJson(ROUTES, {})[key(harness, sid)];
  if (!route) return; // unregistered: send nothing
  const kind = h.tool_name === 'AskUserQuestion' || h.tool_name === 'request_user_input' ? 'question' : 'approval';
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify([harness, sid, h.prompt_id || h.turn_id || '', h.tool_name, h.tool_input])).digest('hex').slice(0, 16);
  // Guard against the same hook being registered in several settings files firing for one prompt.
  const recent = readLines(EVENTS).slice(-50).find(e => e.fingerprint === fingerprint && Date.now() - Date.parse(e.created_at) < 5000);
  if (recent) return;
  const capture_id = crypto.randomUUID();
  const ev = {
    v: 1,
    event_id: `${kind}:${harness}:${sid}:${capture_id}`,
    kind, fingerprint,
    source: { harness, session_id: sid, cwd: h.cwd || null, prompt_id: h.prompt_id || null, turn_id: h.turn_id || null, permission_mode: h.permission_mode || null },
    upstream: route.upstream,
    context: sessionContext(harness, sid, { ...claudeContext(h.transcript_path, sid), branch: h.cwd ? gitBranch(h.cwd) : null }),
    payload: kind === 'question' ? { questions: (h.tool_input && h.tool_input.questions) || h.tool_input, tool_input_raw: h.tool_input } : { tool_name: h.tool_name, tool_input: h.tool_input, permission_suggestions: h.permission_suggestions || null },
    created_at: now(),
  };
  enqueue(ev);
  // Round trip: wait for an answer from the upstream while the child's own prompt stays on screen.
  // First answer wins: if the person answers at the child first, whatever this prints later is ignored.
  const waitS = Number(process.env.RELAY_WAIT || 590);
  if (waitS > 0) {
    const a = waitForAnswer(ev.event_id, waitS, key(harness, sid)); // stops if the route is removed
    if (a) process.stdout.write(JSON.stringify(toClaudeDecision(ev, a.answer)));
  }
}
function sleepMs(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function firstAnswer(eventId) { return readLines(ANSWERS).find(a => a.event_id === eventId) || null; }
function waitForAnswer(eventId, seconds, source) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    if (source && !readJson(ROUTES, {})[source]?.upstream) return null;
    const a = firstAnswer(eventId);
    if (a) return a;
    if (Date.now() > end) return null;
    sleepMs(500);
  }
}
// Map a relay answer to Claude Code's PermissionRequest hook output.
function toClaudeDecision(ev, ans) {
  const out = d => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } });
  if (ans.behavior === 'deny') return out({ behavior: 'deny', ...(ans.message ? { message: ans.message } : {}) });
  if (ev.kind === 'question') {
    const qs = questionsOf(ev);
    const answers = {};
    for (const [i, q] of qs.entries()) {
      const v = pickAnswer(ans.answers || {}, q, i);
      if (v != null) answers[q.question] = v.join(', ');
    }
    return out({ behavior: 'allow', updatedInput: { ...ev.payload.tool_input_raw || { questions: qs }, answers } });
  }
  return out({ behavior: 'allow', ...(ans.updatedInput ? { updatedInput: ans.updatedInput } : {}) });
}
function questionsOf(ev) { const q = ev.payload.questions; return Array.isArray(q) ? q : [q]; }
// Answers may be keyed by number ("1"), question id, header, or full question text.
function pickAnswer(map, q, i) {
  for (const k of [String(i + 1), 'Q' + (i + 1), q.id, q.header, q.question]) if (k != null && map[k] != null) return [].concat(map[k]).map(String);
  return null;
}
function enqueue(ev) {
  append(EVENTS, ev);
  append(DELIV, { event_id: ev.event_id, status: 'queued', attempt: 0, at: now() });
  // A routine approval covered by the upstream's auto-allow policy is answered now, before anyone is woken.
  const pol = matchingPolicy(ev);
  if (pol) return autoAllow(ev, pol);
  if (!process.env.RELAY_NO_FLUSH) {
    const c = spawn(process.execPath, [__filename, ...(process.env.RELAY_HOME ? ['--home', process.env.RELAY_HOME] : []), 'flush'], { detached: true, stdio: 'ignore', windowsHide: true });
    c.unref();
  }
}
// Ingest a v1 event built by another harness's capture (e.g. codex-capture.cjs). stdin: one JSON event.
function ingest() {
  const ev = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (ev.v !== 1 || !ev.event_id || !['question', 'approval'].includes(ev.kind) || !ev.source) throw new Error('not a v1 relay event');
  checkHarness(ev.source.harness);
  const route = readJson(ROUTES, {})[key(ev.source.harness, ev.source.session_id)];
  if (!route) return; // unregistered: send nothing
  if (readLines(EVENTS).some(e => e.event_id === ev.event_id)) return; // already captured
  enqueue({ ...ev, upstream: route.upstream, context: sessionContext(ev.source.harness, ev.source.session_id, ev.context || {}), created_at: ev.created_at || now() });
}

// ---------- message ----------
function render(ev) {
  const s = ev.source;
  const head = `[Upstream Relay] ${ev.kind === 'question' ? 'Question' : 'Approval request'} from ${s.harness} session ${s.session_id}${s.cwd ? ` (cwd ${s.cwd})` : ''}, captured ${ev.created_at}. Event ${ev.event_id}.`;
  const c = ev.context || {};
  const ctxLines = [
    c.title && `Session: ${c.title}`, c.goal && `Goal: ${c.goal}`, c.branch && `Branch: ${c.branch}`,
    c.first_prompt && `Started with: ${c.first_prompt}`, c.latest_prompt && c.latest_prompt !== c.first_prompt && `Latest request: ${c.latest_prompt}`,
    ...(c.prelay_notes || []).map(p => `Progress (${p.at}, ${p.id}): ${p.text}`),
  ].filter(Boolean).join('\n');
  let body;
  if (ev.kind === 'question') {
    const qs = Array.isArray(ev.payload.questions) ? ev.payload.questions : [ev.payload.questions];
    body = qs.map((q, i) => {
      if (typeof q === 'string') return `Q${i + 1}: ${q}`;
      const opts = (q.options || []).map(o => `   - ${o.label}${o.description ? `: ${o.description}` : ''}`).join('\n');
      return `Q${i + 1}${q.header ? ` [${q.header}]` : ''}: ${q.question}${q.multiSelect ? ' (multi-select)' : ''}${opts ? '\n' + opts : ''}`;
    }).join('\n');
  } else {
    body = `Tool: ${ev.payload.tool_name}\nRequest:\n${JSON.stringify(ev.payload.tool_input, null, 2)}`;
  }
  const cmd = `node "${__filename}"${process.env.RELAY_HOME ? ` --home "${HOME}"` : ''} answer ${ev.event_id}`;
  const how = ev.kind === 'question'
    ? `To answer, run:\n  ${cmd} --answers '{"1":["<option label or your own text>"]${questionsOf(ev).length > 1 ? ',"2":["..."]' : ''}}'\n(multi-select: several strings in the array; free text is allowed in place of an option)\nor decline the question: ${cmd} --deny`
    : `To answer, run one of:\n  ${cmd} --allow\n  ${cmd} --deny [--message "reason"]`;
  const foot = `The child's own prompt is still open too; whichever answer arrives first is the one used. You can answer with the command above or handle it any other way you have (for example in the child's own window).`;
  return `${head}${ctxLines ? '\n' + ctxLines : ''}\n\n${body}\n\n${how}\n${foot}`;
}

// ---------- delivery adapters ----------
// Each returns { status: 'delivered' | 'busy' | 'error', detail }
function deliverClaude(sid, text) {
  const ag = spawnSync(CLAUDE_BIN, ['agents', '--json'], { encoding: 'utf8', shell: process.platform === 'win32', timeout: 30000 });
  let live = [];
  try { live = JSON.parse(ag.stdout); } catch { return { status: 'error', detail: 'claude agents --json unreadable' }; }
  const hit = live.find(a => a.sessionId === sid);
  // A live session (any status) cannot be safely resumed from the CLI: -p would run a parallel
  // turn on the same transcript, and --bg --resume starts a copy. Keep it queued.
  if (hit) return { status: 'inbox', detail: `live ${hit.kind} session, status ${hit.status}${hit.waitingFor ? ' (' + hit.waitingFor + ')' : ''}` };
  {
    const r = spawnSync(CLAUDE_BIN, ['-p', '--resume', sid, '--output-format', 'json'], {
      input: text, encoding: 'utf8', shell: process.platform === 'win32', timeout: 600000,
    });
    let j = null; try { j = JSON.parse(r.stdout); } catch {}
    if (!j) return { status: 'error', detail: (r.stderr || r.stdout || '').slice(0, 300) };
    if (j.session_id !== sid) return { status: 'error', detail: `resumed into ${j.session_id}, not ${sid}` };
    if (j.is_error) return { status: 'error', detail: String(j.result).slice(0, 300) };
    return { status: 'delivered', detail: `claude -p --resume ok; reply: ${String(j.result).slice(0, 200)}` };
  }
}
function deliverCodex(tid, text) {
  const r = spawnSync(codexBin(), ['exec', 'resume', '--skip-git-repo-check', tid, '-'], {
    input: text, encoding: 'utf8', timeout: 600000, cwd: HOME,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  if (/already has an active writer/.test(out)) return { status: 'busy', detail: 'thread held by another writer (Codex app or running turn)' };
  if (r.status === 0) return { status: 'delivered', detail: 'codex exec resume ok' };
  return { status: 'error', detail: out.split('\n').filter(l => /ERROR|Error/.test(l)).slice(-2).join(' | ').slice(0, 300) };
}
const ADAPTERS = { claude: deliverClaude, codex: deliverCodex };

// ---------- flush ----------
function latestStates() {
  const st = {};
  for (const d of readLines(DELIV)) st[d.event_id] = d;
  return st;
}
function flush() {
  // Lock holds the owner's pid; a lock whose owner is gone (killed with its hook) is taken over.
  let fd;
  const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  try { fd = fs.openSync(LOCK, 'wx'); } catch {
    const owner = Number(fs.readFileSync(LOCK, 'utf8')) || 0;
    if (owner && alive(owner) && Date.now() - fs.statSync(LOCK).mtimeMs < 30 * 60000) return console.log(`another flush is running (pid ${owner})`);
    try { fs.unlinkSync(LOCK); fd = fs.openSync(LOCK, 'wx'); } catch { return console.log('could not take flush lock'); }
  }
  fs.writeSync(fd, String(process.pid));
  try {
    const st = latestStates();
    for (const ev of readLines(EVENTS)) {
      const s = st[ev.event_id];
      const up = readJson(ROUTES, {})[sourceKey(ev)]?.upstream;
      if (!s || !up || firstAnswer(ev.event_id)) continue;
      const sameTarget = sameSession(s.to || ev.upstream, up);
      if (sameTarget && (s.status === 'delivered' || s.status === 'failed')) continue;
      if (sameTarget && s.status === 'inbox' && !process.argv.includes('--retry-inbox')) continue;
      const res = ADAPTERS[up.harness](up.session_id, render(ev));
      const attempt = (sameTarget ? s.attempt : 0) + 1;
      const status = firstAnswer(ev.event_id) || res.status === 'delivered' ? 'delivered' :
        res.status === 'inbox' ? 'inbox' : attempt >= MAX_ATTEMPTS ? 'failed' : 'queued';
      append(DELIV, { event_id: ev.event_id, status, attempt, at: now(), to: up, result: res.status, detail: res.detail });
      console.log(`${ev.event_id} -> ${up.harness}:${up.session_id}: ${res.status} (${res.detail})`);
    }
  } finally { fs.closeSync(fd); try { fs.unlinkSync(LOCK); } catch {} }
}
function status() {
  const st = latestStates();
  const routes = readJson(ROUTES, {});
  const answered = new Set(readLines(ANSWERS).map(a => a.event_id));
  for (const ev of readLines(EVENTS)) {
    const up = routes[sourceKey(ev)]?.upstream;
    const latest = st[ev.event_id];
    const s = sameSession(latest?.to || ev.upstream, up) ? latest : undefined;
    const target = up ? key(up.harness, up.session_id) : 'unrouted';
    const state = answered.has(ev.event_id) ? 'answered' : up ? s?.status || 'queued' : 'unrouted';
    console.log(`${ev.created_at}  ${ev.kind.padEnd(8)} ${sourceKey(ev)} -> ${target}  ${state} (attempts ${s?.attempt || 0})${s?.detail ? '  ' + s.detail : ''}`);
  }
}

// ---------- answers and upstream inbox ----------
function answer(eventId, args) {
  const ev = readLines(EVENTS).find(e => e.event_id === eventId);
  if (!ev) throw new Error('no such event: ' + eventId);
  const flag = f => args.includes(f), val = f => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
  let ans;
  if (flag('--deny')) ans = { behavior: 'deny', ...(val('--message') ? { message: val('--message') } : {}) };
  else if (ev.kind === 'approval') {
    if (!flag('--allow')) throw new Error('approval needs --allow or --deny');
    ans = { behavior: 'allow' };
    if (val('--updated-input')) ans.updatedInput = JSON.parse(val('--updated-input'));
  } else {
    let map;
    if (val('--answers')) map = JSON.parse(val('--answers'));
    else if (val('--text')) map = { 1: [val('--text')] };
    else throw new Error('question needs --answers <json>, --text <text>, or --deny');
    // shape check only: every question must get at least one non-empty string
    for (const [k, v] of Object.entries(map)) if (!(typeof v === 'string' || (Array.isArray(v) && v.every(x => typeof x === 'string')))) throw new Error(`answer for "${k}" must be a string or an array of strings`);
    const qs = questionsOf(ev), norm = {};
    qs.forEach((q, i) => { const v = pickAnswer(map, q, i); if (!v || !v.length || v.some(x => !x.trim())) throw new Error(`no answer for question ${i + 1}: ${q.question}`); norm[String(i + 1)] = v; });
    ans = { behavior: 'allow', answers: norm };
  }
  ans.kind = ev.kind;
  const prior = firstAnswer(eventId);
  const by = { harness: process.env.CLAUDE_CODE_SESSION_ID ? 'claude' : process.env.CODEX_THREAD_ID ? 'codex' : 'unknown', session_id: process.env.CLAUDE_CODE_SESSION_ID || process.env.CODEX_THREAD_ID || null, user: process.env.USERNAME || null };
  append(ANSWERS, { event_id: eventId, answer: ans, answered_by: by, at: now(), superseded: !!prior });
  console.log(prior ? `recorded, but event already had an answer from ${prior.at}; the first answer is the one used` : `answer recorded for ${eventId}`);
}
function answerFor(eventId, args) {
  const i = args.indexOf('--timeout');
  const followsRoute = args.includes('--follow-route');
  const event = followsRoute ? readLines(EVENTS).find(ev => ev.event_id === eventId) : null;
  if (followsRoute && !event) { process.exitCode = 3; return; }
  const a = waitForAnswer(eventId, i >= 0 ? Number(args[i + 1]) : 590, event && sourceKey(event));
  if (!a) { process.exitCode = 3; return; }
  console.log(JSON.stringify(a));
}
function whoami(args) {
  const i = args.indexOf('--session'), j = args.indexOf('--harness');
  const session_id = i >= 0 ? args[i + 1] : process.env.CLAUDE_CODE_SESSION_ID || process.env.CODEX_THREAD_ID;
  const harness = j >= 0 ? args[j + 1] : process.env.CLAUDE_CODE_SESSION_ID ? 'claude' : 'codex';
  if (!session_id) throw new Error('cannot tell which session this is; pass --harness and --session');
  return { harness, session_id };
}
function pendingFor(me) {
  const answered = new Set(readLines(ANSWERS).map(a => a.event_id));
  // Follow the child's CURRENT route: an upstream named or changed after a request was captured still gets it.
  const routes = readJson(ROUTES, {});
  return readLines(EVENTS).filter(e =>
    sameSession(routes[sourceKey(e)]?.upstream, me) && !answered.has(e.event_id));
}
const SEEN = path.join(HOME, 'seen.jsonl');
function markSeen(ev, me) {
  append(SEEN, { event_id: ev.event_id, by: me, at: now() });
  const previous = latestStates()[ev.event_id];
  const attempt = sameSession(previous?.to || ev.upstream, me) ? previous?.attempt || 0 : 0;
  append(DELIV, { event_id: ev.event_id, status: 'delivered', attempt, at: now(), to: me, detail: 'picked up by upstream inbox' });
}
function inbox(args) {
  const me = whoami(args); autoAllowPending(me);
  const auto = autoReport(me), p = pendingFor(me);
  if (auto) console.log(auto + '\n' + '-'.repeat(60));
  if (!p.length) return console.log('no pending requests');
  for (const ev of p) { console.log(render(ev) + '\n' + '-'.repeat(60)); markSeen(ev, me); }
}
// Blocks until a pending request for this upstream arrives that it has not seen, prints it, exits.
// Run it as a background task in a Claude session: the session is woken when it exits.
// Requests covered by this upstream's auto-allow policies are answered without waking it; they are
// listed (once) when it next wakes.
function wait(args) {
  const me = whoami(args), i = args.indexOf('--timeout'), end = Date.now() + (i >= 0 ? Number(args[i + 1]) : 3600) * 1000;
  for (;;) {
    autoAllowPending(me);
    const seen = new Set(readLines(SEEN).filter(x => sameSession(x.by, me)).map(x => x.event_id));
    const p = pendingFor(me).filter(e => !seen.has(e.event_id));
    const timedOut = Date.now() > end;
    if (p.length || timedOut) { const auto = autoReport(me); if (auto) console.log(auto + '\n' + '-'.repeat(60)); }
    if (p.length) { for (const ev of p) { console.log(render(ev) + '\n' + '-'.repeat(60)); markSeen(ev, me); } return; }
    if (timedOut) { console.log('no new requests (timeout)'); process.exitCode = 3; return; }
    sleepMs(1000);
  }
}
// UserPromptSubmit hook for an upstream Claude session: adds unseen pending requests as context.
function promptHook() {
  let h = {}; try { h = JSON.parse(fs.readFileSync(0, 'utf8')); } catch {}
  if (!h.session_id) return;
  const me = { harness: 'claude', session_id: h.session_id };
  autoAllowPending(me);
  const seen = new Set(readLines(SEEN).filter(x => sameSession(x.by, me)).map(x => x.event_id));
  const p = pendingFor(me).filter(e => !seen.has(e.event_id));
  if (!p.length) return;
  p.forEach(ev => markSeen(ev, me));
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: p.map(render).join('\n\n') } }));
}

// ---------- auto-allow policies ----------
// An upstream can let routine approvals from its children through without being woken:
//   relay policy set --cwd-prefix <path> [--harness codex|claude] --allow-tools <list> [--deny-pattern <regex>]...
// Only approvals are ever auto-answered (questions always reach the upstream), only when the child's
// cwd is the prefix folder or inside it, the tool is listed, and no deny pattern matches the request
// itself (the tool input; never the child's prompts or other context). Every auto-answer is recorded
// in answers.jsonl with answered_by.auto = "auto:<policy id>".
const POLICIES = path.join(HOME, 'policies.json');   // { "<id>": { id, upstream, cwd_prefixes, harness, allow_tools, deny_patterns, ... } }
// Always applied, on top of a policy's own --deny-pattern list. Case-insensitive.
const DEFAULT_DENY = [
  '\\bgh\\s+pr\\s+merge\\b',
  '\\bpush\\b[^\\n;|&]*?\\s\\+?(?:HEAD:)?(?:refs/heads/)?(?:main|master)\\b',   // push to main
  '\\bpush\\b[^\\n;|&]*(?:--force|\\s-f\\b|\\s\\+[\\w/])',                     // force push
  '\\breset\\s+--hard\\b',
  '\\brm\\s+(?:-\\w+\\s+)*-\\w*(?:r\\w*f|f\\w*r)',                              // rm -rf / -fr
  'Remove-Item\\b[^\\n;|]*-Recurse',
  '\\bgit\\s+clean\\b',
  '--admin\\b',
  'chirp\\.env', 'DPAPI', '\\.sqlite', 'credential', 'secret',
];
const PLAN_TOOLS = ['ExitPlanMode']; // plan approvals are decisions: only auto-allowed when named, never by "*"
const readPolicies = () => readJson(POLICIES, {});
const livePolicy = p => !p.expires_at || Date.parse(p.expires_at) > Date.now();
// Paths compare as plain strings, never as regexes: forward slashes, no trailing slash, and on Windows
// case-insensitive with /c/... read as c:/...
function normPath(p) {
  if (p == null || p === '') return null;
  let s = String(p).replace(/\\/g, '/');
  if (process.platform === 'win32' || /^[a-z]:\//i.test(s)) s = s.replace(/^\/([a-z])\//i, '$1:/').toLowerCase();
  return s.replace(/\/+$/, '') || '/';
}
function underPrefix(cwd, prefix) {
  const c = normPath(cwd), p = normPath(prefix);
  return !!c && !!p && (c === p || c.startsWith(p.endsWith('/') ? p : p + '/'));
}
const toolAllowed = (list, name) => list.some(t => t === '*' ? !PLAN_TOOLS.includes(name) : t.endsWith('*') ? String(name).startsWith(t.slice(0, -1)) : t === name);
// The request body only: the tool input as rendered after "Request:", plus every string in it unescaped.
function requestTexts(input) {
  const leaves = [];
  const walk = v => { if (typeof v === 'string') leaves.push(v); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { leaves.push(k); walk(x); } };
  walk(input);
  return [JSON.stringify(input ?? null, null, 2), leaves.join('\n')];
}
// Why a policy does or does not cover an event. { ok, reason }
function policyVerdict(p, ev) {
  const up = readJson(ROUTES, {})[sourceKey(ev)]?.upstream || ev.upstream;
  if (ev.kind !== 'approval') return { ok: false, reason: 'questions always reach the upstream' };
  if (!livePolicy(p)) return { ok: false, reason: `expired ${p.expires_at}` };
  if (!sameSession(p.upstream, up)) return { ok: false, reason: `policy belongs to ${p.upstream.harness}:${p.upstream.session_id}, not this request's upstream` };
  if (p.harness && p.harness !== ev.source.harness) return { ok: false, reason: `child harness is ${ev.source.harness}, policy covers ${p.harness}` };
  if (!p.cwd_prefixes.some(x => underPrefix(ev.source.cwd, x))) return { ok: false, reason: `child cwd ${ev.source.cwd || '(unknown)'} is not under ${p.cwd_prefixes.join(' or ')}` };
  const tool = ev.payload && ev.payload.tool_name;
  if (!toolAllowed(p.allow_tools, tool)) return { ok: false, reason: `tool ${tool} is not in ${p.allow_tools.join(',')}` };
  const texts = requestTexts(ev.payload.tool_input);
  for (const pat of DEFAULT_DENY.concat(p.deny_patterns || [])) {
    const re = new RegExp(pat, 'i');
    if (texts.some(t => re.test(t))) return { ok: false, reason: `request matches deny pattern /${pat}/` };
  }
  return { ok: true, reason: `${tool} under ${p.cwd_prefixes.join(' or ')}, no deny pattern matched` };
}
function matchingPolicy(ev) {
  if (ev.kind !== 'approval') return null;
  for (const p of Object.values(readPolicies())) { try { if (policyVerdict(p, ev).ok) return p; } catch {} }
  return null;
}
function autoAllow(ev, p) {
  if (firstAnswer(ev.event_id)) return;
  const tag = `auto:${p.id}`;
  append(ANSWERS, { event_id: ev.event_id, answer: { behavior: 'allow', kind: 'approval', auto: tag }, answered_by: { harness: 'policy', session_id: p.id, auto: tag, upstream: p.upstream }, at: now(), superseded: false });
  append(DELIV, { event_id: ev.event_id, status: 'delivered', attempt: 0, at: now(), to: p.upstream, detail: tag });
}
// Requests captured before a policy existed (or while it was missing) are caught here.
function autoAllowPending(me) { for (const ev of pendingFor(me)) { const p = matchingPolicy(ev); if (p) autoAllow(ev, p); } }
// Lists auto-answers for this upstream it has not been told about yet, then marks them seen.
function autoReport(me) {
  const seen = new Set(readLines(SEEN).filter(x => sameSession(x.by, me)).map(x => x.event_id));
  const done = readLines(ANSWERS).filter(a => a.answered_by && a.answered_by.harness === 'policy' && sameSession(a.answered_by.upstream, me) && !seen.has(a.event_id));
  if (!done.length) return '';
  const evs = new Map(readLines(EVENTS).map(e => [e.event_id, e]));
  const rows = done.map(a => { const ev = evs.get(a.event_id); append(SEEN, { event_id: a.event_id, by: me, at: now(), auto: a.answered_by.auto });
    return `  ${a.at}  ${a.answered_by.auto}  ${ev ? `${sourceKey(ev)}  ${ev.payload.tool_name}: ${clip(JSON.stringify(ev.payload.tool_input), 120)}` : a.event_id}`; });
  return `[Upstream Relay] Auto-allowed ${done.length} request(s) by policy since the last check (relay ledger shows them all):\n${rows.join('\n')}`;
}
function policyOwner(args) {
  const i = args.indexOf('--for');
  if (i >= 0) return parseRef(args[i + 1]);
  if (process.env.CLAUDE_CODE_SESSION_ID) return { harness: 'claude', session_id: process.env.CLAUDE_CODE_SESSION_ID };
  if (process.env.CODEX_THREAD_ID) return { harness: 'codex', session_id: process.env.CODEX_THREAD_ID };
  throw new Error('cannot tell which upstream owns this policy; run it inside the upstream session or pass --for <claude|codex>:<id>');
}
function policyCmd(args) {
  const [sub, ...rest] = args;
  const all = f => rest.flatMap((x, i) => x === f && rest[i + 1] != null ? [rest[i + 1]] : []);
  const one = f => all(f).pop();
  const ps = readPolicies();
  const show = p => `${p.id}  for ${p.upstream.harness}:${p.upstream.session_id}${livePolicy(p) ? '' : '  (EXPIRED)'}\n   cwd under: ${p.cwd_prefixes.join(' | ')}\n   child harness: ${p.harness || 'any'}   tools: ${p.allow_tools.join(',')}\n   extra deny: ${(p.deny_patterns || []).join('  ') || '(none; built-in list always applies)'}${p.expires_at ? '\n   expires: ' + p.expires_at : ''}`;
  const save = x => { const tmp = POLICIES + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(x, null, 2)); fs.renameSync(tmp, POLICIES); };
  if (sub === 'set') {
    const upstream = policyOwner(rest);
    const cwd_prefixes = all('--cwd-prefix').map(x => { x = x.replace(/^\/([a-z])\//i, process.platform === 'win32' ? '$1:/' : '/$1/'); return path.isAbsolute(x) ? x : path.resolve(x); });
    if (!cwd_prefixes.length) throw new Error('--cwd-prefix <folder> is required');
    const allow_tools = all('--allow-tools').flatMap(x => x.split(',')).map(x => x.trim()).filter(Boolean);
    if (!allow_tools.length) throw new Error('--allow-tools <Tool,Other,...> is required ("*" for any tool except plan approvals)');
    const harness = one('--harness') || null; if (harness) checkHarness(harness);
    const deny_patterns = all('--deny-pattern');
    for (const d of deny_patterns) { try { new RegExp(d, 'i'); } catch (e) { throw new Error(`bad --deny-pattern ${d}: ${e.message}`); } }
    const ttl = one('--ttl-hours');
    if (ttl != null && !(Number(ttl) >= 0)) throw new Error('--ttl-hours must be a number of hours');
    const id = one('--id') || 'pol-' + crypto.randomBytes(3).toString('hex');
    if (!/^[\w.-]+$/.test(id)) throw new Error('policy id may only use letters, digits, ".", "_" and "-"');
    const p = { id, upstream, cwd_prefixes, harness, allow_tools, deny_patterns, created_at: now(), created_by: process.env.USERNAME || null,
      ...(ttl != null ? { expires_at: new Date(Date.now() + Number(ttl) * 3600000).toISOString() } : {}) };
    const prev = ps[id]; ps[id] = p; save(ps);
    return console.log(`${prev ? 'updated' : 'saved'} policy ${id}\n${show(p)}`);
  }
  if (sub === 'list' || !sub) { const l = Object.values(ps); return console.log(l.length ? l.map(show).join('\n') : 'no policies'); }
  if (sub === 'remove') { if (!ps[rest[0]]) throw new Error('no such policy: ' + rest[0]); delete ps[rest[0]]; save(ps); return console.log('removed policy ' + rest[0]); }
  if (sub === 'check') {
    const ev = readLines(EVENTS).find(e => e.event_id === rest[0]); if (!ev) throw new Error('no such event: ' + rest[0]);
    const l = Object.values(ps); if (!l.length) return console.log('not auto-allowed: no policies');
    const v = l.map(p => [p.id, policyVerdict(p, ev)]), hit = v.find(([, x]) => x.ok);
    return console.log(`${hit ? `auto-allowed by ${hit[0]}` : 'not auto-allowed'}\n${v.map(([id, x]) => `  ${id}: ${x.ok ? 'covers it' : 'no'} (${x.reason})`).join('\n')}`);
  }
  throw new Error('usage: relay policy set|list|remove <id>|check <event id>');
}

// ---------- self-service: name an upstream, set a goal, directory, ledger ----------
function parseRef(r) { const m = /^(claude|codex):(.+)$/.exec(r || ''); if (!m) throw new Error('expected <claude|codex>:<session id>, got ' + r); return { harness: m[1], session_id: m[2] }; }
// Run inside a session: "relay upstream codex:<id>" names its upstream; "--remove" clears it; no argument shows it.
function upstreamCmd(args) {
  const me = whoami(args.filter((x, i) => !['--session', '--harness'].includes(args[i - 1]) || true));
  const target = args.find(x => /^(claude|codex):/.test(x));
  const r = readJson(ROUTES, {}), k = key(me.harness, me.session_id);
  if (args.includes('--remove')) return unregister(me.harness, me.session_id);
  if (!target) return console.log(r[k] ? `${k} -> ${r[k].upstream.harness}:${r[k].upstream.session_id}` : `${k} has no upstream (relay is inactive for it)`);
  const up = parseRef(target);
  register(me.harness, me.session_id, up.harness, up.session_id, `self:${me.harness}:${me.session_id}`);
}
function goalCmd(args) {
  const me = whoami(args); const text = args.filter((x, i) => !x.startsWith('--') && !['--session', '--harness'].includes(args[i - 1])).join(' ');
  const g = readJson(GOALS, {}); const k = key(me.harness, me.session_id);
  if (!text) return console.log(g[k] ? g[k].goal : 'no goal set');
  g[k] = { goal: text, set_by: k, at: now() }; fs.writeFileSync(GOALS, JSON.stringify(g, null, 2)); console.log(`goal set for ${k}`);
}
// SessionStart hook: if the launcher passed RELAY_UPSTREAM=<harness>:<id> (and optionally RELAY_GOAL), register this new session.
function sessionStart(harness) {
  const up = process.env.RELAY_UPSTREAM; if (!up) return;
  let h = {}; try { h = JSON.parse(fs.readFileSync(0, 'utf8')); } catch {}
  if (!h.session_id) return;
  const t = parseRef(up); const r = readJson(ROUTES, {}); const k = key(harness || 'claude', h.session_id);
  const existing = r[k]?.upstream;
  if (existing?.harness !== t.harness || existing?.session_id !== t.session_id) {
    register(harness || 'claude', h.session_id, t.harness, t.session_id, 'launch:RELAY_UPSTREAM', true);
  }
  if (process.env.RELAY_GOAL) { const g = readJson(GOALS, {}); if (!g[k]) { g[k] = { goal: process.env.RELAY_GOAL, set_by: 'launch:RELAY_GOAL', at: now() }; fs.writeFileSync(GOALS, JSON.stringify(g, null, 2)); } }
}
// Every session the relay knows about, with what it is doing.
function sessions() {
  const routes = readJson(ROUTES, {}), goals = readJson(GOALS, {}), rows = new Map();
  const add = (k, o) => rows.set(k, { ...(rows.get(k) || {}), ...o });
  for (const l of liveClaudeSessions()) add(key('claude', l.sessionId), { name: l.name || null, cwd: l.cwd, status: l.status ?? 'unknown', live: true });
  for (const [id, name] of require('./codex/codex-context.cjs').indexedThreads()) add(key('codex', id), { name });
  if (process.env.CODEX_THREAD_ID && !process.env.CLAUDE_CODE_SESSION_ID) {
    add(key('codex', process.env.CODEX_THREAD_ID), { status: 'active', live: true });
  }
  for (const [k, r] of Object.entries(routes)) { add(k, { upstream: `${r.upstream.harness}:${r.upstream.session_id}` }); add(key(r.upstream.harness, r.upstream.session_id), {}); }
  for (const [k, g] of Object.entries(goals)) add(k, { goal: g.goal });
  for (const ev of readLines(EVENTS)) { const k = key(ev.source.harness, ev.source.session_id); const c = ev.context || {}; add(k, { name: rows.get(k)?.name || c.title || null, cwd: rows.get(k)?.cwd || ev.source.cwd, last_request: ev.created_at, first_prompt: rows.get(k)?.first_prompt || c.first_prompt }); }
  const out = [...rows].map(([k, v]) => ({ session: k, name: null, goal: null, status: 'unknown', upstream: null, ...v }));
  if (process.argv.includes('--json')) return console.log(JSON.stringify(out, null, 2));
  for (const r of out) console.log(`${r.session}${r.name ? '  "' + r.name + '"' : ''}  [${r.status}]${r.upstream ? '  -> ' + r.upstream : ''}\n   ${r.goal ? 'goal: ' + r.goal : r.first_prompt ? 'started with: ' + clip(r.first_prompt, 160) : ''}${r.cwd ? '\n   cwd: ' + r.cwd : ''}`);
}
// What was asked and how it was answered, optionally for one source session.
function ledger(args) {
  const i = args.indexOf('--source'); const only = i >= 0 ? args[i + 1] : null;
  const ans = {}; for (const a of readLines(ANSWERS)) if (!ans[a.event_id]) ans[a.event_id] = a;
  for (const ev of readLines(EVENTS)) {
    if (only && ev.source.session_id !== only && key(ev.source.harness, ev.source.session_id) !== only) continue;
    const a = ans[ev.event_id], c = ev.context || {};
    const what = ev.kind === 'question' ? questionsOf(ev).map(q => q.question).join(' | ') : `${ev.payload.tool_name}: ${clip(JSON.stringify(ev.payload.tool_input), 120)}`;
    console.log(`${ev.created_at}  ${ev.kind}  ${ev.source.harness}:${ev.source.session_id}${c.title ? ' "' + c.title + '"' : ''}\n   asked: ${what}\n   ${a ? `answered ${a.at} by ${a.answered_by.auto || `${a.answered_by.harness}:${a.answered_by.session_id}`}: ${JSON.stringify(a.answer.answers || a.answer.behavior)}${a.answer.message ? ' (' + a.answer.message + ')' : ''}` : 'unanswered'}`);
  }
}

// ---------- cli ----------
const [cmd, ...a] = process.argv.slice(2);
try {
  if (cmd === 'register') { const bi = a.indexOf('--by'); register(a[0], a[1], a[2], a[3], bi >= 0 ? a[bi + 1] : null); }
  else if (cmd === 'unregister') unregister(a[0], a[1]);
  else if (cmd === 'list') console.log(JSON.stringify(readJson(ROUTES, {}), null, 2));
  else if (cmd === 'hook') hook(a[0]);
  else if (cmd === 'ingest') ingest();
  else if (cmd === 'answer') answer(a[0], a.slice(1));
  else if (cmd === 'answer-for') answerFor(a[0], a.slice(1));
  else if (cmd === 'inbox') inbox(a);
  else if (cmd === 'wait') wait(a);
  else if (cmd === 'prompt-hook') promptHook();
  else if (cmd === 'upstream') upstreamCmd(a);
  else if (cmd === 'goal') goalCmd(a);
  else if (cmd === 'prelay') prelayCmd(a);
  else if (cmd === 'policy') policyCmd(a);
  else if (cmd === 'session-start') sessionStart(a[0]);
  else if (cmd === 'sessions') sessions();
  else if (cmd === 'ledger') ledger(a);
  else if (cmd === 'flush') flush();
  else if (cmd === 'mark-delivered') {
    const prior = latestStates()[a[0]];
    append(DELIV, { event_id: a[0], status: 'delivered', attempt: prior?.attempt || 0, to: prior?.to, at: now(),
      detail: 'reconciled: ' + (a.slice(1).join(' ') || 'confirmed in upstream transcript') });
    console.log('marked ' + a[0]);
  }
  else if (cmd === 'status') status();
  else if (cmd === 'version' || cmd === '--version' || cmd === '-v') console.log(require('./package.json').version);
  else if (cmd === 'render') { const ev = readLines(EVENTS).find(e => e.event_id === a[0]); console.log(ev ? render(ev) : 'no such event'); }
  else { console.log(fs.readFileSync(__filename, 'utf8').split(/\r?\n/).slice(1, 28).join('\n')); process.exitCode = cmd ? 1 : 0; }
} catch (e) { console.error('relay: ' + e.message); process.exitCode = 1; }
