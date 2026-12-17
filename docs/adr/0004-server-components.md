# 0004. Next.js 16, and Server Components only where the data is public

**Status:** accepted, 2026-12-16

## Context

Every page was a client component that fetched from the API after loading. The plan was to move the read-heavy pages
(trip overview, Today, print, Data) to Server Components after upgrading to Next.js 16.

## Decision

Upgrade to Next.js 16 (Turbopack builds; `middleware.ts` renamed to `proxy.ts`). Move `/data` to Server Components: the
page reads the public API on the server with a five-minute data cache, and the usage panels stream in through
Suspense. Leave the trip pages as client components.

The trip pages read with the member's token, which the browser holds: the dev and guest tokens are in local storage,
and the app keeps API answers per account in IndexedDB for offline use. Rendering them on the server would mean moving
sign-in to cookies and giving up offline copies, which is a larger change than the upgrade.

## Measured

Production build, `/data`, a stub API on the same machine:

| | Client page (before) | Server Components (after) |
|---|---|---|
| Content in the first HTML | none (4 KB shell, spinner) | all of it (10 KB) |
| API calls from the browser | 7 | 2 (the sign-in config every page makes) |
| JavaScript transferred | 340 KB | 333 KB |

JavaScript barely moved: the root layout's providers (Clerk, TanStack Query, the board shell, Sentry) are about 1 MB
decoded and load on every page. Making the layout lighter is where JavaScript savings would come from.

## Consequences

- `Panel` and `Tag` live in a module with no `"use client"`, so Server Components render them without JavaScript.
- e2e sets `DATA_PAGE_REVALIDATE=0` so tests that change data see it on `/data` at once.
