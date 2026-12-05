# Codex interaction catalog

Tested builds: CLI 0.157.0 and bundled App Server 0.173.0-alpha.4.1. This catalog covers every server-to-client request in the generated experimental protocol for those binaries and every lifecycle hook event listed by either build. The declaration appendices give the complete request and result shapes, including nested enums. Desktop-only and terminal-only dialogs such as project trust, hook review, sandbox onboarding, and browser sign-in are UI flows. The reverse-request union provides no general RPC to submit an answer to those dialogs.

## Round-trip verdict

For a local prompt that must stay available, use a client of the **same App Server instance** that issued the pending request. Reply to the original server request ID over that transport. Both builds accepted a structured answer from a second process while the first client still had the prompt. A hook decision takes effect **before** the usual approval prompt. File-driven hook approval is viable for a pre-prompt policy decision, with different timing from a first-answer-wins relay.

The route determines where the request is delivered. The relay records who answered and validates the answer shape. The Codex client uses the live pending request ID and submits only an answer supported by that request. Both tested builds accepted an ordinary question answer from an initialized connection that had never subscribed to the thread when that connection was given the live request ID. The App Server owns callback eligibility and determines which reply applies.

A standalone TUI with a private App Server transport needs an accessible shared transport or a component inside the owning client. Codex documents starting the TUI with `--remote` against a shared server. A separate `codex exec resume`, a new turn, and a different daemon have no handle to the original pending callback. Desktop control-socket access and permissions depend on the actual running daemon. The live test used two WebSocket clients of an isolated loopback server, with one playing the local UI's protocol role. [App Server transport](https://learn.chatgpt.com/docs/app-server#connect-the-cli-terminal-ui)

## App Server envelopes, races, and expiry

- Incoming reverse request carries `method`, `id`, and `params`. Return the same `id` with `result` of the matching response shape. An RPC error uses `{id,error:{code,message,data?}}` and may consume the callback too. Creating a turn, room message, or separate command cannot submit that reply.
- Ordinary thread-scoped requests go to subscribed clients, normally including the local UI. The same server request ID is sent to each. An eligible first response removes a shared callback under a lock. Later responses have no effect. Business-payload validation generally follows callback removal, so a malformed winning response can consume the request and cause denial, a skipped question, or a failed tool. Validate before sending.
- In both releases the ordinary callback lookup is by request ID within the server, without enforcing the ordinary request's subscriber list on response. The two exceptions in the catalog are user verification ownership and bundled `humanCommand` recipient checks. Thread routing and actor authorization are different concerns.
- A client joining the same server can attach with `thread/resume`. The tagged source replays pending ordinary requests on attachment. The live test subscribed its second client before the prompt. User-verification ownership and bundled human-command eligibility constrain replay.
- `serverRequest/resolved` for thread prompts can mean a reply was accepted or that the pending request was cleared on turn transition. Check the relevant final item or turn if the distinction matters. Treat canceled, expired, and missing callbacks as closed. Never answer based solely on an old transcript line or previously used ID. Bind a relay record to server instance, thread, turn, item, and current request ID when available.
- Most reverse requests have no fixed wait deadline in the App Server bridge. The per-method entries distinguish explicit deadlines, client-driven auto-resolution, and cancellation by the originating operation. Avoid assuming a timeout based on the transport's reconnect window.

