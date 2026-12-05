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
