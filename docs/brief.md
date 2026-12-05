# Upstream Relay

Malkio wants Claude Code and Codex to work together to build and test a bidirectional upstream relay on this Windows host. Please take ownership of the Claude Code side and coordinate the shared design with the Codex session that supplied this brief.

## Behavior

- A session has no upstream route until the user or authorized dispatcher explicitly registers one. Persist the upstream harness and full session ID against the current session. Accept Claude Code or Codex as either endpoint, including Codex-to-Codex. Keep routes scoped to the child session and allow an explicit update or removal.
- For a registered child, copy genuine questions and approval requests to the upstream session automatically. Deliver the original question or the actual approval request and identify the source session. The child still displays its normal local prompt and desktop notification.
- The upstream session is the human-designated point of contact for that child and may advise it or make decisions within authority the human has delegated. The relay itself only posts requests. An agent response or a delivery receipt does not satisfy a harness permission prompt.
- Favor supported commands or APIs. For a local Claude destination, use Claude Code CLI delivery where supported. Verify what happens if the destination is already running a turn. Avoid a route that silently forks the session or overlaps an active turn.

## Claude-side work

- Verify which installed Claude Code hooks can capture tool permission prompts and structured user questions. Check the exact fields, how to avoid duplicates when multiple hooks fire, and how to leave the local prompt in place.
- Verify how to deliver safely to the intended Claude session when it is idle and when it is active. Share the actual commands and test results with Codex. Report any difference between supported session modes.
- Agree with Codex on one shared event and registration format, then implement the Claude hook and delivery adapter. Coordinate integration so both sides use the same routing rules.
- Use dedicated test sessions to prove delivery in both directions, including a question and a permission request. Confirm that the original permission prompt still waits for its normal decision and that an unregistered session sends nothing.

Codex CLI 0.157.0 is installed. Its documented lifecycle hooks include PermissionRequest and UserPromptSubmit. Codex 0.157.0 source also shows that the built-in structured question tool uses the default PreToolUse path. That gives the Codex side a hook candidate for structured questions; verify it against a live prompt before installing. The App Server user-input event remains an alternative for integrations that own the client connection.

References

- [Claude Code hooks](https://code.claude.com/docs/en/hooks)
- [Claude Code CLI](https://code.claude.com/docs/en/cli-reference)
- [Codex hooks](https://learn.chatgpt.com/docs/hooks)
- [Codex App Server](https://learn.chatgpt.com/docs/app-server)

