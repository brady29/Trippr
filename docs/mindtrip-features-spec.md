# Fifteen Features Spec: Agent Edits, Guests, Photos, Booking and More

Dec 15, 2026 · Gadaboo · feature spec, ready to build in phases

## Overview

This spec turns a list of 15 features seen in Mindtrip into work that fits Gadaboo as it is today. Each feature says what exists now (with file references), what to build, and how we know it's done. Every feature is grounded in the code on `main` at `38e8328`.

| # | Feature | In one line | Phase |
|---|---|---|---|
| 1 | **Agent changes the plan** | "Add 2 nights in Chengdu" is applied straight away, with an Undo | 1 |
| 15 | **Voice and photo input** | Hold to talk, or attach a photo, in the agent panel | 1 |
| 7 | **Trip chat with @gadaboo** | A group chat inside each trip, with mentions and the agent in the room | 1 |
| 2 | **Start without signing in** | A guest gets a draft route first, then signs up to keep it and invite friends | 2 |
| 6 | **Taste quiz for each person** | One minute of questions at sign-up that shape recommendations and the first draft | 2 |
| 13 | **Shareable trips** | A public, read-only link to a route that anyone can copy into their own trip | 2 |
| 5 | **Start from a link or screenshot** | Drop in a TikTok, a screenshot or a PDF and get ideas or a whole draft trip | 2 |
| 4 | **More photos** | Photos on stop cards, the trip home page and the activities library | 3 |
| 9 | **A map to explore** | Tap a pin to see its photo or clip, vote, and add it. Every stop on the map | 3 |
| 10 | **Guides written by people** | Member guides, Wikivoyage in its own words, and trips turned into guides | 3 |
| 11 | **Near me now** | "What's good near me right now" on the Today page | 4 |
| 8 | **Camera and native app** | Point the camera at a menu or sign to translate it, then wrap the app for the stores | 4 |
| 12 | **Price tracking** | Watch a flight or hotel and get an alert when the price drops | 5 |
| 3 | **Book inside the app** | Affiliate links first, then booking hotels and activities without leaving Gadaboo | 5 |
| 14 | **Places outside Asia** | Full coverage for the next 150 cities, starting with Europe and North America | 6 |

The phases put the features that change how planning feels first (1, 15, 7), then the ones that bring in new people (2, 6, 13, 5), then the ones that make it look and explore better (4, 9, 10). Trip-day features (11, 8), money (12, 3) and world coverage (14) come last because they depend on outside accounts, providers or a lot of data work.

Phase 0 builds five pieces of shared plumbing that several features need. Nothing user-facing ships in phase 0 on its own.

## What exists today

The things this spec builds on, so nothing is built twice:

- **Agent.** `apps/api/src/routes/assistant.ts` and `services/assistant/`. Gemini (`ASSISTANT_MODEL`, default `gemini-4-neon`) streams answers over SSE with read-only tools (`tools.ts`). Editors get `propose_changes` (`proposals.ts`), which makes Apply cards (`add_activity`, `plan_activity`, `set_nights`, `add_stop`, `add_leg`). Apply replays the normal REST calls as the user (`changes.ts:232-310`) after a route version check. The system prompt says "You never change the plan yourself" (`service.ts:40`). Threads are private per member. Limit 30 questions a day (`ASSISTANT_DAILY_LIMIT`).
- **Writes and recompute.** Route writes in `routes/routes.ts` and `routes/explorer.ts` take a `version` for optimistic concurrency. Nothing derived is stored: `buildRouteView` recomputes dates, checks, budget and estimate on every read. `afterWrite` notifies the live hub. Undo exists only in the route editor's client (`apps/web/src/lib/route-edits.ts`).
- **Live updates.** SSE at `GET /trips/:id/live` (`src/live.ts`, `routes/live.ts`), with Redis pub/sub across instances.
- **Auth.** Clerk on the web, plus API-signed HS256 tokens for dev and the demo (`auth.ts`). The demo is a viewer token on the real seeded `asia-2027` trip and is blocked from every non-GET call (`app.ts:254`). Invites in `routes/trips.ts:224-258`. A guest-to-account merge already exists for the expense ledger (`routes/expenses.ts:277`).
- **Trip setup.** The five-step wizard (`components/new-trip.tsx`) posts `POST /trips` with `setup`, then `POST /trips/:id/setup` runs the Gemini planner (`services/setup/gemini-planner.ts`) or the rules planner. Answers are per trip, never per person.
- **Taste.** The Taste feed (`app/trips/[tripId]/swipe/page.tsx`) shows unvoted ideas with media. "Suggested for this stop" (`services/recommend/core.ts`) builds a group taste vector from votes on BGE-M3 place embeddings. No per-person profile is stored.
- **Inbox.** Paste (text only), Postmark email (PDFs and images) and Telegram photos go through the Gemini reader (`services/inbox/reader.ts`) and the lookup (`inbox/lookup.ts`, grounded on Google Search and Maps, pins from Nominatim). There is no upload from the web, and the API body limit is 64 KB.
- **Media.** `GET /trips/:id/media?ids=` (up to 20) returns a shared clip, a YouTube Short, a Wikidata or Commons photo, or an Openverse photo, each with a credit. Cached as `MediaCache`. Used only by the Taste feed.
- **Map.** MapLibre with OpenFreeMap tiles (`components/map/`, `app/trips/[tripId]/map/page.tsx`). Activities without coordinates are counted as "Not on the map yet". Stops without city coordinates are dropped (`lib/geo/stops.ts:7`). The pin card has facts and links but no photo or vote.
- **Today.** `app/trips/[tripId]/today/page.tsx` and `lib/today.ts`. No geolocation anywhere, but `Permissions-Policy` already allows `geolocation=(self)`.
- **Prices.** Estimates in `packages/rules/src/estimate.ts`. Flight snapshots from Travelpayouts (`services/flights/`) with drop detection (`FLIGHT_PRICES_DROP_PCT`). The Cloud Run job isn't created yet, and the flight home isn't tracked. No live hotel prices. Search links in `packages/rules/src/booking-links.ts` carry "no affiliate or tracking parameters".
- **Notifications.** A daily reminders job to Telegram and Postmark email. No web push.
- **PWA.** Manifest, service worker, IndexedDB offline store and an outbox for offline writes. No native app.
- **Data coverage.** 108 pipeline cities, all in Asia (`seed/cities.json`). About 10,700 world cities from GeoNames with ideas from a live Wikidata lookup, but no stays, areas or entry rules outside the 108.
- **Models.** Gemini only (Vertex AI, or `GEMINI_API_KEY`). This spec keeps it that way. Every new AI call goes through `services/gemini/client.ts`.

