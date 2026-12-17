# 0001. Every AI feature asks one Model; Gemini and Claude are adapters behind it

**Status:** accepted, 2026-12-16

## Context

Eight features use a model: the trip agent, trip setup, the inbox reader, link lookup, start-from-a-link, the camera,
guide write-ups and the taste persona. Each once built its own Gemini request, its own retry and its own JSON
parsing, so a change to tool calling or budgets meant eight edits, and nothing could run on another provider.

## Decision

Features describe what they want (`src/ai/model.ts`: instructions, input, tools defined once with zod, an output
schema, limits and a deadline) and call `Model.answer()`. The runner (`src/ai/runner.ts`) owns the tool loop, budgets,
retries and validation. A `ModelAdapter` does one round with one provider: `gemini/adapter.ts`, `anthropic/adapter.ts`
and `scripted.ts` for tests. `AI_PROVIDER` picks one; unset, Gemini when it is set up, otherwise Claude with a key.

Provider differences stay in the adapter. Claude has no map grounding and no audio input, so the Claude adapter
reports each as degraded once and leaves it out. Web grounding becomes the web search tool, reading a page becomes
web fetch, and a 400 for a feature the account lacks (server-side fallback, JSON schema output, web fetch, web
search) drops that feature for the purpose and tries again.

## Consequences

- One contract test (`test/ai-adapter-contract.test.ts`) runs the same cases against all three adapters.
- Features can't use a provider-only feature without adding it to the port first. That is deliberate.
- Cost is recorded per call in the adapter (`ai.record`), so the AI budget and the Data page count both providers.
- The agent eval (`pnpm eval:agent`) runs on whichever provider is set; comparing them costs real money, so it is
  run by hand.
