# Overnight run, 2026-11-28: the ten improvements

All ten improvements from the review are built, tested and pushed to the branch `claude/upbeat-fermi-2dtc9b`
(no pull request was opened). Each commit passed lint, typecheck, the unit tests and the API test suite against a
local FalkorDB before it was pushed. Further work after the ten is listed at the end.

| # | Improvement | Commit | Where to look |
|---|---|---|---|
| 1 | Works offline | `45d0bc8` | Trip overview → Offline; `public/sw.js`, `lib/persist.ts`, `lib/outbox.ts` |
| 2 | Shared expenses | `6923cba` | `/trips/:id/expenses`; `rules/ledger.ts`, `routes/expenses.ts` |
| 3 | Daily reminders | `ca31400` | Bookings → Daily reminders; `rules/reminders.ts`, `dist/reminders.js` |
| 4 | Backups you can restore | `ec1238f` | `docs/operations.md`; `dist/backup.js`, `pnpm db:restore` |
| 5 | API hardening and scaling | `7d102de` | `services/rate-limit.ts`, `live.ts` (Redis bus) |
| 6 | Better order by travel time | `8b36fc5` | Route sidebar → Less travel; `rules/order.ts`, `GET /travel-matrix` |
| 7 | Route editor speed | `c7b4123` | `docs/performance.md` |
| 8 | Data coverage and real-group recommendations | `1cf44c1` | `/data` → Recommendations in use; `--cities trip` |
| 9 | Logic out of the biggest screens, component tests | `f6af589` | `apps/web/src/lib/*`, `components.test.tsx` |
| 10 | README and docs | this commit | `README.md`, this report |

## What each one does

**1. Offline.** A service worker keeps the app itself (built files cache-first; pages network-first with the saved
copy as the fallback). Each account's API answers are kept in IndexedDB, merged across tabs, and restored on start;
signing out forgets them. When the API or Clerk can't be reached, sign-in falls back to the last account on the
device and the banner says you're looking at the saved copy. "Save for offline" on the trip overview opens the key
pages (overview, current route, itinerary, bookings, expenses) in hidden frames so they're saved. New expenses
recorded offline wait in an outbox and are sent when the API answers; the Expenses page lists them. The app is
installable (manifest and icons). Tested end to end on the production build: a saved trip opens with the network
off.

**2. Expenses.** Any currency, with the rate to the trip's ledger currency (a rough default you can override);
equal, weighted ("2 for a couple") or exact splits that always add up to the cent; balances; the fewest payments
that settle everyone up, each with "Mark as paid"; guests for travellers who haven't joined (merged into their
account later, with their splits); spending by category; CSV export; live updates.

**3. Reminders.** A daily job works out each trip's digest and sends only what hasn't gone out: free cancellation
ending (7, 3, 1 days and the day), the countdown (90 to 1 days, with the top three things still to book), fare
drops, and settling up 1, 7 and 21 days after the trip. Telegram goes to the trip's linked chats; email goes through
Postmark to members who switch it on. Keys are recorded only when something was delivered, so a failed day retries.