## Goals

- Talking to Gadaboo changes the trip. People stop hunting for the right button.
- Someone who lands on gadaboo.ca has a draft route in under two minutes, with no account.
- The first draft already feels like it was made for the people on the trip.
- Every finished trip can bring in the next one: a link someone can open, look at and copy.
- The app looks like a travel app: photos on every stop and idea, with the Boarding Pass look kept.
- On the trip, Gadaboo helps with what's in front of you: what's near, what this menu says.
- Gadaboo starts paying for itself through affiliate bookings.

**Not in this version:** a rewrite in React Native, booking flights inside the app (affiliate links only), paid plans or subscriptions, user-to-user messaging outside a trip, public profiles, offline translation, background location tracking.

## Phase 0: Shared plumbing

| # | Piece | Used by | Done when |
|---|---|---|---|
| P1 | Uploads | 5, 7, 8, 15 | Images, PDFs and short audio can be sent from the web to the API on the routes that need them |
| P2 | Change sets and server undo | 1, 7, 15 | Every change the agent makes is recorded with its inverse and can be undone by anyone who could have made it |
| P3 | Notifications | 7, 12, 11 | One place to send a member a notice by web push, Telegram or email, with per-member settings |
| P4 | AI budget | 1, 2, 5, 7, 8, 15 | Every Gemini call is counted against a per-user, per-guest and global daily budget |
| P5 | Covers | 4, 9, 13 | Each city and catalogue place has a cover photo ready without a live lookup |

### P1 Uploads

- Add `@fastify/multipart`, registered only on the routes below, each with its own limit. The global 64 KB body limit stays.

  | Route | Accepts | Limit |
  |---|---|---|
  | `POST /trips/:id/inbox/upload` | JPEG, PNG, WebP, HEIC, PDF | 3 files, 10 MB each |
  | `POST /seed` (start a trip from a file, guests allowed) | same | 1 file, 10 MB |
  | `POST /trips/:id/assistant` (multipart variant) | 1 image or 1 audio clip | image 10 MB, audio 1 MB |
  | `POST /trips/:id/chat` (multipart variant) | up to 4 images | 10 MB each |
  | `POST /camera` | 1 image | 10 MB |

- **Client side:** images are resized in the browser to at most 2048 px on the long side and re-encoded as JPEG at 0.85 before upload (`lib/image-resize.ts`, using `createImageBitmap` and a canvas). HEIC from iPhones goes through the same path, since Safari decodes it. Audio is recorded as Opus in WebM, or AAC in MP4 on Safari, and capped at 30 seconds.
- **Checks:** the API sniffs the first bytes and rejects anything whose type doesn't match the declared type. PDFs over 20 pages are refused.
- **Storage:** files are not kept by default. They are passed to Gemini as `inlineData` and dropped. Chat images (feature 7) are the exception: they go to a new private bucket `gs://<project>-trippr-uploads` under `trips/<tripId>/<uuid>.jpg`. They are served through `GET /files/:id`, which checks trip membership and returns a short-lived signed URL. A lifecycle rule deletes files from deleted trips after 30 days.
- **EXIF:** location and camera data are stripped from stored images (re-encoding through the canvas does this already, and the server checks again with `sharp`).

### P2 Change sets and server undo

Today the agent never writes on its own, and undo lives only in the route editor's browser state. Feature 1 needs undo on the server.

- New node `(:ChangeSet {id, tripId, routeId, actorId, via, summary, opsJson, inverseJson, createdAt, undoneAt})` linked `(:User)-[:MADE]->(:ChangeSet)-[:ON]->(:Route)`. `via` is `agent`, `chat` or `voice`.
- `opsJson` is the list of REST calls that ran, from the same `run()` path Apply uses today (`services/assistant/changes.ts:232-310`). `inverseJson` is built before the writes run, from the route as it stood:

  | Op | Inverse |
  |---|---|
  | add stop | delete that stop |
  | delete stop | add the stop back at its order, with nights, arrive mode, notes, plans and stay |
  | set nights | set nights back to the old values for every stop the call touched |
  | reorder | put back the old order |
  | plan or unplan an activity | the opposite, with the old day, start time and duration |
  | add, patch or delete a leg | delete, patch back, or add back the leg |
  | add an activity | delete the activity if no one has voted or commented on it since, otherwise leave it |
  | choose a stay | set the old stay back |

- `POST /changesets/:id/undo` runs the inverse as the user who asks, who needs the same role the change needed. It needs the route to be at the version the change set left it at. If someone has changed the route since, the undo returns 409 with "The route changed after this. Undo the later change first, or fix it by hand." It never half-applies: the inverse runs in order and, on the first failure, runs the forward ops again to put things back, then reports what happened.
- Booked legs and stays are never deleted by an inverse. If an undo would do that, it stops and says so.
- `GET /trips/:id/changesets?limit=20` lists recent changes for a "History" sheet on the route page.
- Change sets older than 30 days are deleted by the reminders job.

### P3 Notifications

- New module `services/notify/` with one function, `send(userId, notice)`, where a notice is `{kind, tripId, title, body, url, dedupeKey}`.
- **Channels:**
  - **Web push** (new). VAPID keys in Secret Manager as `trippr-vapid-private` and `trippr-vapid-public`. The service worker (`apps/web/public/sw.js`) gets `push` and `notificationclick` handlers. Subscriptions are stored as `(:User)-[:PUSH_TO]->(:PushSubscription {endpoint, p256dh, auth, createdAt})`. On iOS, web push works only when the app is added to the home screen (iOS 16.4 and later), so the prompt to turn it on appears only there.
  - **Telegram** and **email** reuse the reminders code.
- **Settings:** `GET/PATCH /me/notifications` stores per-kind channels: chat mentions, chat messages, price drops, agent changes by others, daily digest. Defaults: mentions and price drops by push, digest by email, the rest off.
- **Asking:** the browser permission prompt only appears after the member presses "Turn on notifications", never on page load.
- `dedupeKey` stops the same notice going out twice within a day.

### P4 AI budget

- New `services/ai-budget.ts` wrapping every Gemini call (assistant, setup, inbox, seed, camera, chat agent, transcription).
- Counters live in Redis when it's configured, otherwise in the graph as `(:Usage {key, day, calls, inputTokens, outputTokens})`.
- Limits, all configurable:

  | Who | Default per day |
  |---|---|
  | Signed-in member | 60 agent turns (replaces the 30 question limit), 6 setups, 40 inbox or seed reads, 40 camera reads |
  | Guest (feature 2) | 15 agent turns, 2 setups, 5 seed reads, 10 camera reads |
  | Each IP, guests only | 3 new guest accounts |
  | Everyone together | `AI_DAILY_BUDGET_USD` (default 15). Past 80%, guests are paused with "Gadaboo is busy, sign in to keep going". Past 100%, only members can use AI |

