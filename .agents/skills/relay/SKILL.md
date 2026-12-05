---
name: relay
description: Manage this session's Upstream Relay route and goal, leave prelay progress notes, launch a child that reports to Codex or Claude, handle a child's request notification, or look up relay sessions and their request history.
---

# Relay

Read the shared instructions at `C:/Users/mrmal/le dev/Relay/skills/relay/SKILL.md`, including its Codex section.

In Codex, run `node "C:/Users/mrmal/le dev/Relay/codex/relay.cjs" <command>` for the shared relay commands. The wrapper uses this Codex thread's `CODEX_THREAD_ID` for attribution and self-service.

- Set or change the upstream at any point with `relay upstream codex:<id>` or `relay upstream claude:<id>`. Open relayed requests follow the current route. Use `relay sessions` to resolve a session title to its ID.
- Leave short progress notes with `relay prelay "<note>"`. Notes expire after 24 hours by default, and the three most recent unexpired notes accompany the next request.
- Read incoming request notifications with `relay inbox`. You can use `relay answer` or handle the native child prompt directly when you have access to it. The first response applied by the harness wins.