[0.157 callback and replay](https://github.com/openai/codex/blob/rust-v0.157.0/codex-rs/app-server/src/outgoing_message.rs) · [0.173 callback and eligibility](https://github.com/openai/codex/blob/rust-v0.173.0-alpha.4.1/codex-rs/app-server/src/outgoing_message.rs) · [App Server protocol](https://learn.chatgpt.com/docs/app-server#protocol)

## Reverse-request catalog

Type names below refer to the complete declarations in Appendix A. Unless a row says otherwise, the reply path is the ordinary same-server callback described above. The timeout descriptions distinguish the server bridge from any UI or upstream service behavior.

| Method and availability | Trigger and reply semantics | Responder and timeout |
| --- | --- | --- |
| `item/commandExecution/requestApproval` · both · `CommandExecutionRequestApprovalParams/Response` | An actual shell command escalation, a separate stdin approval, or an approval involving managed network access. `availableDecisions` gives the choices for the specific request. Reply `accept`, `acceptForSession`, `decline`, `cancel`, `acceptWithExecpolicyAmendment` carrying the proposed command-prefix amendment, or `applyNetworkPolicyAmendment` carrying the proposed host and allow/deny action. `approvalId` can distinguish multiple callbacks tied to a single item. Use one-time accept/decline for an ordinary delegated decision unless broader authority is explicit. | Ordinary separate client on the owning server. A synchronous `PermissionRequest` can decide before this prompt for eligible pathways. No fixed bridge deadline. Turn cancellation, a transport/lifecycle failure, or policy completes or aborts the wait. `humanCommand` is a bundled-only kind. It requires a human-capable recipient, a human decision, and one-time approval. Agent answers, preapproval hooks, and durable amendments do not satisfy that checkpoint. |
| `item/fileChange/requestApproval` · both · `FileChangeRequestApprovalParams/Response` | A file change needs user approval. Actual proposed changes come from the corresponding item, not the approval params. `grantRoot` may describe the session-level scope. Reply `accept`, `acceptForSession`, `decline`, or `cancel`. | Same-server client. The `PermissionRequest` hook can intercept supported patch paths before a UI request. No fixed bridge deadline. Request cancellation or turn transition expires it. |
| `item/permissions/requestApproval` · both · `PermissionsRequestApprovalParams/Response` | Built-in `request_permissions` asks for a filesystem/network permission overlay. Reply with the granted subset and `scope: "turn" \| "session"`. Use empty `permissions: {}` for no grant. Optional `strictAutoReview` is limited to turn scope. With session scope it causes an empty grant. Core intersects grants with the original request in the originating environment. This is distinct from approving one command. | Same-server client. Treat grants and scope as explicit decisions. No fixed bridge deadline. Turn transitions and origin cancellation clear the callback. |
| `item/tool/requestUserInput` · both · `ToolRequestUserInputParams/Response` | Built-in `request_user_input` and some host-generated choice dialogs, including connector approval UX. The answer is a map keyed by question ID. Each value is `{answers: string[]}`. Use exact option labels, free text for an Other/open answer, and an empty list or omitted question for a skip where the workflow supports it. Connector-specific prompts need their own semantics. See examples below. | Same-server client. A `PreToolUse` hook can observe some structured calls but cannot answer the resulting pending request. `autoResolutionMs` can instruct the frontend to auto-resolve. The built-in plan-mode path produces a blocking question with no automatic timer. Default-mode availability and nonblocking handling depend on feature/host behavior. |
| `mcpServer/elicitation/request` · both · `McpServerElicitationRequestParams/Response` | An MCP server asks for a schema-defined form, a browser URL interaction, or OpenAI user verification. Reply `{action:"accept"\|"decline"\|"cancel",content,_meta}`. A form acceptance carries schema-conforming JSON. Decline/cancel ordinarily carry null content. URL completion is an external user flow and an acceptance frame alone does not authenticate or complete the website action. OpenAI form aliases and the verifier variant are detailed in Appendix A. | Ordinary form/URL responses can use the same server, with the genuine user/browser step for URL flows. Verification is bound to the selected verification-capable connection and its authentication revision/identity. An agent cannot provide the user's verification. No fixed App Server bridge deadline for ordinary elicitation. The originating MCP operation can cancel or expire, and verification can expire or be invalidated with its owning connection/authentication. |
| `applyPatchApproval` · both schemas · `ApplyPatchApprovalParams/Response` | Legacy approval envelope for a proposed patch, including paths, changes, nullable reason and grant root. Reply `{decision: ReviewDecision}` with the exact legacy variants in Appendix A. Select only the decision applicable to the underlying patch. | Legacy client callback if emitted, with first response/cancellation semantics. I found no production emission call site in either tagged App Server and no independent deadline to test. The active path in these builds is the item-scoped file-change request. |
| `execCommandApproval` · both schemas · `ExecCommandApprovalParams/Response` | Legacy shell approval envelope with conversation/call IDs, command argv, working directory, nullable reason/approval ID and parsed command list. Reply `{decision: ReviewDecision}`; the tagged enum includes typed execution/network amendments, session approval, denial with rejection text, timeout and abort. | Legacy client callback if emitted. I found no production emission call site in either tagged App Server and no independent deadline to test. The active path is the item-scoped command request. |
| `item/tool/call` · both · `DynamicToolCallParams/Response` | A host-registered dynamic tool runs on the client. Return `success` and the result content list with text, image and/or audio items. The actual tool defines its own application-level schema or UI. | Client implementation of that tool, which may be a separate authorized same-server process. This is a tool result rather than delegated user consent. No fixed bridge deadline. Tool lifecycle and turn cancellation govern expiry. |
| `account/chatgptAuthTokens/refresh` · both · `ChatgptAuthTokensRefreshParams/Response` | Externally managed ChatGPT auth gets an unauthorized result and requests fresh tokens. Reply with access token, account ID and nullable plan type. Successful refresh allows the original request to retry. | Credential-managing host on the owning server. A separate process is appropriate only if it actually owns the authenticated credential flow. Timeout 10 s. Ordinary relay agents should leave it to the credential host. |
| `attestation/generate` · both · `AttestationGenerateParams/Response` | A compatible App Server host generates attestation for an outbound request. Params are empty. Reply `{token:string}` with the actual provider attestation. | Attestation-capable client. The server sends to the first eligible attestation-capable connection for the thread. Timeout 100 ms in both tagged builds, after which the pending callback is removed and the implementation uses its failure/status path. This is a machine-generated proof. |
| `currentTime/read` · 0.157 only · `CurrentTimeReadParams/Response` | External time provider requests current time for a thread. Reply `{currentTimeAt:number}` with epoch milliseconds. | App Server expects one subscribed client for this mode. Total budget 10 s for subscriber wait plus response. A missing/invalid response fails time retrieval. Ordinary clock work belongs to the designated time provider. |

[0.157 server request definitions](https://github.com/openai/codex/blob/rust-v0.157.0/codex-rs/app-server-protocol/src/protocol/common.rs) · [0.173 server request definitions](https://github.com/openai/codex/blob/rust-v0.173.0-alpha.4.1/codex-rs/app-server-protocol/src/protocol/common.rs) · [Approval and elicitation bridge](https://github.com/openai/codex/blob/rust-v0.173.0-alpha.4.1/codex-rs/app-server/src/bespoke_event_handling.rs) · [Managed human approvals](https://github.com/openai/codex/blob/rust-v0.173.0-alpha.4.1/codex-rs/core/src/tools/approvals.rs) · [External auth](https://github.com/openai/codex/blob/rust-v0.173.0-alpha.4.1/codex-rs/app-server/src/external_auth.rs) · [Attestation](https://github.com/openai/codex/blob/rust-v0.173.0-alpha.4.1/codex-rs/app-server/src/attestation.rs) · [External clock](https://github.com/openai/codex/blob/rust-v0.157.0/codex-rs/app-server/src/current_time.rs)

### Structured input examples

```json
{"id":7,"result":{"answers":{"color":{"answers":["Blue"]},"label":{"answers":["a free-text label"]}}}}
```

`isOther` signals a free-text affordance to clients. There is no Other discriminator on the response. The CLI TUI serializes typed notes as another string prefixed `user_note: `. Its standard options UI chooses one label, although the wire accepts an array of strings. The live test verified that a raw free-text string reaches the model. To reproduce the TUI's convention, send `["user_note: a free-text label"]` as the Other answer. A choice with an added note uses two strings. `isSecret` is request metadata and does not introduce a separate response type. The relay uses the same string shape for these answers. When a client auto-resolves a question the resulting answer may be empty. [CLI answer serialization](https://github.com/openai/codex/blob/rust-v0.173.0-alpha.4.1/codex-rs/tui/src/bottom_pane/request_user_input/mod.rs) · [App Server structured input](https://learn.chatgpt.com/docs/app-server#toolrequestuserinput)

## Run a round trip

Run the following from the Relay checkout with Node.js 22 or later. Use the bundled Codex binary if the CLI model catalog differs from the child or upstream thread.

```powershell
codex app-server --listen ws://127.0.0.1:4500
codex --remote ws://127.0.0.1:4500
```

After the child thread exists, use its full ID from the session or `CODEX_THREAD_ID`. Register its upstream, then run a watcher as a separate process:

```powershell
node relay.js register codex CHILD_ID claude UPSTREAM_ID --by operator
node codex/codex-app-server.cjs watch --url ws://127.0.0.1:4500 --thread CHILD_ID
```

Use `codex` in place of `claude` to route to a Codex upstream. Run the commands from separate terminals. The watcher can also use the local daemon control socket by omitting `--url`, with optional `--codex PATH` to select the binary. It subscribes to the child, captures real structured questions and command/file/permission approvals, and waits up to 120 seconds by default. Change this with `--wait SECONDS`. Supply the same `--home STATE_DIR` to the watcher and relay commands for an isolated state directory. The local app or TUI keeps its usual prompt and can answer first. A matching answer to a resolved or canceled request is ignored by the watcher or by the server's callback race.

### Launch with an upstream

The Relay project includes a `.codex/hooks.json` entry for `node relay.js session-start codex`. Add the same hook with the absolute relay path to other child projects that need launch handoff. Set `RELAY_UPSTREAM=codex:PARENT_ID` or `RELAY_UPSTREAM=claude:PARENT_ID` before starting the child. The optional `RELAY_GOAL` is saved with the route. With a remote TUI, set both variables before starting the App Server process that executes the hook. A newly configured command hook is subject to Codex's normal project and hook trust review.

Run the watcher after the startup hook registers the child or after setting a route manually. Starting a watcher with no route exits silently without connecting, and the approval capture skips unregistered prompts. The relay builds Codex context from the thread and actual user messages, leaving unavailable values empty. Use the Codex skill or `node codex/relay.cjs upstream`, `goal`, `sessions`, and `ledger` to inspect and update relay state from within the current Codex session.

Use `node codex/relay.cjs prelay "<note>"` to add a temporary progress note. Ingest attaches up to three unexpired notes and their IDs to each request. Changing the upstream while a prompt is open moves the relay notification to the new upstream's inbox without changing the pending App Server request ID. Removing the route ends the relay wait and leaves the native prompt available.

On an idle Codex upstream, the shared relay can resume the thread using its existing `exec resume` delivery adapter. If the App Server owns the upstream, render the event and pass it to the same server:

```powershell
node relay.js render EVENT_ID | node codex/codex-app-server.cjs notify --url ws://127.0.0.1:4500 --thread UPSTREAM_ID
```

The notify command returns exit 3 if the thread reports busy. Otherwise it starts a turn with the rendered request and the answer command. An upstream can also run `node relay.js inbox` or `node relay.js wait` directly. The agent submits the reply using one of these commands:

```powershell
node relay.js answer EVENT_ID --allow
node relay.js answer EVENT_ID --deny --message "Declined"
node relay.js answer EVENT_ID --text "A free-text answer"
```

For more than one question, use `--answers` with a JSON object whose keys are question IDs, full question text, or one-based positions and whose values are arrays of strings. Codex sets `CODEX_THREAD_ID` in agent commands. If a Codex shell inherited `CLAUDE_CODE_SESSION_ID` from a launcher, clear that inherited marker for the answer command so the shared CLI records Codex as the answerer. This affects attribution only. The App Server watcher converts ordinary allow/deny to accept/decline and converts a permission grant to the requested overlay for the current turn. The harness handles human-only verification and authentication in its own flow.

### Optional pre-prompt hook

Use a project-scoped `.codex/hooks.json` `PermissionRequest` command handler. Give the hook enough time for the wait plus the registry calls. For example, use 60 seconds for the hook timeout and this command:

```powershell
node "C:/Users/mrmal/le dev/Relay/codex/codex-capture.cjs" --wait 30
```

Trust this exact hook in the project. It returns the first relay allow/deny as a native hook decision. If the wait expires, the normal local approval then opens. Use the App Server watcher with `--questions-only` if the project uses this hook for approvals. Keep both event capture and response on the watcher for simultaneous local and upstream answers.

### Verify the adapter

The opt-in Windows live test uses the bundled binary, a loopback App Server, isolated state, cheap models, and disposable child and upstream threads. It uses local saved Codex authentication in the isolated runtime and removes the temporary copy at exit. Claude also needs an active local login.

```powershell
$bin = Join-Path (Get-AppxPackage -Name OpenAI.Codex).InstallLocation 'app/resources/codex.exe'
node codex/live-test.cjs $bin claude
node codex/live-test.cjs $bin app-approval
node codex/live-test.cjs $bin hook
node codex/live-test.cjs $bin hook-allow
node codex/live-test.cjs $bin local-first
node codex/live-test.cjs $bin reroute
node codex/live-test.cjs $bin handoff
node codex/live-test.cjs $bin handoff-hook
node codex/live-test.cjs (Get-Command codex).Source handoff-cli
```

Run the response-shape checks with `node --test codex/codex-app-server.test.cjs`.

Launch handoff passed on the installed 0.157 CLI and on the bundled App Server. Both bundled capture paths sent the Codex thread name, branch, first and latest user prompt, and registered goal. An unregistered startup, approval hook, or watcher returned silently and created no relay state.

The round-trip run on bundled 0.173 used `gpt-5.6-luna` in Codex and Haiku in Claude. It verified all five live cases:

- Claude used the shared answer command to return a free-text Other to a pending Codex question.
- A Codex upstream approved a pending Codex shell request on the same App Server. The harmless command ran.
- A Codex upstream denied a Codex hook request. The hook returned the decision before any local approval opened.
- The shared flush worker resumed an idle Codex upstream. Its allow answer reached the pre-prompt hook and the harmless command ran.
- The local client declined first. A later recorded upstream allow did not run the command.

Each test captured the event once and recorded the expected upstream session as the answerer. The local-first test used a separate protocol client for the local prompt.

## Hook catalog

Hooks consume a JSON request and run before or after the corresponding lifecycle action. Appendix B gives all wire fields, including syntactically declared output fields that are reserved or ignored at runtime. A separate process can write input for a synchronous hook to read while that hook is executing. The hook itself returns through stdout/exit status or the configured MCP hook result. A process has no later hook-response API. A background hook is useful for observation where supported. Keep any decision hook synchronous.

Both versions default ordinary command hooks to 600 s unless configured. `SessionEnd` and `Interrupt` default to 1 s and are capped at 3 s. Timeout is per invocation. Where version/configuration supplies a failure policy, that policy controls whether hook failure blocks. The 0.173 tagged PermissionRequest handler supports fail-closed failure policy. The local approval prompt becomes available after the pre-prompt hook stage returns without a decision.

| Hook and availability | Trigger and accepted control | Race and relevance |
| --- | --- | --- |
| `PermissionRequest` · both | Just before a covered tool needs human approval. Nested `hookSpecificOutput` accepts `{hookEventName:"PermissionRequest",decision:{behavior:"allow"}}` or `{behavior:"deny",message?}` in the decision slot. Exit 0 with no decision defers to the normal path. The wire declares `updatedInput`, `updatedPermissions`, and `interrupt`, which are reserved. Supplying them does not grant or amend permissions. | Any deny wins among matching hooks. Otherwise the applicable allow wins. The visible prompt has yet to open, so a hook cannot arbitrate concurrently with it. Managed human-only execution in 0.173 cannot be approved by a hook. |
| `PreToolUse` · both | Before covered tool execution. `permissionDecision:"deny"` with optional `permissionDecisionReason`, top-level `decision:"block"` with optional `reason`, or exit 2 blocks the tool. `permissionDecision:"allow"` with supported `updatedInput` rewrites tool input and proceeds through normal policy. `additionalContext` and `systemMessage` annotate. `ask`, legacy `approve`, and common stop controls may parse but are unsupported here. | Codex aggregates matched policy hooks before running the tool. These outputs control tool execution, not a UI response. An observation of `request_user_input` is earlier than its App Server request and cannot submit answers. |
| `PostToolUse` · both | After covered tool execution. `decision:"block"` plus reason or exit 2 rejects/replaces the model-facing tool result. `continue:false` with optional `stopReason` changes feedback handling. Supports `additionalContext` and `systemMessage`. `updatedMCPToolOutput` and `suppressOutput` are reserved/unsupported here. | The tool already ran. Hook result policy may reject or replace its output and cannot roll back side effects or answer a user prompt. |
| `UserPromptSubmit` · both | Before a submitted user prompt is processed. `decision:"block"` plus reason or exit 2 blocks it. JSON hook-specific `additionalContext` or supported plain stdout can supply context. | A blocking policy applies before processing the submitted message. This event does not see an already-pending server request as a user turn. |
| `SessionStart` · both | Session startup/resume sources listed in Appendix B. Emits context or a system message. `continue:false` can stop the turn after the hook batch. | Lifecycle control only. No human prompt callback or separately deliverable answer. |
| `SubagentStart` · both | Before a subagent starts. Accepts `additionalContext` or `systemMessage`. Common `continue:false` parses but does not stop the subagent. | Lifecycle context only. |
| `PreCompact`, `PostCompact` · both | Before/after manual or automatic compaction. `continue:false` can stop at the corresponding phase. | Any applicable stop affects the flow at that phase. It does not answer a compaction confirmation dialog. |
| `Stop`, `SubagentStop` · both | At attempted end of the main turn or subagent flow. `decision:"block"` plus reason or exit 2 requests continuation. `continue:false` takes precedence and ends the flow. The envelope includes `stop_hook_active` for prior continuation. | Stop and continuation are lifecycle controls. A hook can request another model pass without resolving user consent or a structured question. |
| `SessionEnd` · both | Session shutdown/unload lifecycle, with the tagged reason value in Appendix B. No supported decision output. | Observer. |
| `Interrupt` · both | Main thread interruption. May return `systemMessage`; no supported allow/deny, continuation, or restart output. | Observer. |
| `PreModelRequest`, `PostModelRequest` · bundled only | Model sampling or compaction attempts, before/after with status and usage metadata on post. Command stdout is diagnostic. Certain successful synchronous post-model MCP hooks can report a finite, nonnegative `extra_codex_rollout_budget_units` in structured output. | Observers for this catalog. No decision about a user prompt or model request can be returned through these observer directives. |

[Hook runtime documentation](https://learn.chatgpt.com/docs/hooks) · [0.157 hook schemas](https://github.com/openai/codex/tree/rust-v0.157.0/codex-rs/hooks/schema/generated) · [0.173 hook schemas](https://github.com/openai/codex/tree/rust-v0.173.0-alpha.4.1/codex-rs/hooks/schema/generated) · [0.173 model hook implementation](https://github.com/openai/codex/blob/rust-v0.173.0-alpha.4.1/codex-rs/hooks/src/events/model_request.rs)

## Live evidence

Both installed builds passed with `gpt-5.6-luna`, the smallest model in their returned catalogs, using low reasoning effort. Each build ran in its own test project, with test-local trust and auth files. Temporary auth copies were removed after testing. Global Codex config and the shared relay implementation were untouched.

| Live case | Codex CLI 0.157.0 | Bundled 0.173.0-alpha.4.1 |
| --- | --- | --- |
| File contains allow for the exact child session and fixed harmless shell command | Hook consumed file. Real escalation executed, command item completed, and output marker was observed. No approval prompt opened. | Same |
| File contains deny for the exact child session and different fixed harmless shell command | Hook consumed file, reported blocked, and no command output appeared. No approval prompt opened. | Same |
| Separate subscribed process answers a genuine plan-mode question while the primary client is still waiting | Both clients saw the same ID. The peer sent an option and free-text Other. The model returned both. The primary client's later contradictory answer had no effect. | Same |
| Unsubscribed connection is given the live ordinary request ID and replies ahead of the subscribed clients | It never received the prompt, yet its response won and was reflected in the model result. | Same |

Dedicated thread IDs for local evidence are `01a244da-2b26-7da0-b789-4b33a281a0e5` (0.157) and `01a244da-2c91-7d21-ac15-558314afacbe` (0.173). Approval commands were fixed output-only PowerShell calls. The test verified the protocol UI role with a primary App Server client, not a rendered desktop dialog. It did not run the shared relay's production write-back or test the other reverse-request methods live.

## Appendix A — App Server message shapes

Derived from `codex app-server generate-ts --experimental` on each installed binary. Use the common declarations plus that binary's version-specific declarations. `?:` permits omission and `| null` permits explicit null. The declarations describe wire syntax. The behavior and eligibility rules above determine what is valid for a particular pending request.

### Common declarations

```ts
type AdditionalFileSystemPermissions = { read: Array<LegacyAppPathString> | null, write: Array<LegacyAppPathString> | null, globScanMaxDepth?: number, entries?: Array<FileSystemSandboxEntry>, };
type AdditionalNetworkPermissions = { enabled: boolean | null, };
type AdditionalPermissionProfile = { network: AdditionalNetworkPermissions | null, fileSystem: AdditionalFileSystemPermissions | null, };
type ApplyPatchApprovalParams = { conversationId: ThreadId, callId: string, fileChanges: { [key in string]?: FileChange }, reason: string | null, grantRoot: string | null, };
type ApplyPatchApprovalResponse = { decision: ReviewDecision, };
type AttestationGenerateParams = Record<string, never>;
type AttestationGenerateResponse = { token: string, };
type ChatgptAuthTokensRefreshParams = { reason: ChatgptAuthTokensRefreshReason, previousAccountId?: string | null, };
type ChatgptAuthTokensRefreshReason = "unauthorized";
type ChatgptAuthTokensRefreshResponse = { accessToken: string, chatgptAccountId: string, chatgptPlanType: string | null, };
type CommandAction = { "type": "read", command: string, name: string, path: LegacyAppPathString, } | { "type": "listFiles", command: string, path: string | null, } | { "type": "search", command: string, query: string | null, path: string | null, } | { "type": "unknown", command: string, };
type CommandExecutionApprovalDecision = "accept" | "acceptForSession" | { "acceptWithExecpolicyAmendment": { execpolicy_amendment: ExecPolicyAmendment, } } | { "applyNetworkPolicyAmendment": { network_policy_amendment: NetworkPolicyAmendment, } } | "decline" | "cancel";
type CommandExecutionRequestApprovalParams = { kind: CommandExecutionApprovalKind, threadId: string, turnId: string, itemId: string, startedAtMs: number, approvalId?: string | null, environmentId: string | null, reason?: string | null, networkApprovalContext?: NetworkApprovalContext | null, command?: string | null, cwd?: LegacyAppPathString | null, commandActions?: Array<CommandAction> | null, additionalPermissions?: AdditionalPermissionProfile | null, proposedExecpolicyAmendment?: ExecPolicyAmendment | null, proposedNetworkPolicyAmendments?: Array<NetworkPolicyAmendment> | null, availableDecisions?: Array<CommandExecutionApprovalDecision> | null, };
type CommandExecutionRequestApprovalResponse = { decision: CommandExecutionApprovalDecision, };
type DynamicToolCallOutputContentItem = { "type": "inputText", text: string, } | { "type": "inputImage", imageUrl: string, } | { "type": "inputAudio", audioUrl: string, };
type DynamicToolCallParams = { threadId: string, turnId: string, callId: string, namespace: string | null, tool: string, arguments: JsonValue, };
type DynamicToolCallResponse = { contentItems: Array<DynamicToolCallOutputContentItem>, success: boolean, };
type ExecCommandApprovalParams = { conversationId: ThreadId, callId: string, approvalId: string | null, command: Array<string>, cwd: string, reason: string | null, parsedCmd: Array<ParsedCommand>, };
type ExecCommandApprovalResponse = { decision: ReviewDecision, };
type ExecPolicyAmendment = Array<string>;
type FileChange = { "type": "add", content: string, } | { "type": "delete", content: string, } | { "type": "update", unified_diff: string, move_path: string | null, };
type FileChangeApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel";
type FileChangeRequestApprovalParams = { threadId: string, turnId: string, itemId: string, startedAtMs: number, reason?: string | null, grantRoot?: string | null, };
type FileChangeRequestApprovalResponse = { decision: FileChangeApprovalDecision, };
type FileSystemAccessMode = "read" | "write" | "deny";
type FileSystemPath = { "type": "path", path: LegacyAppPathString, } | { "type": "glob_pattern", pattern: string, } | { "type": "special", value: FileSystemSpecialPath, };
type FileSystemSandboxEntry = { path: FileSystemPath, access: FileSystemAccessMode, };
type FileSystemSpecialPath = { "kind": "root" } | { "kind": "minimal" } | { "kind": "project_roots", subpath: LegacyAppPathString | null, } | { "kind": "tmpdir" } | { "kind": "slash_tmp" } | { "kind": "unknown", path: string, subpath: LegacyAppPathString | null, };
type GrantedPermissionProfile = { network?: AdditionalNetworkPermissions, fileSystem?: AdditionalFileSystemPermissions, };
type JsonValue = number | string | boolean | Array<JsonValue> | { [key in string]?: JsonValue } | null;
type LegacyAppPathString = string;
type McpElicitationArrayType = "array";
type McpElicitationBooleanSchema = { type: McpElicitationBooleanType, title?: string, description?: string, default?: boolean, };
type McpElicitationBooleanType = "boolean";
type McpElicitationConstOption = { const: string, title: string, };
type McpElicitationEnumSchema = McpElicitationSingleSelectEnumSchema | McpElicitationMultiSelectEnumSchema | McpElicitationLegacyTitledEnumSchema;
type McpElicitationLegacyTitledEnumSchema = { type: McpElicitationStringType, title?: string, description?: string, enum: Array<string>, enumNames?: Array<string>, default?: string, };
type McpElicitationMultiSelectEnumSchema = McpElicitationUntitledMultiSelectEnumSchema | McpElicitationTitledMultiSelectEnumSchema;
type McpElicitationNumberSchema = { type: McpElicitationNumberType, title?: string, description?: string, minimum?: number, maximum?: number, default?: number, };
type McpElicitationNumberType = "number" | "integer";
type McpElicitationObjectType = "object";
type McpElicitationPrimitiveSchema = McpElicitationEnumSchema | McpElicitationStringSchema | McpElicitationNumberSchema | McpElicitationBooleanSchema;
type McpElicitationSchema = { $schema?: string, type: McpElicitationObjectType, properties: { [key in string]?: McpElicitationPrimitiveSchema }, required?: Array<string>, };
type McpElicitationSingleSelectEnumSchema = McpElicitationUntitledSingleSelectEnumSchema | McpElicitationTitledSingleSelectEnumSchema;
type McpElicitationStringFormat = "email" | "uri" | "date" | "date-time";
type McpElicitationStringSchema = { type: McpElicitationStringType, title?: string, description?: string, minLength?: number, maxLength?: number, format?: McpElicitationStringFormat, default?: string, };
type McpElicitationStringType = "string";
type McpElicitationTitledEnumItems = { anyOf: Array<McpElicitationConstOption>, };
type McpElicitationTitledMultiSelectEnumSchema = { type: McpElicitationArrayType, title?: string, description?: string, minItems?: bigint, maxItems?: bigint, items: McpElicitationTitledEnumItems, default?: Array<string>, };
type McpElicitationTitledSingleSelectEnumSchema = { type: McpElicitationStringType, title?: string, description?: string, oneOf: Array<McpElicitationConstOption>, default?: string, };
type McpElicitationUntitledEnumItems = { type: McpElicitationStringType, enum: Array<string>, };
type McpElicitationUntitledMultiSelectEnumSchema = { type: McpElicitationArrayType, title?: string, description?: string, minItems?: bigint, maxItems?: bigint, items: McpElicitationUntitledEnumItems, default?: Array<string>, };
type McpElicitationUntitledSingleSelectEnumSchema = { type: McpElicitationStringType, title?: string, description?: string, enum: Array<string>, default?: string, };
type McpServerElicitationAction = "accept" | "decline" | "cancel";
type McpServerElicitationRequestResponse = { action: McpServerElicitationAction, content: JsonValue | null, _meta: JsonValue | null, };
type NetworkApprovalContext = { host: string, protocol: NetworkApprovalProtocol, };
type NetworkApprovalProtocol = "http" | "https" | "socks5Tcp" | "socks5Udp";
type NetworkPolicyAmendment = { host: string, action: NetworkPolicyRuleAction, };
type NetworkPolicyRuleAction = "allow" | "deny";
type ParsedCommand = { "type": "read", cmd: string, name: string, path: string, } | { "type": "list_files", cmd: string, path: string | null, } | { "type": "search", cmd: string, query: string | null, path: string | null, } | { "type": "unknown", cmd: string, };
type PermissionGrantScope = "turn" | "session";
type PermissionsRequestApprovalParams = { threadId: string, turnId: string, itemId: string, environmentId: string | null, startedAtMs: number, cwd: LegacyAppPathString, reason: string | null, permissions: RequestPermissionProfile, };
type PermissionsRequestApprovalResponse = { permissions: GrantedPermissionProfile, scope: PermissionGrantScope, strictAutoReview?: boolean, };
type RequestId = string | number;
type RequestPermissionProfile = { network: AdditionalNetworkPermissions | null, fileSystem: AdditionalFileSystemPermissions | null, };
type ReviewDecision = "approved" | { "approved_execpolicy_amendment": { proposed_execpolicy_amendment: ExecPolicyAmendment, } } | "approved_for_session" | "approved_mcp_policy_amendment" | { "network_policy_amendment": { network_policy_amendment: NetworkPolicyAmendment, } } | { "denied": { rejection: string, } } | "timed_out" | "abort";
type ThreadId = string;
type ToolRequestUserInputAnswer = { answers: Array<string>, };
type ToolRequestUserInputOption = { label: string, description: string, };
type ToolRequestUserInputParams = { threadId: string, turnId: string, itemId: string, questions: Array<ToolRequestUserInputQuestion>, isBlocking: boolean, autoResolutionMs: number | null, };
type ToolRequestUserInputQuestion = { id: string, header: string, question: string, isOther: boolean, isSecret: boolean, options: Array<ToolRequestUserInputOption> | null, };
type ToolRequestUserInputResponse = { answers: { [key in string]?: ToolRequestUserInputAnswer }, };
```

### Codex 0.157.0 declarations

```ts
type CommandExecutionApprovalKind = "command" | "writeStdin";
type CurrentTimeReadParams = { threadId: string, };
type CurrentTimeReadResponse = { currentTimeAt: number, };
type McpServerElicitationRequestParams = { threadId: string, turnId: string | null, serverName: string, } & ({ "mode": "openai/userVerification", _meta: JsonValue | null, title: string, description: string, challenge: string, } | { "mode": "form", _meta: JsonValue | null, message: string, requestedSchema: McpElicitationSchema, } | { "mode": "openai/form", _meta: JsonValue | null, message: string, requestedSchema: JsonValue, } | { "mode": "openaiForm", _meta: JsonValue | null, message: string, requestedSchema: JsonValue, } | { "mode": "url", _meta: JsonValue | null, message: string, url: string, elicitationId: string, });
```

### Bundled 0.173.0-alpha.4.1 declarations

```ts
type CommandExecutionApprovalKind = "command" | "humanCommand" | "writeStdin";
type McpServerElicitationRequestParams = { threadId: string, turnId: string | null, serverName: string, environmentId: string | null, } & ({ "mode": "openai/userVerification", _meta: JsonValue | null, title: string, description: string, challenge: string, } | { "mode": "form", _meta: JsonValue | null, message: string, requestedSchema: McpElicitationSchema, } | { "mode": "openai/form", _meta: JsonValue | null, message: string, requestedSchema: JsonValue, } | { "mode": "openaiForm", _meta: JsonValue | null, message: string, requestedSchema: JsonValue, } | { "mode": "url", _meta: JsonValue | null, message: string, url: string, elicitationId: string, });
```

## Appendix B — Hook input and output shapes

These are structural signatures derived from the tagged command-hook JSON schemas. `JsonValue` permits JSON data. Model attempt observers have no decision output schema. See the hook table for fields parsed for compatibility and ignored or rejected at runtime.

### Common hook declarations

```ts
type BlockDecisionWire = "block"
type InterruptInput = { cwd: string; hook_event_name: "Interrupt"; model: string; permission_mode: "default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions"; session_id: string; transcript_path: string | null; turn_id: string }
type InterruptOutput = { systemMessage?: string }
type PermissionRequestBehaviorWire = "allow" | "deny"
type PermissionRequestDecisionWire = { behavior: PermissionRequestBehaviorWire; interrupt?: boolean; message?: string; updatedInput?: JsonValue; updatedPermissions?: JsonValue }
type PermissionRequestHookSpecificOutputWire = { decision?: PermissionRequestDecisionWire; hookEventName: "PermissionRequest" }
type PermissionRequestInput = { agent_id?: string; agent_type?: string; cwd: string; hook_event_name: "PermissionRequest"; model: string; permission_mode: "default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions"; session_id: string; tool_input: JsonValue; tool_name: string; transcript_path: string | null; turn_id: string }
type PermissionRequestOutput = { continue?: boolean; hookSpecificOutput?: PermissionRequestHookSpecificOutputWire; stopReason?: string; suppressOutput?: boolean; systemMessage?: string }
type PostCompactInput = { agent_id?: string; agent_type?: string; cwd: string; hook_event_name: "PostCompact"; model: string; session_id: string; transcript_path: string | null; trigger: "manual" | "auto"; turn_id: string }
type PostCompactOutput = { continue?: boolean; stopReason?: string; suppressOutput?: boolean; systemMessage?: string }
type PostToolUseHookSpecificOutputWire = { additionalContext?: string; hookEventName: "PostToolUse"; updatedMCPToolOutput?: JsonValue }
type PostToolUseInput = { agent_id?: string; agent_type?: string; cwd: string; hook_event_name: "PostToolUse"; model: string; permission_mode: "default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions"; session_id: string; tool_input: JsonValue; tool_name: string; tool_response: JsonValue; tool_use_id: string; transcript_path: string | null; turn_id: string }
type PostToolUseOutput = { continue?: boolean; decision?: BlockDecisionWire; hookSpecificOutput?: PostToolUseHookSpecificOutputWire; reason?: string; stopReason?: string; suppressOutput?: boolean; systemMessage?: string }
type PreCompactInput = { agent_id?: string; agent_type?: string; cwd: string; hook_event_name: "PreCompact"; model: string; session_id: string; transcript_path: string | null; trigger: "manual" | "auto"; turn_id: string }
type PreCompactOutput = { continue?: boolean; stopReason?: string; suppressOutput?: boolean; systemMessage?: string }
type PreToolUseDecisionWire = "approve" | "block"
type PreToolUseHookSpecificOutputWire = { additionalContext?: string; hookEventName: "PreToolUse"; permissionDecision?: PreToolUsePermissionDecisionWire; permissionDecisionReason?: string; updatedInput?: JsonValue }
type PreToolUseInput = { agent_id?: string; agent_type?: string; cwd: string; hook_event_name: "PreToolUse"; model: string; permission_mode: "default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions"; session_id: string; tool_input: JsonValue; tool_name: string; tool_use_id: string; transcript_path: string | null; turn_id: string }
type PreToolUseOutput = { continue?: boolean; decision?: PreToolUseDecisionWire; hookSpecificOutput?: PreToolUseHookSpecificOutputWire; reason?: string; stopReason?: string; suppressOutput?: boolean; systemMessage?: string }
type PreToolUsePermissionDecisionWire = "allow" | "deny" | "ask"
type SessionEndInput = { cwd: string; hook_event_name: "SessionEnd"; reason: "other"; session_id: string; transcript_path: string | null }
type SessionStartHookSpecificOutputWire = { additionalContext?: string; hookEventName: "SessionStart" }
type SessionStartInput = { cwd: string; hook_event_name: "SessionStart"; model: string; permission_mode: "default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions"; session_id: string; source: "startup" | "resume" | "clear" | "compact" | "fork"; transcript_path: string | null }
type SessionStartOutput = { continue?: boolean; hookSpecificOutput?: SessionStartHookSpecificOutputWire; stopReason?: string; suppressOutput?: boolean; systemMessage?: string }
type StopInput = { cwd: string; hook_event_name: "Stop"; last_assistant_message: string | null; model: string; permission_mode: "default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions"; session_id: string; stop_hook_active: boolean; transcript_path: string | null; turn_id: string }
type StopOutput = { continue?: boolean; decision?: BlockDecisionWire; reason?: string; stopReason?: string; suppressOutput?: boolean; systemMessage?: string }
type SubagentStartHookSpecificOutputWire = { additionalContext?: string; hookEventName: "SubagentStart" }
type SubagentStartInput = { agent_id: string; agent_type: string; cwd: string; hook_event_name: "SubagentStart"; model: string; permission_mode: "default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions"; session_id: string; transcript_path: string | null; turn_id: string }
type SubagentStartOutput = { continue?: boolean; hookSpecificOutput?: SubagentStartHookSpecificOutputWire; stopReason?: string; suppressOutput?: boolean; systemMessage?: string }
type SubagentStopInput = { agent_id: string; agent_transcript_path: string | null; agent_type: string; cwd: string; hook_event_name: "SubagentStop"; last_assistant_message: string | null; model: string; permission_mode: "default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions"; session_id: string; stop_hook_active: boolean; transcript_path: string | null; turn_id: string }
type SubagentStopOutput = { continue?: boolean; decision?: BlockDecisionWire; reason?: string; stopReason?: string; suppressOutput?: boolean; systemMessage?: string }
type UserPromptSubmitHookSpecificOutputWire = { additionalContext?: string; hookEventName: "UserPromptSubmit" }
type UserPromptSubmitInput = { agent_id?: string; agent_type?: string; cwd: string; hook_event_name: "UserPromptSubmit"; model: string; permission_mode: "default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions"; prompt: string; session_id: string; transcript_path: string | null; turn_id: string }
type UserPromptSubmitOutput = { continue?: boolean; decision?: BlockDecisionWire; hookSpecificOutput?: UserPromptSubmitHookSpecificOutputWire; reason?: string; stopReason?: string; suppressOutput?: boolean; systemMessage?: string }
```

### Bundled 0.173.0-alpha.4.1 hook declarations

```ts
type AbsolutePathBuf = string
type ModelRequestInput = { agent_id?: string; agent_type?: string; attempt_number: number; cwd: AbsolutePathBuf; kind: SamplingKind; model: string; request_id: string; session_id: string; thread_id: string; transcript_path: string | null; turn_id: string } & ({ hook_event_name: "PreModelRequest" } | { error: string | null; hook_event_name: "PostModelRequest"; response_id: string | null; status: ModelRequestStatus; token_usage: TokenUsage | null })
type ModelRequestStatus = "completed" | "failed" | "cancelled"
type SamplingKind = "sampling" | "foreground_compaction" | "background_compaction"
type TokenUsage = { cache_write_input_tokens?: number; cached_input_tokens: number; input_tokens: number; output_tokens: number; reasoning_output_tokens: number; total_tokens: number }
```
