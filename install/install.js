#!/usr/bin/env node
// Upstream Relay setup: adds the relay hooks and skills to Claude Code and/or Codex for the current user.
//
//   node install/install.js              set up both Claude Code and Codex (whichever is installed)
//   node install/install.js --claude     Claude Code only
//   node install/install.js --codex      Codex only
//   node install/install.js --dry-run    show what would change, change nothing
//
// Safe to run again: hooks that already point at a relay are left alone. Settings files are backed up first.
const fs = require('fs'), path = require('path'), os = require('os');

const repo = path.resolve(__dirname, '..');
const home = os.homedir();
const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const only = ['--claude', '--codex'].filter(f => args.includes(f));
const want = h => only.length === 0 || only.includes('--' + h);
const q = p => '"' + p.replace(/\\/g, '/') + '"';
const relay = q(path.join(repo, 'relay.js'));
const capture = q(path.join(repo, 'codex', 'codex-capture.cjs'));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const log = m => console.log((dry ? '[dry run] ' : '') + m);

function readJson(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  return text.trim() ? JSON.parse(text) : {};
}

function addHooks(file, entries) {
  const cfg = readJson(file);
  cfg.hooks = cfg.hooks || {};
  let changed = 0;
  for (const [event, entry] of entries) {
    const list = cfg.hooks[event] = cfg.hooks[event] || [];
    const present = JSON.stringify(list).match(/relay\.js|codex-capture\.cjs/);
    if (present) { log(`${event}: a relay hook is already there, left as is`); continue; }
    list.push(entry); changed++;
    log(`${event}: added ${entry.hooks[0].command}`);
  }
  if (!changed || dry) return;
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak-relay-${stamp}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  log(`saved ${file}` + (fs.existsSync(`${file}.bak-relay-${stamp}`) ? ` (backup: ${path.basename(file)}.bak-relay-${stamp})` : ''));
}

function copySkill(from, to) {
  log(`skill: ${to}`);
  if (dry) return;
  try { if (fs.lstatSync(to).isSymbolicLink()) fs.unlinkSync(to); } catch {}
  fs.mkdirSync(to, { recursive: true });
  fs.copyFileSync(path.join(from, 'SKILL.md'), path.join(to, 'SKILL.md'));
}

const hook = (command, timeout, matcher) => ({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command, timeout }] });

if (want('claude') && (only.length || fs.existsSync(path.join(home, '.claude')))) {
  console.log('\nClaude Code');
  addHooks(path.join(home, '.claude', 'settings.json'), [
    ['PermissionRequest', hook(`node ${relay} hook claude`, 600, '*')],
    ['SessionStart', hook(`node ${relay} session-start claude`, 10, '^(startup|resume)$')],
    ['UserPromptSubmit', hook(`node ${relay} prompt-hook`, 10)],
  ]);
  copySkill(path.join(repo, 'skills', 'claude', 'relay'), path.join(home, '.claude', 'skills', 'relay'));
}

if (want('codex') && (only.length || fs.existsSync(path.join(home, '.codex')))) {
  console.log('\nCodex');
  addHooks(path.join(home, '.codex', 'hooks.json'), [
    ['SessionStart', hook(`node ${relay} session-start codex`, 5)],
    ['PermissionRequest', hook(`node ${capture} --wait 30`, 60)],
    ['PreToolUse', hook(`node ${capture}`, 15, '^request_user_input$')],
  ]);
  copySkill(path.join(repo, 'skills', 'codex', 'relay'), path.join(home, '.agents', 'skills', 'relay'));
  console.log('Codex asks you to review new hooks the first time it sees them. Approve the relay hooks there.');
}

console.log('\nOptional: retry undelivered requests every 5 minutes.');
if (process.platform === 'win32') {
  console.log(`  schtasks /create /tn "Relay flush" /sc minute /mo 5 /tr "wscript.exe \\"${path.join(repo, 'tools', 'flush-hidden.vbs')}\\""`);
} else {
  console.log(`  crontab -e, then add:  */5 * * * * node ${relay} flush`);
}
console.log('\nRestart open Claude Code and Codex sessions so they load the hooks.');
