---
name: relay
description: Upstream Relay between Codex and Claude Code sessions. Use to set, change or remove this session's upstream (parent) and goal, leave prelay progress notes, launch a child that reports to this session, pick up and answer a child's question or approval request, or look up relay sessions and their request history.
---

# Relay (Codex)

The relay lets one session (the **upstream**, or parent) see and answer the prompts of other sessions (its **children**), across Codex and Claude Code. A session with no upstream is not affected in any way: skip this skill unless one of the cases below applies.

Commands are written `relay <command>` below. In Codex, run them as `relay-codex <command>` when Upstream Relay is installed with npm, otherwise as `node <path to the relay clone>/codex/relay.cjs <command>`. This wrapper uses this thread's `CODEX_THREAD_ID`, even if the Codex process inherited a Claude session variable from whatever launched it.

## Name this session's upstream

- `relay upstream codex:<thread id>` or `relay upstream claude:<session id>`: set or change it at any point. Requests still open move to the new upstream. `relay upstream` shows it; `relay upstream --remove` clears it.
- `relay goal "<one line on what this session is for>"`: tells the parent what this session is working on.
- If you are given a session title instead of an id, find the id with `relay sessions`.

## Leave prelays (progress notes)

`relay prelay "<one or two lines>"` at meaningful moments (finding, milestone, change of plan, blocker). Notes expire after 24 hours by default (`--ttl-hours N`). The three most recent notes go with each request this session raises.

## Create a child that reports to this session

Start the child with `RELAY_UPSTREAM=codex:<this thread id>` (and optionally `RELAY_GOAL="<its task>"`). The relay's SessionStart hook registers it, in Claude Code and in Codex. For launchers that cannot set environment variables, put `relay upstream codex:<this thread id>` at the top of the child's brief. This thread's id is `$CODEX_THREAD_ID`.

For a Codex child, the round trip (answering while the child's own prompt stays open) needs the child to run against a shared App Server (`codex --remote`) with the relay watcher attached. See `docs/codex-interactions.md` in the relay repository. Without it, the optional `PermissionRequest` hook can still answer approvals before the local prompt opens.

## Act as an upstream

A relayed request is also a notification. You can answer through the relay, or handle the child's prompt directly if you have access to it. The first answer applied by the child's harness wins.

1. `relay inbox` lists pending requests, with the child's name, goal, branch, prompts and recent prelays, the question or approval, and the exact answer command.
2. `relay sessions` lists every known session; `relay ledger --source <id>` shows what a child asked before and how it was answered.
3. Answer:
   - Question: `relay answer <event id> --answers '{"1":["Blue"]}'` (option labels or your own text; several strings for multi-select), or `--text "..."` for a single question.
   - Approval: `relay answer <event id> --allow` or `--deny --message "reason"`.

To give the child instructions beyond the decision, send it a message.

## Auto-approve routine child requests

When children raise many routine approvals (test runs, `git diff --check`, `gh pr list`, lane-to-lane messages), let the relay allow them for you instead of answering each one. Do not write a watcher script on top of `relay wait`; set a policy:

```
relay policy set --id lanes --cwd-prefix "C:\path\to\project" --harness codex --allow-tools Bash,mcp__codex_app__send_message_to_thread
```

- **What it allows:** approvals only, from children of this thread whose working folder is the `--cwd-prefix` folder or inside it (repeat the flag for several folders), using a listed tool. `--harness` limits it to Codex or Claude Code children. Tools are exact names, a prefix ending in `*` (`mcp__codex_app__*`), or `*` for any tool except plan approvals (`ExitPlanMode` is only allowed when named).
- **What it never allows:** questions (they always reach this thread); and any request whose body matches a deny pattern. The built-in deny list always applies: `gh pr merge`, push to main or master, force push, `reset --hard`, `rm -rf`, `Remove-Item -Recurse`, `git clean`, `--admin`, `chirp.env`, `DPAPI`, `.sqlite`, `credential`, `secret`. Add your own with `--deny-pattern <regex>` (repeatable, case-insensitive).
- **What is checked:** only the request itself (the tool input shown after `Request:`), never the child's prompts, goal or progress notes, so a brief saying "no pushing main" does not block a routine `gh pr list`. Folders are compared as plain text (slashes and letter case don't matter on Windows), never as patterns.
- **When it applies:** as soon as the child raises the request, so the child is not kept waiting, and again in `relay inbox` and `relay wait` for requests raised before the policy existed. Both list what was auto-allowed since the last check.
- **Record:** every auto-answer is in `relay ledger`, marked `by auto:<policy id>`.
- **Manage:** `relay policy list`, `relay policy remove <id>`, `relay policy check <event id>` (explains why a request was or was not covered, without answering it). `--ttl-hours N` makes a policy expire. Setting a policy with an existing `--id` replaces it. Run `policy set` inside this thread (it belongs to this thread as upstream), or pass `--for codex:<id>`.

Keep allow lists narrow. A policy answers on your behalf; anything you would want to read first belongs outside it.
