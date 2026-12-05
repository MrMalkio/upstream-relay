---
name: relay
description: Upstream Relay between Claude Code and Codex sessions. Use when told to name, set, change or remove a session's upstream (parent); when creating or launching a child session that should report to this session; when this session is an upstream and has to pick up, read or answer questions, approval requests or plan approvals from other sessions; or when asked which sessions exist, what they are working on, or what was asked and answered.
---

# Relay (Claude Code)

The relay lets one session (the **upstream**, or parent) see and answer the prompts of other sessions (its **children**), across Claude Code and Codex. A session with no upstream is not affected in any way: skip this skill unless one of the cases below applies.

Commands are written `relay <command>` below. That is the `relay` command when Upstream Relay is installed with npm; otherwise use `node <path to the relay clone>/relay.js <command>`. Inside a session the relay knows which session it is from `CLAUDE_CODE_SESSION_ID`.

## Name this session's upstream

- `relay upstream claude:<session id>` or `relay upstream codex:<thread id>`: set or change it, at any point in the session. Prompts from then on are relayed. Requests still open when you change it move to the new upstream.
- `relay upstream`: show it. `relay upstream --remove`: clear it.
- `relay goal "<one line on what this session is for>"`: tells the parent what this session is working on. Set it when the upstream is named.
- When the person says "your upstream is <session>" and gives a title instead of an id, find the id with `relay sessions`.

## Leave prelays (progress notes)

A session with an upstream should leave a prelay at meaningful moments (finding, milestone, change of plan, blocker): `relay prelay "<one or two lines>"`. Prelays are temporary (24 h by default, `--ttl-hours N`). Each request this session raises carries the ids and text of its last three prelays, so the parent knows where the work stands and not just what the goal is. `relay prelay` with no text lists the current ones.

## Create a child that reports to this session

Give the child this session as its upstream when it starts:

- **Claude Code CLI:** start it with the environment variable `RELAY_UPSTREAM=claude:<this session id>` (and optionally `RELAY_GOAL="<its task>"`). The relay's SessionStart hook registers it. Alternatively pick its id yourself with `--session-id <uuid>` and run `relay register claude <uuid> claude <this id>` before starting it.
- **Codex CLI:** the same `RELAY_UPSTREAM` / `RELAY_GOAL` environment variables, with the relay's Codex SessionStart hook installed.
- **Any other launcher** (desktop app sessions, cloud tasks): put this line at the top of the child's brief: *"First run: `relay upstream claude:<this session id>` and `relay goal "<task>"`."* (`relay-codex` instead of `relay` if the child is Codex.)

This session's id is `$CLAUDE_CODE_SESSION_ID`.

## Act as an upstream

A relayed request is also a notification. Answering through the relay is one way. If this session has other means over the child, such as computer use with the child's window open in an app, it may handle the prompt there instead, in whatever way it sees fit. Whichever answer reaches the child's prompt first is the one used.

1. Pick up requests: start `relay wait --timeout 3600` as a background task. The session is woken when a request arrives. After handling it, start the wait again. `relay inbox` lists what is pending at any time, and pending requests are also shown when the person sends a message here.
2. Each request shows the child's name, goal, branch, first and latest prompt and recent prelays, then the question (with every option) or the approval request, then the exact command to answer it.
3. For more context: `relay sessions` lists every known session with its goal, status and upstream. `relay ledger --source <id>` shows what that child asked before and how it was answered.
4. Answer:
   - Question: `relay answer <event id> --answers '{"1":["Blue"],"2":["Small","Large"]}'`. Use option labels or your own text; multi-select takes several strings. `--text "..."` is shorthand for a single question.
   - Approval or plan approval: `relay answer <event id> --allow` or `--deny --message "reason"`.

   The first answer applied by the child's harness wins. A deny message reaches the child as a tool error, not as an instruction from the person: to give the child instructions beyond the decision, send it a message.
