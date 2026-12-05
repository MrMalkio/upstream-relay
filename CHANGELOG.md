# Changelog

## 0.0.2 — 2026-12-05

- Auto-allow policies: `relay policy set --cwd-prefix <dir> [--harness codex|claude] --allow-tools <list> [--deny-pattern <regex>]...` lets an upstream approve routine child requests without being woken. Applied when the request is raised, and by `relay wait`, `relay inbox` and the prompt hook for older requests. Questions are never auto-answered; a built-in deny list (merge, push to main, force push, `reset --hard`, `rm -rf`, `git clean`, `--admin`, secrets and credentials) always applies, and is matched against the request only, never the child's prompts. Each auto-answer is in the ledger as `auto:<policy id>`. Also `relay policy list | remove | check`.

## 0.0.1 — 2026-12-05 (research preview)

First public release.

- Relay questions, approvals and plan approvals from a child session to its upstream, and deliver the answer back into the child's open prompt. Claude Code and Codex, in every combination.
- First answer wins: the child's own prompt stays usable.
- Name, change or remove an upstream at any time (`relay upstream`), or at launch with `RELAY_UPSTREAM`.
- Context with every request: session name, goal, branch, first and latest prompt, and the latest prelays (short progress notes).
- `relay sessions`, `relay ledger`, `relay inbox`, `relay wait`.
- Skills for Claude Code and Codex, a one-command installer, and retries for busy upstreams.
- Research catalog of every prompt type in both harnesses and how to answer it.
