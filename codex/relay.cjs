#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const env = { ...process.env };
if (env.CODEX_THREAD_ID) delete env.CLAUDE_CODE_SESSION_ID;
const child = spawnSync(process.execPath, [path.join(__dirname, '..', 'relay.js'), ...process.argv.slice(2)], {
  env, stdio: 'inherit', windowsHide: true,
});
process.exitCode = child.status ?? 1;
