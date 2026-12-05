---
name: relay
description: Upstream Relay between Claude Code and Codex sessions. Use when told to name, set, change or remove a session's upstream (parent); when creating or launching a child session that should report to this session; when this session is an upstream and has to pick up, read or answer questions, approval requests or plan approvals from other sessions; or when asked which sessions exist, what they are working on, or what was asked and answered.
---

# Relay

The relay lets one session (the **upstream**, or parent) see and answer the prompts of other sessions (its **children**), across Claude Code and Codex. A session with no upstream is not affected in any way: skip this skill unless one of the cases below applies.

All commands: `node "C:/Users/mrmal/le dev/Relay/relay.js" <command>`, written `relay <command>` below. Inside a session, the relay knows which session it is (`CLAUDE_CODE_SESSION_ID` or `CODEX_THREAD_ID`).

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
- **Codex CLI:** the same `RELAY_UPSTREAM` / `RELAY_GOAL` environment variables (see codex/ for the Codex start hook).
- **Any other launcher** (desktop app sessions, cloud tasks): put this line at the top of the child's brief: *"First run: `node "C:/Users/mrmal/le dev/Relay/relay.js" upstream claude:<this session id>` and `... goal "<task>"`."*

This session's id is `$CLAUDE_CODE_SESSION_ID` (Claude) or `$CODEX_THREAD_ID` (Codex).

## Codex

- Use `node "C:/Users/mrmal/le dev/Relay/codex/relay.cjs" <command>` as `relay` in Codex. It uses `CODEX_THREAD_ID` even if the Codex process inherited a Claude session variable. The same `upstream`, `goal`, `prelay`, `sessions`, `ledger`, `inbox`, and `answer` commands apply.
- Relay's `.codex/hooks.json` wires `SessionStart` to `node relay.js session-start codex`. Add the same entry with the absolute relay path to other child projects where launch handoff is needed. A launcher sets `RELAY_UPSTREAM` and optionally `RELAY_GOAL` before starting Codex. For a remote TUI, set these on the App Server process that runs the child hooks.
- For round trips while the local prompt remains usable, start the child on a shared App Server and run the watcher after the child has an upstream. See `docs/codex-interactions.md` under the Relay checkout for `--remote` and watcher setup. The optional Codex approval hook can decide before the local prompt opens.
- Codex requests include the thread name, branch, first and latest user prompt when the harness has them, and the relay goal if set. `relay sessions` uses the Codex session index for names. A session whose live status is unavailable is shown as `unknown`.

## Act as an upstream

A relayed request is also a notification. Answering through the relay is one way. If this session has other means over the child, such as computer use with the child's window open in an app, it may handle the prompt there instead, in whatever way it sees fit. Whichever answer reaches the child's prompt first is the one used.

1. Pick up requests:
   - **Claude:** start `relay wait --timeout 3600` as a background task. The session is woken when a request arrives. After handling it, start the wait again.
   - **Codex, or any time:** `relay inbox`.
2. Each request shows the child's name, goal, branch, first and latest prompt, then the question (with every option) or the approval request, then the exact command to answer it.
3. For more context: `relay sessions` lists every known session with its goal, status and upstream. `relay ledger --source <id>` shows what that child asked before and how it was answered.
4. Answer:
   - Question: `relay answer <event id> --answers '{"1":["Blue"],"2":["Small","Large"]}'`. Use option labels or your own text; multi-select takes several strings. `--text "..."` is shorthand for a single question.
   - Approval or plan approval: `relay answer <event id> --allow` or `--deny --message "reason"`.

   For an already open prompt, the first answer applied by the harness wins. The pre-prompt Codex approval hook applies a relay decision before asking locally. To give the child instructions beyond the decision, send it a message.