**4. Backups.** The old weekly workflow could not reach the VM (it's inside the VPC), so production had no backup.
Now a Cloud Run Job from the API image exports the graph daily to Cloud Storage, restores it into a scratch graph and
checks every label and relationship count, then prunes to 14 daily, 8 weekly and 12 monthly. `pnpm db:restore`
rebuilds a backup into an empty graph (FalkorDB or Neo4j). The runbook covers disk snapshots and a restore drill.

**5. Hardening.** Per-address rate limits (600/min overall; 20/min for sign-in shortcuts and invite links; more for
calendar feeds and webhooks) with `Retry-After`; security headers on the API and the web app; live updates and
presence can go over Redis pub/sub (`LIVE_BUS=redis`, FalkorDB's own Redis), so the API can run more than one
instance (`API_MAX_INSTANCES`, `API_MIN_INSTANCES` repository variables).

**6. Better order.** Door-to-door minutes from stored timetables where the trip has them, travelOptions' estimates
otherwise; a local search (2-opt plus moving single stops) seeded with the shortest-distance order. On the e2e's
scrambled route it finds 46 h of travel instead of 85 h. Offline it falls back to the straight line.

**7. Speed.** A nights change shows in 17 ms (11 stops) and 21 ms (20 stops) on the production build; the quality
suite now holds CI to the spec's 100 ms on both. The route editor's JavaScript fell from 345 KB to 272 KB gzipped:
h3-js no longer loads with it, and the drawers load when opened.

**8. Data and recommendations.** Suggestions shown are recorded (once per member, stop and place; never the demo
account); `GET /data/recommendations` and the Data page show the share voted up or planned, and turned down, by
reason and position. "Not for us" on each suggestion. The pipeline takes `--cities trip` / `trip:current` to run
the trip's own cities first.

**9. Structure and tests.** The route editor, assistant panel, inbox, map page, leg form and left menu now use
small tested modules in `lib/`. Vitest runs component tests in jsdom (expense form, reminders card, better order).

## What you need to do

Nothing is broken without these, but the new jobs only run once they exist. Commands are in
[docs/operations.md](operations.md).

1. **Backups:** create the bucket, the `trippr-backup` Cloud Run Job and its Cloud Scheduler trigger, and the disk
   snapshot schedule for the VM. Then run the job once (`gcloud run jobs execute trippr-backup --wait`).
2. **Reminders:** create the `trippr-reminders` job and its trigger. For email, add a Postmark server token to
   Secret Manager and a verified sender (`REMINDERS_FROM_EMAIL`); without them only Telegram is used.
3. **Optional:** `LIVE_BUS=redis` and `API_MAX_INSTANCES` if you want more than one API instance;
   `API_MIN_INSTANCES=1` for no cold starts (costs a little).
4. **Before the trip:** on each phone, add Gadaboo to the home screen and press "Save for offline" on the trip.

`deploy.yml` updates both jobs' images on every deploy once they exist. The web app deploys through Vercel as before.

## How it was checked

- Unit tests: rules 235, contracts 31, web 99 (including 7 component tests). All pass.
- API: the whole suite against FalkorDB 4.22.1 **and Neo4j 5.26** in Docker (Docker Hub rate-limited the Neo4j pull
  for a few hours; it came down later in the run). All pass on both. Restoring a backup is tested on both: into a
  scratch graph on FalkorDB, and into the wiped database on Neo4j (Community has one database).
- End to end: the full Playwright suite on the production build, rerun after items 11 to 14, passed 124 tests with
  one skipped. The one failure is the 3D globe test: this container's network blocks `tiles.openfreemap.org`, so the
  globe draws an empty canvas. It isn't related to these changes. A nights change showed in about 20 ms on 11 and
  20 stops.
- Pipeline: ruff passes; pytest passes except 5 tests that need DuckDB's `icu` extension, which this container
  can't download. They fail the same way on `main`.

## Decisions worth a look

- Offline writes: only **new expenses** go to the outbox, because nothing can conflict with them. Route edits made
  offline still wait in the open tab (as before) and are lost if it's closed; the banner says to keep it open.
- Exchange rates start at the Bank of Canada's daily average (fetched at most once a day when someone asks, kept in
  the graph; the built-in table covers currencies the bank doesn't publish, and everything when it can't be
  reached). Each expense stores the rate it was entered with, so balances never move after the fact.
- The ledger currency can only change before the first expense, because shares are stored in it.
- `X-Frame-Options` is `SAMEORIGIN` (not `DENY`) so "Save for offline" can load pages in same-origin frames.
- Rate limits and the search allowance count per API instance.
- The reminders job runs at 22:41 UTC: early morning across East and Southeast Asia.

## Further work after the ten

**11. Today.** `/trips/:id/today` (Plan → Today in the menu): the current route's day as the group lives it. Before
the trip it shows day 1 with a countdown; after, the last day with a link to settle up. Tonight's hotel (check in or
out today, map link, hotel page), today's tickets with times, duration, operator and number, and the booking
reference and seat for editors (from the Bookings answer, so it's in the offline copy too), the plans in time
order with map links, and tomorrow at a glance. Step day by day with ← and →. It's one of the pages "Save for
offline" keeps. The daily reminders gained a **morning brief** on each day of the trip with the same facts.
Unit tests (`lib/today.test.ts`, `rules` reminders), API and e2e tests, and the accessibility and phone-width
checks for Today and Expenses.

**12. Bookings become expenses in one go.** Each booked ticket and hotel on the Bookings page has "Record as
expense": the Expenses form opens filled in (what it was, the group's price in CAD, the day, transport or stay)
and, once saved, the booking shows "In the expenses". Expenses keep the booking they came from (`source`, checked
by the API), so nothing is recorded twice by accident.

**13. Receipts through the inbox.** Forward a receipt by email (text, PDF or a photo attachment), paste it, or send
a photo to the Telegram bot, and Claude reads it into a shared expense in its own currency: paid by the sender,
split equally between everyone, with a note saying where to change it. Photos are passed to Claude as images (up to
three per email, 4 MB each; the largest Telegram size under 5 MB). In a Telegram group the bot can't tell which
member sent a photo, so the expense waits in the Inbox for whoever paid to accept it; in a direct chat it's recorded
straight away. A currency Gadaboo doesn't list waits for a person too. Tested with the fake reader and a fake
Telegram (the real Claude call is the existing reader with a new section in its instructions; `pnpm eval:inbox`
hasn't been rerun with receipts).

**14. To-dos before we go.** `/trips/:id/todos` (Book → To-dos): a to-do is done once for the group (and can be
assigned to someone) or by everyone (each member ticks their own; the list says who it's waiting on). Due dates,
suggestions worked out from the current route (passport validity six months past the return date, insurance, an
eSIM, saving the trip for offline; for China the entry check, Alipay or WeChat Pay and a VPN; e-visas for Vietnam,
Cambodia, Indonesia and Korea; a Japan Rail Pass when the route has rail legs in Japan), live updates, offline
copy, and nudges in the daily reminders three days before, the day before, on the day and once when late, naming
who still has to do it. Viewers can tick their own part of an each-person to-do.

**15. Day rates for expenses.** `GET /fx` and the expense form start from the Bank of Canada's latest daily
averages (Valet API, public, no key, free with attribution: the form says where the rate came from). The API fetches
them at most once a day, when someone asks, and keeps them in the graph for every instance; currencies the bank
doesn't publish (VND, THB and others) and an unreachable bank fall back to the built-in table, and stale stored rates
beat the table. `FX_RATES=off` turns it off. Expenses entered through the API or the inbox without a rate use the
same rates.

**16. The trip on paper.** `/trips/:id/print` (Itinerary → Print, or "Trip on paper" on Today): every day of the
current route with its tickets (times, numbers, and references and seats for editors), where you sleep and the plans,
in plain black on white. The menu, the offline banner and the button disappear when printing, and each day stays on
one page where it fits. It's one of the pages "Save for offline" keeps, so it can be printed from a saved copy.

**Review pass.** A code review of everything above found ten issues, all fixed with regression tests: the rate
limits could be dodged with a made-up `X-Forwarded-For` (the API now trusts only `TRUST_PROXY_HOPS` proxies, 1 on
Cloud Run); an expense queued offline could be saved twice (two tabs flushing at once, or a lost answer: each queued
expense now carries an id the API recognises, and tabs take a lock to send); signing out threw away unsent offline
expenses (the outbox now survives sign-out); the spreadsheet export allowed formula injection; the offline banner
could stay after the API came back without a network change; an exact split could give one person a negative share;
a killed restore left an index that blocked the next; long digests broke Telegram's 4096-character limit; switching
an assigned to-do to everyone failed; and calendar feeds were limited per address, which Google's shared fetchers
would hit (now per feed).