- Every call logs model, token counts and estimated cost (prices in config) as a structured log line, so Cloud Logging can chart spend.

### P5 Covers

- **Catalogue places:** the bundle already carries `wikidata_qid`. Add a pipeline step `covers` that reads each place's Wikidata P18 image and its Commons licence and author, and writes `cover: {file, width, height, author, licence, licenceUrl}` into the bundle. Places with no P18 get none. The bundle schema (`packages/contracts/src/catalogue.ts`) gains the optional `cover` field. `load-bundle` stores it on the activity.
- **Cities:** the same step for the 108 pipeline cities and for any world city as it is first used, from Wikidata P18 or, failing that, the Wikivoyage page banner (P948), which is made for this purpose. Stored on `City.cover`.
- **Ideas made by people or the inbox:** get a cover from the existing media lookup the first time they are shown, which caches it as today.
- **URLs:** Commons thumbnails are built as `https://upload.wikimedia.org/wikipedia/commons/thumb/<a>/<ab>/<file>/<width>px-<file>` at widths 320, 640 and 1280, so the browser picks with `srcset`.
- **Credits:** every photo shown has a small "i" that opens the author and licence, as the Taste feed does now.
- Add `upload.wikimedia.org`, `live.staticflickr.com` and the uploads bucket to the future CSP's `img-src`.

## Phase 1: Planning that just happens

### Feature 1: The agent changes the plan

**Today:** the agent proposes, a person clicks Apply. **After:** for editors, the agent makes the change and shows what it did with an Undo. People who want the old behaviour can turn on "Ask me first".

**Behaviour:**

- Editors and owners: the agent applies changes in the same turn. The answer ends with a **change card**: a short summary ("Added 2 nights in Chengdu after Chongqing. You're now home on Jun 14, one day later."), the before and after diff that cards already show, and **Undo**.
- Viewers: no change. The agent says what an editor could do, and offers "Ask the editors in chat" (feature 7), which posts the suggestion there as a card an editor can apply.
- **Always ask first**, even for editors, when a change would:
  - delete a stop, or remove more than 3 nights in total
  - move or break a booked leg or stay, or a must-do
  - push the trip past the "home by" date
  - touch a route other than the current one, unless the member named it
  - change more than 5 things at once
  
  These still come back as Apply cards, worded as a question.
- **"Ask me first"** is a per-member setting in the agent panel. On, every change becomes an Apply card, as today.
- The demo stays read-only. The agent there shows recorded turns as it does now.

**New kinds of change** (`services/assistant/proposals.ts` and `changes.ts`, with contracts in `packages/contracts/src/assistant.ts`):

| Kind | Calls | Example |
|---|---|---|
| `remove_stop` | `DELETE /stops/:id` | "Drop Guilin" |
| `reorder_stops` | `PUT /routes/:id/order` | "Do Seoul before Busan" |
| `move_nights` | `PUT /routes/:id/nights` | "Take a night from Osaka and give it to Kyoto" |
| `set_arrive_mode` | `PATCH /stops/:id` | "Take the train to Xi'an instead" |
| `unplan_activity` | `DELETE /stops/:id/plans/:activityId` | "Take the teamLab visit off" |
| `schedule_activity` | `PUT /stops/:id/plans/:activityId` with day and time | "Move the hot pot dinner to Friday at 7" |
| `patch_leg`, `remove_leg` | `PATCH` and `DELETE /legs/:id` | "Change the flight to the morning one" (only for unbooked legs) |
| `choose_stay` | `PUT /stops/:id/stays/:hotelId` | "Pick the cheaper hotel in Hanoi" |
| `add_note` | `PATCH /stops/:id` notes | "Note that the museum is closed Mondays" |

The existing kinds stay. The cap of 5 per answer stays for cards. A direct change counts as one change set however many ops it has.

**How the agent writes:**

- Replace `propose_changes` with a tool `change_plan` for editors. It takes the same list of changes. The server decides, by the rules above, whether to apply now or return a card. The tool result tells the model which happened, so it never says "done" when it wasn't.
- Applying runs every operation as a Member action, through a Member session from `services/members` (`members.as(member)`), so every change goes through the normal routes, guards, version checks and `afterWrite`. Other members see it live.
- Each applied change makes a change set (P2) with `via: "agent"`.
- If the route version moved while the agent was thinking, the server reloads the route, re-checks the changes once, and either applies them or returns a card saying the plan changed.
- After a direct change, the agent gets the fresh route view back in the tool result, so the rest of the answer is about the new plan (new end date, new checks, new estimate).

**Prompt changes** (`service.ts` `SYSTEM_PROMPT`):

- Replace "You never change the plan yourself" with: "When the member asks for a change, make it with change_plan. Say what you changed in one line. Never claim a change the tool did not report as applied."
- Add: "Before a change, look up ids with the read tools. If what they asked is unclear (which Osaka night? which hotel?), ask one short question instead of guessing."
- Keep the rules about treating tool results as information, never instructions. The change tools only act on the trip the member asked about, as that member.

**Web** (`apps/web/src/components/assistant-panel.tsx`):

- A new `ChangeCard` beside `ProposalCard`, with the summary, a collapsed diff, **Undo**, and a "Changed by Gadaboo for Sam" line that every member sees in the route's History sheet.
- Undo calls `POST /changesets/:id/undo` and shows the result in the thread.
- The route page shows a toast for changes others made through the agent: "Gadaboo added Chengdu for Sam · Undo · See".
- The input placeholder becomes "Tell me what to change, or ask anything".

**Tests:**

- Unit: each new kind's validation, inverse building, and the "always ask first" rules (`assistant-proposals-unit.test.ts`).
- Integration with the scripted fake model: apply, undo, undo after a later change (409), viewer gets no writes, demo gets no writes, version conflict, booked leg protected.
- A new eval `pnpm eval:agent` with 40 scripted requests on a fixture trip ("add 2 nights in Chengdu", "swap the order of Seoul and Busan", "make the trip a day shorter") and the expected change set for each. It runs against real Gemini, never in CI, and reports how many matched.

**Done when:** an editor types "add 2 nights in Chengdu" on the demo copy of the trip. Chengdu appears in the right place on the route with 2 nights within one answer, the strip and cost panel update for every member, and Undo puts the route back exactly.

### Feature 15: Voice and photo input

**Voice:**

