# 0003. An MCP server built from the agent's own tools, writing only suggestions

**Status:** accepted, 2026-12-16

## Context

Members asked to plan from the AI apps they already use. MCP is the standard way to give Claude, ChatGPT or an IDE
tools. The risks are a second code path for reading trips, and an outside model changing a group's plan without anyone
in the group seeing it.

## Decision

`POST /mcp` serves the agent's own read tools (`services/assistant/tools.ts`) with a `tripId`, plus `list_trips`,
`get_trip` (the snapshot the agent reads) and `suggest_changes`. Calls run as the member through the API's routes, so
role checks and private fields are exactly as in the app. The only write is `suggest_changes`: it runs the agent's
checks and stores cards in the member's agent thread, which the member applies in Gadaboo (or, as a viewer, posts in
trip chat for an editor). Stateless Streamable HTTP, since nothing needs a session.

Tokens: `POST /me/ai-apps` signs a 90-day token with `scope: "mcp"` that the API refuses everywhere but `/mcp`.
"Disconnect every AI app" moves a per-user generation number on, which ends every earlier token without keeping a
token list.

## Consequences

- No direct plan changes from AI apps. If members want them, the agent's `change_plan` with Undo is the path, behind
  the same "Ask me first" setting.
- Tokens are pasted into the client. OAuth for MCP would need an authorization server in front of Clerk; not done.
- One generation per user means revoking is all or nothing.
