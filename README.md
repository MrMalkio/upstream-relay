# Upstream Relay

**Version 0.0.1 · research preview** · Claude Code and Codex · Windows tested, Node.js 22 or later

Answer one agent session's questions and approval requests from another session.

Upstream Relay is a research preview component of [Chirp](https://www.chrrpr.com), a push-to-talk radio system for your agents: you handle their questions and talk with your agent sessions push-to-talk style.

When you run several agent sessions at once, each one stops and waits whenever it needs you: "Can I run this command?", "Which option do you want?", "Is this plan OK?". Upstream Relay sends those prompts to one session you choose, the **upstream** (the parent). You, or the agent in that session, answer there, and the answer goes back into the waiting session (the **child**). It works across harnesses: Claude Code to Claude Code, Codex to Codex, and either way between them.

- The child's own prompt stays open. If you answer it there first, that answer is used and the relayed copy is ignored.
- A session with no upstream is not affected at all. The relay checks, finds no route, and gets out of the way.
- You can name or change a session's upstream at any time.

## How it works

```mermaid
flowchart LR
  subgraph child["Child session (Claude Code or Codex)"]
    P["A prompt opens:<br/>question, approval or plan approval"]
  end
  P -- "1. the relay hook copies it,<br/>with the child's name, goal and progress" --> R[("Relay")]
  R -- "2. the upstream picks it up:<br/>background wait, inbox,<br/>or shown on your next message" --> U["Upstream session<br/>(Claude Code or Codex)"]
  U -- "3. relay answer ..." --> R
  R -- "4. the answer goes into<br/>the child's open prompt" --> P
  Y["You, at the child"] -. "or answer it there" .-> P
  U -. "or handle it in the child's window<br/>(for example with computer use)" .-> P
```

Whichever answer reaches the child's prompt first is the one used. Every answer is logged with who gave it.

## Install

1. **Get the code.**
   ```powershell
   git clone https://github.com/MrMalkio/upstream-relay.git
   cd upstream-relay
   ```
2. **Add the `relay` commands** (`relay` for Claude Code, `relay-codex` for Codex):
   ```powershell
   npm install -g .
   ```
3. **Add the hooks and skills** to Claude Code and Codex for your user. This backs up your settings first and is safe to run again:
   ```powershell
   node install/install.js
   ```
   Use `--claude` or `--codex` for just one, or `--dry-run` to see what it would change. If you prefer to edit settings yourself, copy from [install/claude-settings.example.json](https://github.com/MrMalkio/upstream-relay/blob/main/install/claude-settings.example.json) and [install/codex-hooks.example.json](https://github.com/MrMalkio/upstream-relay/blob/main/install/codex-hooks.example.json).
4. **Restart** any open Claude Code and Codex sessions so they load the hooks. Codex asks you to review new hooks the first time; approve the relay ones.
5. **Optional: retries.** If an upstream is busy, the relay retries later. The installer prints a command that runs those retries every 5 minutes (a Windows scheduled task, or a cron line elsewhere).

Check it worked: `relay version` prints `0.0.1`.

## Use it

### Give a session an upstream

```mermaid
flowchart TD
  A["A child needs an upstream"] --> B["When starting it:<br/>set RELAY_UPSTREAM=claude:&lt;parent id&gt;<br/>(or codex:&lt;parent id&gt;)"]
  A --> C["From inside the child, any time:<br/>relay upstream claude:&lt;parent id&gt;"]
  A --> D["From anywhere else:<br/>relay register claude &lt;child id&gt; codex &lt;parent id&gt;"]
  A --> E["Launcher can't set variables?<br/>Put the 'relay upstream ...' line<br/>at the top of the child's brief"]
```

- **The parent's id:** in Claude Code it is in `CLAUDE_CODE_SESSION_ID`; in Codex, `CODEX_THREAD_ID`. `relay sessions` lists every known session with its id, so you can also find it by name.
- **Say what the child is for:** `relay goal "Fix the login bug"`, or set `RELAY_GOAL` when starting it. The parent sees this with every request.
- **Change it:** run `relay upstream ...` again with the new parent. Requests still waiting move to the new parent.
- **Stop relaying:** `relay upstream --remove`.

The easiest way is to ask the agent. The relay skill ([Claude Code](https://github.com/MrMalkio/upstream-relay/blob/main/skills/claude/relay/SKILL.md), [Codex](https://github.com/MrMalkio/upstream-relay/blob/main/skills/codex/relay/SKILL.md)) teaches it these commands, so "your upstream is the session called Planning" or "start a child for the tests and make me its upstream" is enough.

### Answer from the upstream

Each request shows which session asked, what it is working on, its latest progress notes, the question with every option (or the command it wants to run), and the exact command to answer it.

| To | Run |
|---|---|
| See what is waiting | `relay inbox` |
| Be woken when something arrives (Claude Code) | `relay wait --timeout 3600` as a background task |
| Pick an option | `relay answer <event id> --answers '{"1":["Blue"]}'` |
| Pick several, or several questions | `relay answer <event id> --answers '{"1":["Small","Large"],"2":["Yes"]}'` |
| Give your own answer instead of an option | `relay answer <event id> --text "Use the staging database"` |
| Approve | `relay answer <event id> --allow` |
| Refuse | `relay answer <event id> --deny --message "Not on main"` |

In `--answers`, `"1"` means the first question; the values are option labels or your own words. To give the child further instructions, send it a normal message; a refusal message reaches the agent as an error, not as an instruction from you.

### Auto-approve routine requests

A busy parent can let routine approvals through without being woken:

```
relay policy set --cwd-prefix "C:\work\project" --harness codex --allow-tools Bash,mcp__codex_app__send_message_to_thread
```

Approvals from that parent's children working in that folder (or below it), for those tools, are allowed as soon as they are raised, unless the request itself matches a deny pattern. A built-in list always applies (`gh pr merge`, push to main, force push, `reset --hard`, `rm -rf`, `Remove-Item -Recurse`, `git clean`, `--admin`, `credential`, `secret`, and a few more); add your own with `--deny-pattern <regex>`. Only the request is checked, never the child's prompts. Questions are never auto-answered. `relay wait` stays asleep for what a policy allowed and lists it when it next wakes; `relay ledger` marks each one `auto:<policy id>`. `relay policy list | remove <id> | check <event id>` manage and explain policies; `--ttl-hours N` makes one expire.

### Keep the parent up to date

`relay prelay "Found the cause: the token expires early"` leaves a short progress note. Notes expire after 24 hours, and the latest three travel with every request, so the parent knows where the work stands, not just what the goal is.

### See what is going on

- `relay sessions`: every session the relay knows, with its goal, status and upstream.
- `relay ledger`: what each child asked and how it was answered. `--source <id>` for one child.
- `relay status`: requests and whether they were delivered.

## What can be relayed

| Prompt | Claude Code | Codex |
|---|---|---|
| Questions with options, multi-select, or your own text | ✅ | ✅ |
| Command, file and tool approvals | ✅ | ✅ |
| Plan approval | ✅ approve or refuse | n/a |
| MCP server forms (elicitation) | documented, not wired yet | documented, not wired yet |
| Folder trust and first-run screens | not visible to hooks | not visible to hooks |

Tested live on Windows on 2026-12-05 in every direction: Claude Code → Claude Code, Claude Code → Codex, Codex → Claude Code and Codex → Codex. Also tested: a session with no upstream sends nothing, an answer given at the child first wins, and changing the upstream moves open requests.

The full research on every prompt type in both harnesses and how each one is answered is in [interaction catalog](https://github.com/MrMalkio/upstream-relay/blob/main/docs/interaction-catalog.md), with Codex detail in [docs/codex-interactions.md](https://github.com/MrMalkio/upstream-relay/blob/main/docs/codex-interactions.md).

## Limits

- **Claude Code parent that is open right now:** the relay can't type into a running Claude Code window, so the parent picks requests up with `relay wait`, `relay inbox`, or when you next send it a message. A Claude Code parent that isn't running is resumed with the request.
- **Codex child open in the Codex desktop app:** the app keeps its prompts private. Approvals still go through the relay's hook, but for questions to be answered while the prompt stays open, start the Codex child against a shared App Server (`codex --remote`); see [docs/codex-interactions.md](https://github.com/MrMalkio/upstream-relay/blob/main/docs/codex-interactions.md).
- **Plan feedback** ("change step 3") can't travel inside a refusal. Refuse the plan, then send the feedback as a message.

## Related: whisper-to

Upstream Relay carries **prompts and their answers**. Its companion skill, **[whisper-to](https://github.com/MrMalkio/Mojo-public/tree/main/whisper-to)** from the [Mojo skills collection](https://github.com/MrMalkio/Mojo-public), carries **messages**: it delivers a note or a new task straight into another Claude Code, Codex, Antigravity or OpenClaw session, or starts a new session with a mission. Use the relay to answer a child's question or approval; use whisper-to to tell a session something it didn't ask for, such as feedback on a plan, a follow-up task or review findings. The relay skill is also listed in [Mojo](https://github.com/MrMalkio/Mojo-public/tree/main/upstream-relay), alongside the author's other agent skills.

## Files

| Path | What it is |
|---|---|
| [`relay.js`](https://github.com/MrMalkio/upstream-relay/blob/main/relay.js) | The relay: routes, the Claude Code hook, delivery and answers. Run it with no arguments for every command |
| [`codex/`](https://github.com/MrMalkio/upstream-relay/tree/main/codex/) | Codex capture hook, App Server watcher and the `relay-codex` command |
| [`skills/claude/relay/`](https://github.com/MrMalkio/upstream-relay/tree/main/skills/claude/relay/) | The skill for Claude Code |
| [`skills/codex/relay/`](https://github.com/MrMalkio/upstream-relay/tree/main/skills/codex/relay/) | The skill for Codex |
| [`install/`](https://github.com/MrMalkio/upstream-relay/tree/main/install/) | The installer and example hook settings |
| [`tools/`](https://github.com/MrMalkio/upstream-relay/tree/main/tools/) | The hidden retry launcher for Windows, and a helper that sends a message to a Codex thread |
| [`docs/`](https://github.com/MrMalkio/upstream-relay/tree/main/docs/) | Research: every prompt type and how to answer it |
| `state/` | Created at run time: routes, requests, answers. Not in git |

Tests: `npm test` (response shapes and auto-allow policies). Live end-to-end tests: see "Verify the adapter" in [docs/codex-interactions.md](https://github.com/MrMalkio/upstream-relay/blob/main/docs/codex-interactions.md).

## Roadmap

- Folder-trust requests, asked only when the folder isn't trusted yet.
- MCP elicitation answers in both harnesses.
- Plan feedback delivered as a message automatically after a refusal.
- Delivery into an open Claude Code parent without waiting for it.
- [Chirp](https://www.chrrpr.com) as the place to hear requests and answer them by voice.

## License

MIT. See [LICENSE](https://github.com/MrMalkio/upstream-relay/blob/main/LICENSE).

---

Upstream Relay is being built into [Chirp](https://www.chrrpr.com) as a native capability. Chirp is audio focused: your agents' questions and approvals come to you over a push-to-talk radio wherever you are, you answer by voice, and the answer goes straight back to the session that asked. That lets you keep your agents moving remotely without sitting in front of each one.