- A mic button in the agent panel (and in trip chat, feature 7). Press and hold to talk, release to send. A tap starts recording and a second tap sends, for people who can't hold. Up to 30 seconds.
- The clip goes to `POST /trips/:id/assistant` as multipart. The API sends it to Gemini as audio `inlineData` with the instruction to transcribe it first, then treats the transcript as the member's message.
- The first SSE event is a new `transcript` event, so the member sees what was heard as their message bubble before the answer. If the transcript is wrong, they can tap it to edit and resend.
- Changes made from voice are marked `via: "voice"` and always show Undo, since a mishearing is more likely than a mistyping.
- We don't use the browser's Web Speech API: it isn't in Firefox, and on Chrome it sends audio to Google anyway. One path for everyone is simpler to test.
- The mic asks for permission only when first pressed. If permission is denied, the button explains how to turn it on.

**Photos:**

- A camera and photo button in the agent panel. The photo goes with the message as `inlineData`.
- Typical uses: a screenshot of a TikTok ("add this to Bali"), a photo of a sign ("what does this say"), a booking screenshot ("is this the right hotel"). Booking screenshots are read the way the inbox reads them, and offered as a "Save as booking" card rather than applied.

**Done when:** on a phone, holding the mic and saying "add a beach day in Bali" puts a beach idea on a free Bali day, and the transcript, the change card and Undo all show.

### Feature 7: Trip chat with @gadaboo

**Today:** comments exist only on activities (280 characters). The group talks in Telegram or elsewhere, and Gadaboo sends reminders there.

**Data:**

- `(:User)-[:WROTE]->(:Message {id, text, createdAt, editedAt, deletedAt, kind, refsJson, attachmentsJson})-[:IN]->(:Trip)`.
- `kind` is `member`, `agent`, `system` (for "Sam added Chengdu") or `card` (a change or suggestion card).
- `refsJson` holds links to stops, activities, legs and bookings. Mentioning `#Chengdu` or picking an idea from a picker adds a ref, which shows as a chip that opens the thing.
- Text up to 2,000 characters. Up to 4 images (P1).
- Reads: `(:User)-[:READ_UP_TO {at}]->(:Trip)` for unread counts.

**API** (`routes/chat.ts`, contracts in `packages/contracts/src/chat.ts`):

- `GET /trips/:id/chat?before=<id>&limit=50`
- `POST /trips/:id/chat` (viewers and up, since viewers already vote and comment)
- `PATCH /messages/:id` and `DELETE /messages/:id` (author, or the owner for delete)
- `PUT /trips/:id/chat/read`
- A new live change kind `chat` carrying the new message, so clients add it without refetching.

**@mentions:**

- `@Sam` notifies Sam (P3, "chat mentions").
- `@gadaboo` runs the agent in group mode:
  - The agent reads the last 30 messages, the trip, and the taste profile of every member (feature 6) so suggestions balance the group. The prompt says to name whose taste each pick serves ("Sam wanted food, Alex wanted views: the Shancheng Alleys do both").
  - It answers in the chat as `kind: "agent"`, streamed into the message.
  - Changes follow feature 1's rules **with the role of the member who mentioned it**. A viewer's @gadaboo can suggest but not change. Change cards in chat show who asked.
  - It counts against the asking member's AI budget.
- Activity comments stay, and each new comment also appears in chat as a small "commented on Hot pot" line, so there's one feed of the trip's talk.

**Web:**

- A **Chat** tab in the trip navigation with an unread badge. On phones it's a full screen with the input pinned to the bottom. On wide screens it's a panel beside the route.
- The private agent panel stays, for questions people don't want to ask in front of the group.

**Telegram:**

- Keep the bot for inbox links and receipts.
- A linked group can turn on "Mirror chat". Messages in the trip chat go to Telegram as "Sam: …", and messages in the Telegram group that mention the bot come back into trip chat. This is off by default.

**Moderation:** authors edit and delete their own messages. The owner can delete any. Deleted messages show "Message deleted". No message search in this version.

**Done when:** five members can chat in a trip, see each other's messages live, get a push when mentioned, and "@gadaboo find us a dinner everyone will like in Chengdu" returns picks that name whose taste each serves, with an Add button on each.

## Phase 2: Getting new people in

### Feature 2: Start without signing in

**Flow:**

1. The landing page (`components/welcome.tsx`) leads with **Plan a trip** (no account needed), above the sign-in card. The demo link stays below.
2. Pressing it calls `POST /auth/guest`, which makes a `User {id: "guest_<id>", guest: true}` and returns an API-signed token with a `guest` claim (30 days), stored in `trippr.token` as the demo token is.
3. The guest goes through the same new-trip wizard, the taste quiz (feature 6, optional), and setup. They get a full draft route.
4. They can edit the route, vote, and use the agent, within the guest AI budget (P4).
5. A banner on every page says "This trip is only on this device. Sign up to keep it and invite friends." Inviting, the calendar feed, the inbox email address, Telegram and sharing (feature 13) open a sign-up sheet first.
6. Signing up with Clerk calls `POST /auth/claim` with both tokens. The guest's memberships, votes, comments, assistant threads, change sets, taste profile and expense records move to the new user, following the ledger merge in `routes/expenses.ts:277`. The guest user is then deleted.

**Limits:**

- A guest owns at most 2 trips.
- Guest tokens are only for `POST /auth/guest` callers who pass Cloudflare Turnstile, checked on the server with `TURNSTILE_SECRET`. Turnstile is invisible for most people.
- 3 guest accounts per IP per day (P4).
- Unclaimed guests and their trips are deleted 30 days after their last visit by the reminders job. The banner says so after 20 days.

**Server:**

- The preHandler in `app.ts` learns a third kind of token. Guests can write to their own trips. They cannot use the invite, calendar, inbox email, Telegram or share routes, which return 403 with `code: "sign_up_needed"`, and the web app opens the sign-up sheet on that code.
- Guests count as one user for presence and live updates.

**Done when:** in a fresh browser, someone can go from gadaboo.ca to a draft route in under two minutes without an account, sign up, and find the same trip under My trips with nothing lost.

### Feature 6: Taste quiz for each person

**The quiz** (about one minute, every question skippable):

1. **Pace:** slow, balanced, packed.
2. **What you're into:** pick up to 5 from the existing tags (food, nature, history, nightlife, art, shopping, adventure, wellness, beaches, photography).
3. **This or that:** 6 pairs of catalogue places with photos (P5), chosen to split taste (a temple or a night market, a hike or a spa). Picks count as likes on those places.
4. **Food:** what you won't eat (vegetarian, no pork, no seafood, no spice, allergies as free text) and how adventurous you are.
5. **Money:** where you'd splurge and where you'd save (stays, food, activities, transport).
6. **How Gadaboo should talk to you:** short and direct, or chatty with detail.

