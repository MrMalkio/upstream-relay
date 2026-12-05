// Deliver a message to a Codex thread through the running app-server (codex app-server proxy).
// Usage: node codex-send.js <threadId> <messageFile> [--wait]
// Refuses to start a turn if the thread already has one in progress.
const { spawn } = require('child_process');
const fs = require('fs');
const [threadId, msgFile] = process.argv.slice(2);
const wait = process.argv.includes('--wait');
const text = fs.readFileSync(msgFile, 'utf8');

const p = spawn('codex', ['app-server', 'proxy'], { shell: true });
let buf = '', id = 0;
const pending = new Map();
const reply = [];
function req(method, params) {
  return new Promise((res, rej) => {
    const i = ++id; pending.set(i, { res, rej });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n');
  });
}
function done(code, msg) { if (msg) console.log(msg); p.kill(); process.exit(code); }
let turnId = null;
p.stdout.on('data', c => {
  buf += c; let n;
  while ((n = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, n); buf = buf.slice(n + 1);
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.id != null && pending.has(m.id)) {
      const h = pending.get(m.id); pending.delete(m.id);
      m.error ? h.rej(m.error) : h.res(m.result);
    } else if (m.method) {
      if (process.env.RELAY_DEBUG) console.error('<<', line.slice(0, 300));
      const pr = m.params || {};
      if (m.method === 'item/completed' && pr.item && pr.item.type === 'agentMessage') reply.push(pr.item.text);
      if (m.method === 'turn/completed' && (!turnId || (pr.turn && pr.turn.id === turnId)))
        done(0, JSON.stringify({ status: 'completed', turnId, reply: reply.join('\n\n') }));
    }
  }
});
p.stderr.on('data', c => process.env.RELAY_DEBUG && process.stderr.write(c));

(async () => {
  try {
    await req('initialize', { clientInfo: { name: 'upstream-relay', version: '0.1.0' } });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n');
    const r = await req('thread/resume', { threadId, excludeTurns: false });
    const turns = (r.thread && r.thread.turns) || [];
    const last = turns[turns.length - 1];
    if (last && last.status === 'inProgress') return done(3, JSON.stringify({ status: 'busy', threadId }));
    const t = await req('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] });
    turnId = t.turn && t.turn.id;
    if (!wait) done(0, JSON.stringify({ status: 'delivered', turnId }));
  } catch (e) { done(2, JSON.stringify({ status: 'error', error: e })); }
})();
setTimeout(() => done(4, JSON.stringify({ status: 'timeout', turnId, reply: reply.join('\n\n') })), 580000);
