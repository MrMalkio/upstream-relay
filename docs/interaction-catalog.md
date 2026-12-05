# Upstream Relay — interaction catalog and round-trip paths

Status 2026-12-05. Claude Code 2.1.337 (tested live) and Codex (CLI 0.157, desktop app bundle 0.173). "Live" means it was proven in a dedicated test session on this PC. "Docs" means it is documented but not yet proven here.

## Claude Code

One hook catches every interaction a person can answer: **`PermissionRequest`**. It fires the moment the dialog would appear. While the hook is still running, the child's own dialog is already on screen (live), so the hook and the person at the child race, and the first answer wins. A hook answers by printing JSON on exit. A hook that prints nothing leaves the decision to the local dialog.

Hook timeout default: 600 s for command hooks, no documented maximum. Set `"timeout"` per hook.

| Interaction | `tool_name` | Request fields to show upstream | Answer the relay delivers (hook stdout) | Proven |
|---|---|---|---|---|
| Tool approval (Bash, PowerShell, Edit/Write, WebFetch, MCP tools…) | the tool | `tool_input`, `permission_suggestions`, `mcp_server` | `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` · deny: `"behavior":"deny","message":"…"` (optional `"interrupt":true` stops the turn) · allow with edits: `"updatedInput":{…}` · allow and remember: `"updatedPermissions":[…]` from `permission_suggestions` | deny live; allow per docs |
| Structured question, 1–4 questions, single or multi-select, free "Other" text | `AskUserQuestion` | `tool_input.questions[]`: `question`, `header`, `options[{label,description}]`, `multiSelect` | `"behavior":"allow","updatedInput":{"questions":<as received>,"answers":{"<question text>":"<label>"}}`. Multi-select: labels joined with `", "`. Other: any free text in place of a label | live, including free text and multi-select |
| Plan approval | `ExitPlanMode` | `tool_input.plan`, `tool_input.planFilePath` | Approve: `"behavior":"allow"` (the mode it then runs in, auto vs manual edits, is not settable from the hook as far as the docs say; untested). Reject: `"behavior":"deny"` | deny live |
| Plan feedback ("Tell Claude what to change") | `ExitPlanMode` | same | **Not deliverable inside a deny.** The child receives the deny message as a tool error and correctly will not treat it as the user's instruction (live). Deliver a plain deny, then send the feedback as a user message to the child (see Delivery). Possible alternative: allow with `updatedInput.plan` edited (untested) | live (negative) |
| MCP elicitation (form or URL from an MCP server) | n/a: `Elicitation` hook | `mcp_server_name`, `message`, `mode`, `url`, `elicitation_id`, `requested_schema` | `{"hookSpecificOutput":{"hookEventName":"Elicitation","action":"accept","content":{…per requested_schema}}}` or `"action":"decline"` / `"cancel"` | docs |
| Notices (idle, auth, quota, "agent needs input") | n/a: `Notification` | `notification_type`, `message` | Cannot be answered by a hook. Forward as information only | docs |
| Folder trust, first-run dialogs (Chrome extension, auto-mode default, autocompact) | n/a | not visible to hooks | Not answerable. **Hazard:** the auto-mode dialog changed the global `defaultMode` during testing | live |

Same rule as a deny message: any free text the relay puts in a `message` reaches the child as tool output, not as the user. Only the structured fields (`behavior`, `answers`, `updatedInput`, `action`/`content`) carry authority.

`PreToolUse` can also answer (`permissionDecision`: allow, deny, ask, defer; `updatedInput`), but it fires for auto-allowed tools too, and a matching `ask` rule still prompts even after it returns allow. Use `PermissionRequest` for the relay. `defer` exists only for `claude -p`.

## Delivery into a session (both directions)