The result is a short persona line ("Night-market hunter who'd rather walk than queue"), written by Gemini from the answers, which the member can change.

**Data:** `User.tasteJson` with `{pace, tags[], likes[], dislikes[], diet[], allergies, adventurousEating, splurge[], save[], tone, persona, updatedAt}` (contracts: `packages/contracts/src/taste.ts`). It belongs to the person and follows them to every trip.

**Where it's asked:** after sign-up, after accepting an invite, and once for guests before setup. It can always be changed under **Me → Your taste**.

**Where it's used:**

- **Recommendations** (`services/recommend/core.ts`): the "this or that" likes join each member's votes in the group vector, and the tags replace the cold-start tag boosts. A new member's taste counts from day one.
- **Trip setup:** the planner prompt gets a "Who's going" section with each member's persona, pace, tags and diet. Pace changes nights per city through the existing setup answers. The trip's `setupAnswers.interests` becomes the union of members' tags when not set by hand.
- **The agent:** the system prompt gets the asking member's persona, diet and tone, and in group mode everyone's.
- **Taste feed order:** ideas that match the viewer's tags come earlier.
- **Food:** diet and allergies flag ideas and menu translations (feature 8) that clash.

**Privacy:** other members see each person's persona line and tags, not their food notes. Allergies are shown to the agent and the camera only.

**Tests:** extend `eval-recommend.ts` with synthetic members who have only a quiz and no votes, and report how well the first 10 suggestions match their held-out likes compared to today's cold start.

**Done when:** two people with opposite quiz answers create trips to the same city and get visibly different first drafts and Taste feeds.

### Feature 13: Shareable trips

**Share link:**

