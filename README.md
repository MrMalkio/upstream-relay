# Relay

Lets one session (the **upstream**) see and answer the prompts of other sessions (its **children**), across Claude Code and Codex, in any combination. Built with the Codex session. The research behind it is also input for Chirp.

- A child has no route until someone registers one: `node relay.js register <claude|codex> <child_id> <claude|codex> <upstream_id>`. To update, register again. To remove: `unregister`.
- When a registered child shows a question, an approval request or a plan approval, the relay copies it to the upstream. The child's own prompt stays open.
- The upstream's agent answers with `node relay.js answer <event_id> --allow | --deny [--message ..] | --answers '{"1":["Blue"]}' | --text ".."`. The relay delivers the answer into the child's open prompt. The first answer wins, whether it comes from the upstream or from the person at the child. Every answer is logged with who gave it (`state/answers.jsonl`).
- A running upstream picks requests up with `node relay.js wait` (as a background task, which wakes the session when a request arrives) or `inbox`. An upstream that isn't running gets them by CLI resume.

- **A session with no upstream is not affected at all**: the hook finds no route and exits at once.
- **Naming an upstream from inside a session:** `relay upstream claude:<id>` (or `codex:<id>`), `--remove` to clear it, `relay goal "<what this session is for>"`. **When launching a child:** set `RELAY_UPSTREAM=<harness>:<parent id>` (and optionally `RELAY_GOAL`), and the child registers itself on start. For launchers that can't set environment variables, put the `relay upstream ...` line in the child's brief. The how-to for agents is in `skills/relay/SKILL.md`.
- **Context for the parent:** each request carries the child's name, goal, branch, first and latest prompt. `relay sessions` lists every known session with its goal, status and upstream. `relay ledger` shows what each child asked and how it was answered.

Files: `relay.js` (registry, Claude capture and waiting hook, delivery, answers); `codex/` (Codex capture, App Server client, Codex CLI glue); `docs/interaction-catalog.md` (every prompt type in both harnesses and how to answer it); `docs/codex-interactions.md` (full Codex detail); `tools/codex-send.js`; `state/` (runtime data, not in git).

## Install (Windows, as used here)

Paths below assume the clone lives at `C:/Users/mrmal/le dev/Relay`. Change them if yours differs.

- **Claude Code** (`~/.claude/settings.json` hooks): `PermissionRequest` → `node "<relay>/relay.js" hook claude` (timeout 600); `SessionStart` (startup|resume) → `node "<relay>/relay.js" session-start claude`; `UserPromptSubmit` → `node "<relay>/relay.js" prompt-hook`. Skill: copy `skills/relay` to `~/.claude/skills/relay`.
- **Codex:** see `codex/` and the Codex section of the skill. The Codex skill mirror is in `.agents/skills/relay`.
- **Retries:** a scheduled task runs `tools/flush-hidden.vbs` (no window) every 5 minutes: `schtasks /create /tn "Relay flush" /sc minute /mo 5 /tr "wscript.exe \"<relay>\tools\flush-hidden.vbs\""`.
- Runtime data lives in `state/` (not in git).

## Tested live (2026-12-05)

| Child → upstream | Question (options, multi-select, free text) | Approval |
|---|---|---|
| Claude → Claude (upstream open and running) | ✅ | ✅ deny |
| Claude → Codex | ✅ copy delivered | ✅ copy delivered |
| Codex → Claude | ✅ free-text answer returned | ✅ |
| Codex → Codex | ✅ | ✅ allow and deny |
| Unregistered child | ✅ nothing sent | |
| Local answer first | | ✅ later upstream answer had no effect (Codex) |

Claude plan approval (`ExitPlanMode`) is answerable (deny tested). Feedback text cannot ride inside a deny; it must be sent as a message.

## Backlog

- **Trust requests (low priority).** Only ask when the folder is not already trusted. Folder-trust dialogs appear before a session starts, so no hook can see them. Plan: when a session is launched or created remotely, the launcher sends a "trust this folder?" request through the relay (or Chirp), and on approval records the trust before starting the session. Claude: per-folder flag in `~/.claude.json`. Codex: project trust level in `config.toml`. Needs verification for each harness.
- Codex children on a shared App Server (`--remote`); threads open in the Codex desktop app can't be reached.
- MCP elicitation answers (`Elicitation` hook for Claude; `mcpServer/elicitation/request` for Codex): documented, not yet wired.
- Plan feedback delivered as a message after a deny.
- Chirp integration: Chirp as the surface that shows requests and sends answers.
