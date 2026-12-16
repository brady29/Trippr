# Architecture decisions

One page per decision that shaped the code, with what was weighed and what it costs. Newest last.

| # | Decision | Date |
|---|---|---|
| [0001](0001-one-model-port.md) | Every AI feature asks one Model; Gemini and Claude are adapters behind it | 2026-12-16 |
| [0002](0002-tracing.md) | OpenTelemetry tracing with the GenAI conventions, off unless an endpoint is set | 2026-12-16 |
| [0003](0003-mcp-server.md) | An MCP server built from the agent's own tools, writing only suggestions | 2026-12-16 |
| [0004](0004-server-components.md) | Next.js 16, and Server Components only where the data is public | 2026-12-16 |
| [0005](0005-mobile-ci.md) | Generate the Capacitor Android project in CI instead of committing it | 2026-12-16 |
