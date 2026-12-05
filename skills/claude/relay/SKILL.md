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

## Auto-approve routine child requests

When children raise many routine approvals (test runs, `git diff --check`, `gh pr list`, lane-to-lane messages), let the relay allow them for you instead of waking this session for each one. Do not write a watcher script on top of `relay wait`; set a policy:

```
relay policy set --id stewart --cwd-prefix "C:\path\to\project" --harness codex --allow-tools Bash,mcp__codex_app__send_message_to_thread
```

- **What it allows:** approvals only, from children of this session whose working folder is the `--cwd-prefix` folder or inside it (repeat the flag for several folders), using a listed tool. `--harness` limits it to Codex or Claude Code children. Tools are exact names, a prefix ending in `*` (`mcp__codex_app__*`), or `*` for any tool except plan approvals (`ExitPlanMode` is only allowed when named).
- **What it never allows:** questions (they always reach this session); and any request whose body matches a deny pattern. The built-in deny list always applies: `gh pr merge`, push to main or master, force push, `reset --hard`, `rm -rf`, `Remove-Item -Recurse`, `git clean`, `--admin`, `chirp.env`, `DPAPI`, `.sqlite`, `credential`, `secret`. Add your own with `--deny-pattern <regex>` (repeatable, case-insensitive).
- **What is checked:** only the request itself (the tool input shown after `Request:`), never the child's prompts, goal or progress notes, so a brief saying "no pushing main" does not block a routine `gh pr list`. Folders are compared as plain text (slashes and letter case don't matter on Windows), never as patterns.
- **When it applies:** as soon as the child raises the request, so the child is not kept waiting, and again in `relay wait`, `relay inbox` and on your next message for requests raised before the policy existed. `relay wait` stays asleep for auto-allowed requests and wakes only for questions and anything the policy does not cover; when it wakes it lists what was auto-allowed since the last check.
- **Record:** every auto-answer is in `relay ledger`, marked `by auto:<policy id>`.
- **Manage:** `relay policy list`, `relay policy remove <id>`, `relay policy check <event id>` (explains why a request was or was not covered, without answering it). `--ttl-hours N` makes a policy expire. Setting a policy with an existing `--id` replaces it. Run `policy set` inside this session (it belongs to this session as upstream), or pass `--for claude:<id>`.

Keep allow lists narrow. A policy answers on your behalf; anything you would want to read first belongs outside it.