- **Claude target not running:** `claude -p --resume <id>` (same id, checked). Safe.
- **Claude target running (interactive, desktop or background):** no safe CLI path. `-p --resume` runs a second turn on the same transcript, invisible to the open window (live); `--bg --resume` starts a copy. Liveness comes from `claude agents --json`. Running sessions do have a messaging socket (Claude's own session-to-session SendMessage), with no public CLI.
- **Codex target:** `codex exec resume <thread> -` with the desktop app's bundled codex.exe (the npm CLI 0.157 is refused for current models). A thread open in the Codex app or mid-turn is held by another writer; resume is refused, with no fork. Through the App Server: `thread/resume` then `turn/start`, if the daemon is running.

## Codex

Full catalog: `C:/Users/mrmal/Documents/Codex/2026-12-04/realtime-voice-chat-2/outputs/codex-interactions.md` (all 11 App Server request types and 14 hook events, both builds, with wire shapes). Summary:

Codex has **two answer paths with different timing**:

1. **`PermissionRequest` hook (approvals only).** It runs *before* the prompt opens, so it cannot race the local prompt. It returns `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` or `deny` with `message`. Printing nothing lets the normal prompt open. `updatedInput`, `updatedPermissions` and `interrupt` are declared but ignored. Live in both builds: file-driven allow and deny both worked. A hook that waits for the upstream delays the local prompt for as long as it waits.
2. **App Server reply (the first-answer-wins path).** Every pending prompt is a server→client request with an `id`. Any client connected to **the same App Server instance** can reply `{id, result}`. The first reply wins and later ones are ignored. Live in both builds: a second process answered a plan-mode question with an option plus free-text Other while the primary client was still showing it, and the primary's later answer had no effect.

| Interaction | App Server method | Answer shape |
|---|---|---|
| Command approval | `item/commandExecution/requestApproval` | `{decision: "accept" \| "acceptForSession" \| {acceptWithExecpolicyAmendment} \| {applyNetworkPolicyAmendment} \| "decline" \| "cancel"}`; offer only what `availableDecisions` lists |
| File change approval | `item/fileChange/requestApproval` | `{decision: "accept" \| "acceptForSession" \| "decline" \| "cancel"}` |
| Permission grant (filesystem or network) | `item/permissions/requestApproval` | granted subset of `permissions` plus `scope: "turn" \| "session"`; `{}` grants nothing |
| Structured question, incl. free-text Other and secrets | `item/tool/requestUserInput` | `{answers: {"<question id>": {answers: ["Blue"]}, ...}}`; free text goes in the same array; `isSecret` questions should not pass through an agent |
| MCP elicitation | `mcpServer/elicitation/request` | accept, decline or cancel, plus content per schema (Appendix A of the Codex catalog) |
| Legacy approvals | `applyPatchApproval`, `execCommandApproval` | `{decision: ReviewDecision}`; not emitted by current builds |
| Not for the relay | `item/tool/call`, `account/chatgptAuthTokens/refresh`, `attestation/generate`, `currentTime/read` | machine responses owned by the host |
| UI-only dialogs (project trust, hook review, sign-in) | none | not answerable |

**Constraints:**
- **Reachability:** the Codex desktop app runs its own private App Server, so a relay cannot reach the pending requests of threads open in the app. Round trips need the child to run against a shared server: the App Server daemon, with the TUI started with `--remote`.
- **Authorization gap (live):** a connection that was never subscribed to the thread, but knew the live request ID, could answer it. The relay itself must check who is answering.
- **Answer validation:** a malformed winning reply still consumes the request, which can mean a denial or a skipped question. Validate the answer before sending it.

## Round-trip design (proposed)

1. **Capture**, as now. Claude: `PermissionRequest`. Codex: App Server request (preferred) or the `PermissionRequest` hook.
2. **Show it upstream**, as now, plus the answer options in a fixed form with a numbered menu. The upstream agent answers by running `relay answer <event_id> <choice>` (or `--text`, `--allow`, `--deny`). The relay checks that the caller is the designated upstream session for that child, that the event is still pending, and that the answer fits the request's allowed choices.
3. **Deliver to the child:**
   - **Claude child:** the child's `PermissionRequest` hook waits, with the local dialog already on screen. It polls the relay for an answer to its event and prints the matching JSON. If the person answers at the child first, the hook's answer is ignored and the hook exits at its timeout.
   - **Codex child:** the relay's App Server client replies to the pending request ID. If the person answers locally first, the relay's reply has no effect.
4. **Things that can't travel as structured answers** (plan feedback, "tell Claude what to change", free-form follow-ups) go as a plain deny plus a separate message to the child. That message is subject to the delivery rules above: it waits if the child is busy.
5. **Record** who answered, from where and when, in `deliveries.jsonl`.