- On a route, the owner presses **Share → Public link**. This makes `(:Share {id, slug, routeId, createdBy, createdAt, revokedAt, showNames, listed, views, copies})`. The slug is 10 random characters from `newToken()`.
- The page is `/t/:slug`, rendered on the server so link previews work. It shows the route strip, the map, each stop with its cover photo, nights and planned activities, the guide text (feature 10) and the estimate per person.
- **Never shown:** bookings, booking references, prices paid, expenses, the inbox, chat, private notes, member emails. Member names are hidden unless `showNames` is on, and then shown as first name and initial.
- An OG image per share (`/t/:slug/opengraph-image`, made with Next's `ImageResponse`): the route line on a map outline, the cover of the first stop, the title and "12 days · 5 cities".
- `noindex` unless the owner ticks **List in gallery**.
- Revoking is one button. A revoked slug shows "This trip isn't shared any more".

**Copy this trip:**

- **Copy to my trips** on the share page. Signed out, it starts a guest (feature 2).
- It makes a new trip owned by the copier with the route's stops, nights, arrive modes, planned activities (as ideas planned on the same day offset) and areas. Bookings, legs with booking details, votes, comments and members are not copied.
- It asks for a start date and moves everything to fit. Checks and estimates are recomputed as usual.
- The original's `copies` counter goes up. The owner sees "Copied 14 times".

**Gallery:** `/trips/popular` lists listed shares with the most copies in the last 90 days, filterable by country and length. It is shown on the landing page under the demo.

**The demo:** the demo becomes a listed share of a copy of the Asia 2027 route, with names hidden. The existing read-only demo login stays for showing the whole app.

**Done when:** a route shared to a friend's phone shows a preview card in Messages, opens without sign-in, and "Copy to my trips" gives the friend their own editable trip on their dates.

### Feature 5: Start a trip from a link or a screenshot

**Entry points:**

- **Landing page:** "Start from a link or a screenshot" next to Plan a trip. Guests allowed.
- **Trip Inbox:** an Upload button beside paste (P1), for screenshots and PDFs.
- **Share to Gadaboo:** the web app manifest gets a `share_target` so on Android, sharing a TikTok, Instagram post or photo to Gadaboo opens `/share` with it. The page asks which trip it's for, or "New trip". On iOS, which doesn't support share targets for web apps, the native app (feature 8) adds a share extension.

**What happens:**

- **Into an existing trip:** the file or link goes through the existing inbox reader and lookup, so a screenshot of a TikTok becomes an idea with a pin and links, as an email would today.
- **New trip:** `POST /seed` sends the link, text or file to a new reader mode, `seedReader`, that returns `{places[], cities[], country, suggestedDays, title, notes}`. The web app then opens the new-trip wizard prefilled with those cities and must-dos, and the places become ideas on the trip after setup.
- **Instagram** has no oEmbed. The reader gets the URL with Gemini's `urlContext` tool and the caption text if pasted. If it can't read the post, it says so and asks for a screenshot.
- **A list of places** (a screenshot of a "10 things in Seoul" post) becomes up to 10 ideas, one per place, each looked up. More than 10 waits for a person, as the inbox does today with articles.

**Done when:** a screenshot of a TikTok about a Chengdu hot pot place, dropped on the landing page, gives a guest a draft trip to Chengdu with that place as an idea on the map.

## Phase 3: Looks and exploring

### Feature 4: More photos

Keep the Boarding Pass look: navy board, sunrise orange, IBM Plex, ticket-shaped cards. Photos go inside that frame. They don't replace it.

**Where:**

| Place | What changes |
|---|---|
| **Stop cards** (`components/stop-card.tsx`) | A 16:9 cover of the city across the top of each card, with the city name in the split-flap type over a dark gradient. Collapsed cards show a small square thumbnail instead |
| **Trip home** (`app/trips/[tripId]/page.tsx`) | A hero strip of the route's city covers, one after another, behind the trip name. The night map stays below |
| **Activities library** (`app/trips/[tripId]/library/page.tsx`) | A grid view with 4:3 photos, title, tags and votes, and the current list view as a toggle. Grid is the default on phones |
| **Activity drawer** | A photo or clip at the top, as the Taste feed shows it |
| **Itinerary** | Small thumbnails beside planned activities |
| **Share page** (feature 13) | Covers on every stop |

**How:**

- Covers come from P5. Ideas without a cover get one from the media endpoint in batches of 20 as they scroll into view (`IntersectionObserver`).
- A shared `<Photo>` component (`components/photo.tsx`) with `srcset` at the three widths, `loading="lazy"`, `decoding="async"`, a fixed aspect ratio so nothing jumps, a blurred navy placeholder, and the credit button. We keep plain `<img>` rather than `next/image`, since images come from Commons and Flickr and resizing on Vercel would cost money for nothing.
- In Night mode, photos get a slight dim (`filter: brightness(0.85)`) so they don't glare.
- **Motion:** covers fade in over 200 ms. Stop cards lift slightly on hover. All motion is off under `prefers-reduced-motion`.
- **Offline:** "Save for offline" caches the 640 px covers of the route's stops.
- **Performance budget:** the route page stays under 1.5 MB of images on first load on a phone, and Largest Contentful Paint stays under 2.5 s on the demo trip (checked in `docs/performance.md`).

**Done when:** every stop card, the trip home and the library grid show a credited photo for every catalogue city and place that has one, and the route page meets the performance budget.

### Feature 9: A map to explore

**Fix what's missing first:**

- Write a one-off check (`scripts/map-gaps.ts`) that lists every stop and planned activity on the demo trip that isn't on the map, and why: city without coordinates, activity never looked up, lookup rejected for distance, or `not_found`.
- Fix the causes: cities without coordinates get them from GeoNames by name and country, activities never looked up go through "Find places", and rejected ones show at the city centre with an **Approximate** ring rather than being hidden.
- After this, stops are never dropped from the map. The "Not on the map yet" count only counts things with no city at all.

**Pin card** (the `DetailCard` in `app/trips/[tripId]/map/page.tsx`):

- The photo or clip on top (P5 and the media endpoint).
- Title, tags, the one-line summary, votes with up and down arrows that work right there, and the comment count.
- **Add**: for an idea not planned, "Plan at Chengdu" (the nearest stop) or "Plan for a day…". For a place not in the trip yet, "Add to trip".
- Link chips as today.
- On phones, the card is a bottom sheet that can be swiped up to the full activity drawer.

**Explore layer:**

- A new layer, **Explore**, off by default, turned on by an "Explore this area" button that appears when the map stops moving.
- It shows catalogue places in view that aren't ideas in this trip yet, from the existing search with `near=` and the map's centre and radius, up to 60 at a time, as small grey pins.
- Filter chips by tag, plus "Matches my taste" (feature 6).
- Tapping one gives the same pin card with **Add to trip**, which makes it an idea.

**Saved places:** a heart on any pin card saves it to the member's own **Saved** list (`(:User)-[:SAVED]->(:Activity)`), shown under Me and usable from any trip. This is the "collections" idea kept small. One list per person, no named collections yet.

**Done when:** every stop on the demo route is on the map, and tapping any pin shows a photo, working votes and an Add button. Turning on Explore near Chengdu shows places not yet in the trip, and one can be added in two taps.

### Feature 10: Guides written by people

We won't get 40,000 guides. We can get a human voice three ways, cheapest first.

**1. Wikivoyage in its own words.** Wikivoyage is written by travellers. The pipeline already keeps its text apart because it is CC BY-SA. On a city's page and a stop's drawer, show the Wikivoyage "See", "Eat" and "Get around" sections as written, under "From Wikivoyage travellers", with the link and licence. Share-alike applies to that text only, and it's shown unchanged, so the rest of the app is unaffected. The AI summaries stay on places, labelled as now.

**2. Member guides.**

- `(:Guide {id, title, bodyMd, cityCode, status, visibility, createdAt, updatedAt})`, `(:User)-[:WROTE]->(:Guide)-[:MENTIONS]->(:Activity)`.
- `visibility` is `trip` (members of one trip), or `public` (anyone, after review).
- An editor with a simple Markdown toolbar. Typing `@` then a place name links an idea, which shows as a card with its photo.
- Guides show on the city's ideas, on stop cards ("2 guides"), on map pins ("Mentioned in Sam's Chengdu guide") and on the share page.

**3. Turn a trip into a guide.** After the trip's last day, the trip home offers **Write it up**. It drafts a guide per city from what was planned, voted up and commented on, in the member's own comments where possible. Gemini only orders and links them and writes nothing it wasn't given. The member edits and publishes it.

**Public guides:**

- Need a signed-in author, a review by the app owner before going public (a queue at `/admin/guides`), and a **Report** button on every public guide.
- Show the author's first name and initial and the trip dates. No profile pages.
- Terms: a short note on publishing that the author licenses the guide to Gadaboo to show and that it must be their own words and photos. This needs a terms page (see Open questions).

**Later, not in this spec:** creator and tourism-board partnerships.

**Done when:** a city with Wikivoyage coverage shows its traveller-written sections with credit, a member can write and publish a guide that appears on stop cards and pins, and a finished trip can be turned into a draft guide in one press.

## Phase 4: On the trip

### Feature 11: Near me now

**On the Today page**, a new section **Near you now** under today's plans.

- A button **Show what's near me**. Pressing it asks for location once (`navigator.geolocation.getCurrentPosition`, with `maximumAge: 5 min`). Without permission, it uses tonight's hotel, then the stop's city centre, and says which.
- `GET /trips/:id/nearby?lat=&lon=&at=<local time>` returns up to 6 places within 1.5 km walking (widening to 5 km if fewer than 3), ranked by:
  - open now (from the catalogue's opening hours, `when.weekdays`, and OSM `opening_hours` where loaded)
  - fits the time of day (food at meal times, bars after 8 pm, sights in daylight)
  - group and personal taste (feature 6 and votes)
  - ideas already in the trip first, marked "On your list"
  - weather: indoor first when Open-Meteo says rain in the next 2 hours
- Each card has the photo, name, distance and walking minutes (distance at 4.5 km/h, plus 20%), why it's suggested ("You voted ramen up · open until 11 pm"), and **Go** (opens Google or Apple Maps walking directions, Amap in mainland China) and **Plan now** (plans it for today at the current time).
- **Ask Gadaboo** under the list opens the agent with "What's good near me right now?" and the location attached.

**Privacy:** coordinates are rounded to 3 decimal places (about 100 m) in the browser before sending. They aren't stored, logged or passed to Gemini unless the member asks the agent. The API's request logs drop the query string for this route.

**Done when:** on a trip day, pressing the button in a city on the route shows nearby places that are open, with walking times, within 2 seconds, and nothing about the location is stored.

### Feature 8: Camera and the native app

Build the camera in the web app first, since it works on phones today with `<input type="file" accept="image/*" capture="environment">`. Then wrap the app for the stores, which adds the iOS share sheet, reliable push and a home screen presence.

**Camera** (`/camera`, and a camera button on Today and in the bottom navigation during a trip):

- **Translate** (default during a trip in a country whose language isn't the member's): take a photo of a menu, sign or label. `POST /camera` with `mode: "translate"` sends it to Gemini with a schema: `{language, items: [{original, translated, note, flags[]}]}`.
  - For menus: each dish with a plain translation and a one-line note on what it is ("spicy, numbing Sichuan pepper"), and flags from the member's diet and allergies (feature 6): "contains pork", "may contain peanuts".
  - The result is a list under the photo, with an "Add to trip" button on dishes that becomes a note on today's stop.
  - A safety line on every allergy flag: "Check with staff. Translation can be wrong."
- **What's this:** a photo of a building, dish or view. Gemini with Google Search grounding says what it is, with a source link, and offers "Add as idea" with a pin from the phone's location if allowed.
- Photos aren't stored. Counted against the camera budget (P4).

**China:** Gemini and Google aren't reachable in mainland China without a VPN, but the phone talks only to gadaboo.ca and our API, which calls Gemini from Google Cloud. What matters is whether gadaboo.ca and the API's `run.app` address load in China. Most travellers use a roaming eSIM, which routes around this. Before the trip, test both addresses from a China-based checker and, if blocked, put the API behind the `gadaboo.ca` domain (`api.gadaboo.ca`) so there's one hostname to worry about.

**Native app:**

- **Capacitor** shell (`apps/mobile/`) that loads `https://gadaboo.ca` and adds native plugins. One codebase, no rewrite, and every web release reaches the app at once.
- Plugins: Camera (better capture and HEIC handling), Push Notifications (APNs and FCM, through P3 as a fourth channel), Geolocation, Share (to send share links), a Share Extension on iOS and an intent filter on Android so TikTok and Instagram can share into Gadaboo (feature 5), and Haptics.
- **Store review:** Apple rejects apps that are only a website in a frame (guideline 4.2). The native camera, share extension and push are what make this more than a wrapper, so they ship in the first version.
- Sign-in through Clerk works in the WebView. Test that Google sign-in is allowed in it, and if not, open sign-in in the system browser and return with a deep link.
- Build with GitHub Actions: Android with Gradle, iOS on a macOS runner with fastlane. Signing secrets in GitHub.
- Needs an Apple Developer account (US$99 a year) and a Google Play account (US$25 once), which the owner signs up for.

**Done when:** on a phone, photographing a Chinese menu gives a list of dishes in English with notes and allergy flags in under 8 seconds, and the app is in TestFlight and the Play internal track with camera, push and the share extension working.

## Phase 5: Money

### Feature 12: Price tracking

**Flights** (most of it exists):

- Create the `trippr-flight-snapshots` Cloud Run job (`scripts/setup-ops-jobs.sh`), daily at 09:05 UTC.
- Track the flight home and the flight out from `homeCity`, not just flights between stops.
- **Watch** on any flight leg and on the cost panel's flight lines. A watch is `(:User)-[:WATCHES {threshold, targetCad, since}]->(:Leg)`. Default threshold: the existing 15% drop.
- When a snapshot shows a drop past a watcher's threshold or under their target, send a notice (P3): "Chengdu to Xi'an is $142, down $38 since you started watching. Book or keep waiting". The notice links to the leg, which shows the price chart (`components/price-chart.tsx`) and the book-now-or-wait signal (`packages/rules/src/flight-signal.ts`).

**Hotels:**

- We have no live hotel prices. Spike first (`docs/hotel-prices-provider-spike.md`, in the style of the flight spike): compare hotel rate APIs that give rates by hotel and date, allow storing a daily price, and can later be booked through (feature 3). Check pricing, terms for showing and storing rates, and coverage in China and Southeast Asia. Pick one or say none fits.
- With a provider: shortlisted and chosen stays get a daily price for the stop's dates and group size. The stay card shows the price and a 30-day chart. **Watch** works as for flights.
- Without one: the watch is on the area's median price from Inside Airbnb, labelled as a typical price, refreshed monthly.

**Done when:** a watched flight's price drop reaches the watcher as a push within a day of the snapshot, with a chart and a book link, and the hotel provider decision is written down.

### Feature 3: Book inside the app

Two steps. The first earns money soon with little risk. The second is a larger project that needs a provider agreement.

**Step 1: affiliate links.**

- Sign up for affiliate programmes. The owner does this, not the app. Travelpayouts is the obvious start since we already use it for flight prices and it covers several of the sites we link to. Check which of Trip.com, Agoda, Booking.com, Klook and 12Go it covers and on what terms. Add others directly where a programme exists.
- `packages/rules/src/booking-links.ts` gains one place to add each site's affiliate parameter, from config (`AFFILIATES_JSON`, a map of site to parameters). With no config, links stay as today.
- Links go through `GET /go/:linkId` on our own domain, which counts the click (site, kind, trip id, no user data in the URL) and redirects. This tells us what people use.
- A small "We may earn a commission" line under every group of booking links, and a sentence in the privacy page.
- Update the comment at `booking-links.ts:187`, since it will no longer be true.

**Step 2: book hotels and activities without leaving.**

- Spike first, choosing an activities partner with a booking API (for example GetYourGuide's or Viator's partner programmes) and the hotel provider from feature 12. For each, check four things. Can we show their checkout inside our page, or must the person pay on their page? Who is the merchant of record? Who handles cancellations and support? What personal data would we hold?
- **We never take card details ourselves.** Payment happens in the provider's hosted checkout or embedded widget, in a sheet over Gadaboo.
- After a booking, the provider's confirmation (by webhook, or the confirmation email forwarded to the inbox as today) marks the stay or activity booked, with its reference, so checks and the itinerary know.
- Flights stay as affiliate links. Duffel is the named option if this changes later.

**Done when (step 1):** every booking link carries the affiliate parameters set in config, clicks are counted, and the disclosure shows. **Done when (step 2):** a member books an activity from its drawer, pays in the provider's checkout without leaving Gadaboo, and the activity shows as booked with its reference.

## Phase 6: The world

### Feature 14: Places outside Asia

Gadaboo already knows about 10,700 world cities with live Wikidata ideas. What's missing outside Asia is the full pipeline treatment: curated places, stays and areas, price levels, entry rules and good booking links.

- **Next 150 cities**, in three batches of 50, in `seed/cities.json`:
  1. Europe: the 50 most-visited cities (Paris, London, Rome, Barcelona, Amsterdam, Lisbon and so on).
  2. North America and Mexico, plus the Caribbean's main hubs.
  3. Oceania, the Middle East, North Africa and South America's top cities.
- **Pipeline:** the sources already cover the world (Overture, Foursquare OS, OSM, Wikidata, Wikivoyage). Inside Airbnb covers many European and North American cities. Run each batch through extract, curate (raise the overall budget from 8,000 to about 20,000 places), covers (P5), enrichment and embeddings. Check the laptop embedding run time and the FalkorDB VM memory before each batch, and resize the VM if needed.
- **Rules data:** `price-levels.ts` and `city-stay-levels.ts` gain values for the new countries and cities. Entry rules for the new countries (Schengen 90/180, ESTA, eTA, the UK ETA and others) for the visa-days check.
- **Booking links:** add Trainline or Omio for European trains and buses, Amtrak and VIA Rail for North America, and Hostelworld. Keep Booking.com and Airbnb for stays.
- **Map:** the default view fits the trip instead of East Asia (`apps/web/src/components/map/base.ts`, `createMap`). The landing globe sample already goes round the world.
- **Coverage label:** cities show **Full guide** (pipeline city) or **Basic** (Wikidata ideas only), so people know what to expect.
- **Evals:** add European and American queries to `eval-search` and `eval-recommend` fixtures.

**Done when:** a trip to Paris, Rome and Barcelona gets a draft route with areas to stay, curated ideas with photos, train links and a Schengen check, as good as a trip to Japan does today.

## Contracts and data summary

New and changed graph nodes and relationships (add constraints in `db/schema/falkordb.cypher` and the Neo4j dialect):

| Node or relationship | Feature |
|---|---|
| `ChangeSet`, `MADE`, `ON` | P2, 1 |
| `PushSubscription`, `PUSH_TO`, notification settings on `User` | P3 |
| `Usage` | P4 |
| `cover` on `Activity` and `City` | P5, 4 |
| `User.guest`, `User.tasteJson` | 2, 6 |
| `Message`, `WROTE`, `IN`, `READ_UP_TO` | 7 |
| `Share` | 13 |
| `SAVED` | 9 |
| `Guide`, `MENTIONS` | 10 |
| `WATCHES` | 12 |

New contract files in `packages/contracts/src/`: `changes.ts`, `chat.ts`, `taste.ts`, `share.ts`, `guide.ts`, `nearby.ts`, `camera.ts`, `notify.ts`. Changed: `assistant.ts` (new kinds, `transcript` event, change cards), `catalogue.ts` (`cover`), `dto.ts` (`cover` on activity and stop views, `guest` on `Me`).

New config, all optional with features off when unset:

| Setting | Feature |
|---|---|
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (secret) | P3 |
| `UPLOADS_BUCKET` | P1, 7 |
| `AI_DAILY_BUDGET_USD`, per-kind limits | P4 |
| `GUESTS=on\|off`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` (secret) | 2 |
| `AGENT_DIRECT_CHANGES=on\|off` | 1 (off falls back to Apply cards for everyone) |
| `CHAT=on\|off` | 7 |
| `SHARES=on\|off` | 13 |
| `AFFILIATES_JSON` | 3 |
| `HOTEL_PRICES_PROVIDER`, its key (secret) | 12 |

## Testing

Every feature follows the repo's existing layers:

- **Unit** (Vitest): rules and contracts in `packages/*/test`, pure web logic in `apps/web/src/**/*.test.ts`.
- **Integration** (`apps/api/test/*.test.ts` against FalkorDB, with the injectable fake models in `harness.ts`): every new route, including role checks, the demo staying read-only, guest limits and claim, undo, share redaction, and that no booking data appears on a share page.
- **End to end** (Playwright, `apps/web/e2e/`): one spec per phase:
  - Phase 1: agent adds a stop and undoes it, and chat between two browser contexts.
  - Phase 2: guest to draft route to sign-up claim, and opening a share link and copying it.
  - Phase 3: photos load on stop cards, and adding from a map pin.
  - Phase 4: near me with a mocked location.
- **Evals** (real Gemini, never in CI): `eval:agent` (new), `eval:inbox` (add screenshot and Instagram cases), `eval:recommend` (quiz cold start), `eval:camera` (new, 30 menu photos in Chinese, Japanese, Korean, Thai and Vietnamese with checked translations and allergens).
- **Security checks** for each new public surface: share pages, guest tokens, uploads and `/go/` redirects (only known sites, so it can't be used as an open redirect).

## Risks

| Risk | What we do |
|---|---|
| The agent makes a change nobody wanted | Ask-first rules for big or booked changes, Undo on every change, History sheet, "Ask me first" setting, and the `AGENT_DIRECT_CHANGES` switch |
| Guests run up the Gemini bill | Turnstile, per-IP and per-guest caps, and a global daily budget that pauses guests first |
| Public pages leak private trip data | Share pages built from a separate, allow-listed view model, not the member route view, with an integration test per field |
| Public guides with copied or harmful content | Review before publishing, a Report button, and terms |
| Photos slow the app down | Fixed sizes, lazy loading, `srcset`, and a performance budget checked on the demo |
| Wrong allergen translation | Clear warning on every flag, and never a "safe" label |
| App store rejection as a wrapped website | Native camera, share extension and push in the first build |
| Affiliate terms forbid how we link | Read each programme's terms before turning it on, one site at a time |
| Hotel rate APIs need a business agreement or traffic minimums | Spike before building, with the Inside Airbnb median as the fallback |
| Gadaboo isn't reachable in China | Test from a China checker before the trip, and use one `gadaboo.ca` hostname for web and API |

## Build order

Each step is one or more PRs that can ship on its own, behind its setting.

1. P2 change sets and undo, then feature 1 (agent edits). Biggest change to how the app feels, and it needs nothing outside the repo.
2. P1 uploads and P4 AI budget, then feature 15 (voice and photo).
3. P3 notifications (web push), then feature 7 (trip chat).
4. Feature 6 (taste quiz), then feature 2 (guests), which uses the quiz.
5. P5 covers, then feature 4 (photos).
6. Feature 13 (share and copy), which uses covers.
7. Feature 5 (start from a link or screenshot).
8. Feature 9 (map), feature 10 (guides).
9. Feature 11 (near me), feature 8 camera on the web.
10. Feature 12 flights, the hotel spike, feature 3 step 1 (affiliate links).
11. Feature 8 native app, feature 3 step 2, feature 14 batches.

Steps 1 to 3 touch the agent and live code. Steps 5, 6 and 14 are mostly the pipeline and web. They can run side by side in separate worktrees once phase 0 has landed.

## Open questions for the owner

1. **Agent default:** should editors get direct changes by default (this spec), or start with "Ask me first" on and let people turn it off?
2. **Guests:** is a 30-day life for unclaimed guest trips right?
3. **Accounts to sign up for:** Cloudflare Turnstile (free), Apple Developer (US$99 a year), Google Play (US$25), affiliate programmes (Travelpayouts and others), and later a hotel rates provider and an activities partner. Which ones, and when?
4. **Terms and privacy pages:** public guides, affiliate links, uploads and location all need wording in a terms and privacy page. Is there one to update, or do we write one?
5. **Gallery:** list public trips from day one, or only once there are a few good ones?
6. **World coverage order:** Europe first, or wherever the next real group trip is going?
