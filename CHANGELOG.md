# Changelog

## 0.0.1 — 2026-12-05 (research preview)

First public release.

- Relay questions, approvals and plan approvals from a child session to its upstream, and deliver the answer back into the child's open prompt. Claude Code and Codex, in every combination.
- First answer wins: the child's own prompt stays usable.
- Name, change or remove an upstream at any time (`relay upstream`), or at launch with `RELAY_UPSTREAM`.
- Context with every request: session name, goal, branch, first and latest prompt, and the latest prelays (short progress notes).
- `relay sessions`, `relay ledger`, `relay inbox`, `relay wait`.
- Skills for Claude Code and Codex, a one-command installer, and retries for busy upstreams.
- Research catalog of every prompt type in both harnesses and how to answer it.
