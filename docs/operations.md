# Operations: backups, restore, the restore drill, daily reminders, uploads, the AI budget, guides, the camera and the native app

# Operations: backups, restore, the restore drill, daily reminders, uploads, the AI budget, guests and the taste quiz

Production keeps everything the group has done (routes, votes, comments,
bookings, expenses, inbox items) in one FalkorDB graph on a small VM. This page
is the runbook for keeping a copy of it and getting it back.

There are three layers, each covering a different failure:

| Layer | Covers | How often | Kept |
|---|---|---|---|
| AOF on the VM's disk | A FalkorDB or VM restart | Every second (`appendfsync everysec`) | Live |
| Disk snapshots of the VM | The disk or VM being lost, a bad OS update | Daily | 14 days |
| Graph backups in Cloud Storage | A bad deploy or bad data written by the app; moving to a new database | Daily, checked by a restore drill | 14 daily, 8 weekly, 12 monthly |

## 1. Daily graph backup (Cloud Run Job)

The VM is only reachable inside the VPC, so the backup runs as a Cloud Run Job
from the API image, with the same network settings as the API. It exports the
graph, writes `trippr-YYYY-MM-DD.json.gz` to the bucket, restores that file
into a scratch graph and checks every label and relationship count matches,
then prunes old backups. Exit code 1 (a failed export, upload or drill) shows
up as a failed execution.

**Quickest:** run `scripts/setup-ops-jobs.sh` in Cloud Shell with the project selected. It creates the bucket,
this job, the reminders job (section 5), both daily schedules and the VM's snapshot schedule (section 2), using
the image, service account and web URL the live `trippr-api` service already has, then runs the first backup. It
is safe to run again, for example after setting up Telegram or Postmark.

By hand instead (replace the values in capitals; IMAGE is the image `trippr-api` runs, shown by
`gcloud run services describe trippr-api --region us-central1 --format='value(spec.template.spec.containers[0].image)'`.
Deploys push images tagged by commit, so there is no `:latest` tag):

```bash
gcloud storage buckets create gs://BUCKET --location us-central1 --uniform-bucket-level-access
```

```bash
gcloud run jobs create trippr-backup \
  --image IMAGE \
  --region us-central1 \
  --command node --args dist/backup.js,--drill \
  --network default --subnet default --vpc-egress private-ranges-only \
  --set-env-vars NODE_ENV=production,BACKUP_LOCATION=gs://BUCKET/graph \
  --set-secrets FALKORDB_URL=trippr-falkordb-url:latest \
  --memory 1Gi --task-timeout 900 --max-retries 1
```

```bash
gcloud scheduler jobs create http trippr-backup-daily \
  --location us-central1 --schedule "17 3 * * *" --time-zone UTC \
  --uri "https://run.googleapis.com/v2/projects/PROJECT/locations/us-central1/jobs/trippr-backup:run" \
  --http-method POST --oauth-service-account-email SCHEDULER_SA@PROJECT.iam.gserviceaccount.com
```

The job's service account needs `roles/storage.objectAdmin` on the bucket (it
deletes old backups), and the scheduler's account needs `roles/run.invoker` on
the job. `deploy.yml` updates the job's image on every deploy once it exists.

Settings: `BACKUP_LOCATION` (gs://bucket/prefix or a folder), `BACKUP_DRILL`
(`true` is the same as `--drill`), and `BACKUP_KEEP_DAILY` / `_WEEKLY` /
`_MONTHLY` (14 / 8 / 12).

Run it now, or locally:

```bash
gcloud run jobs execute trippr-backup --region us-central1 --wait
```

```bash
pnpm db:backup --location ./backups --drill
```

For a database GitHub can reach (AuraDB), `.github/workflows/backup.yml` does
the same export daily once `BACKUP_BUCKET` is set.

## 2. Disk snapshots of the VM

```bash
gcloud compute resource-policies create snapshot-schedule trippr-daily \
  --region us-central1 --daily-schedule --start-time 04:00 \
  --max-retention-days 14 --on-source-disk-delete keep-auto-snapshots
```

```bash
gcloud compute disks add-resource-policies FALKORDB_VM_BOOT_DISK \
  --zone us-central1-a --resource-policies trippr-daily
```

Snapshots of a free-tier disk are billed per GB stored; 14 days of a 10 GB disk
with little churn costs cents a month.

## 3. Restoring

Backups do not include place vectors (4 KB each); after a restore, run the
catalogue load job (`pnpm db:load-bundle`) to put them back. Everything the
group made is in the backup.

`pnpm db:restore` only writes into an empty graph, so it can never mix a
backup into live data. To bring production back from a backup:

1. Pick the backup: `gcloud storage ls gs://BUCKET/graph/`.
2. From a machine inside the VPC (or an SSH tunnel to the VM), restore into a
   new graph name:

   ```bash
   FALKORDB_URL=redis://VM_IP:6379 pnpm db:restore gs://BUCKET/graph --date 2026-11-27 --graph gadaboo_restored
   ```

   It applies the schema, rebuilds every node and relationship and checks the
   counts against the file.
3. Point the API at it: set `FALKORDB_GRAPH=gadaboo_restored` on the
   `trippr-api` service (and the jobs) and deploy. The old graph stays as it was
   until you delete it with `GRAPH.DELETE gadaboo`.
4. Run the load job for place vectors.

To restore a disk snapshot instead (the VM itself is gone), create a disk from
the newest snapshot, create the VM from it with the same static internal IP,
and the API reconnects on its own (it retries while the database boots).

## 4. The restore drill

The daily job's `--drill` proves every backup can be restored, but it restores
into the same FalkorDB. Once a quarter, and before the trip leaves, do the
whole thing by hand on a laptop, which also proves the instructions above:

```bash
pnpm db:up
```

```bash
gcloud storage cp gs://BUCKET/graph/trippr-$(date -u +%F).json.gz .
```

```bash
FALKORDB_GRAPH=drill pnpm db:restore trippr-$(date -u +%F).json.gz
```

Then start the API with `FALKORDB_GRAPH=drill`, open the trip and check the
routes, bookings and expenses look right. Note the date and how long it took
at the bottom of this page.

| Date | Backup | Time to restore | By |
|---|---|---|---|
| | | | |

## 5. Daily reminders (Cloud Run Job)

`node dist/reminders.js` works out each trip's digest for the day and sends
only what hasn't gone out before: free cancellation ending (7, 3 and 1 days
before, and on the day), the countdown (90, 60, 30, 14, 7, 3 and 1 days out,
with the top things still to book), fares that fell under their previous low,
a morning brief on each day of the trip (today's tickets, tonight's hotel, the
plans), and money still owed 1, 7 and 21 days after the trip. A quiet day sends
nothing. Sent reminders are recorded as `ReminderSent` nodes, so a re-run the
same day sends nothing new, and a failed day is retried the next.

It sends to each trip's linked Telegram chats (needs the bot's
`TELEGRAM_BOT_TOKEN`; editors can switch it off per trip on the Bookings page),
and by email to members who switch it on there, through Postmark when
`POSTMARK_SERVER_TOKEN` (a secret) and `REMINDERS_FROM_EMAIL` (a sender
signature in Postmark) are set.

Each member's copy goes through notifications (section 7) as the daily
digest: by email as above, and by push to members who turn the digest on for
their devices. For push from the job, add
`VAPID_PUBLIC_KEY=trippr-vapid-public:latest,VAPID_PRIVATE_KEY=trippr-vapid-private:latest`
to its `--set-secrets` once the keys exist.

```bash
gcloud run jobs create trippr-reminders \
  --image IMAGE \
  --region us-central1 \
  --command node --args dist/reminders.js \
  --network default --subnet default --vpc-egress private-ranges-only \
  --set-env-vars NODE_ENV=production,PUBLIC_WEB_URL=https://gadaboo.ca,REMINDERS_FROM_EMAIL=trips@YOUR_DOMAIN \
  --set-secrets FALKORDB_URL=trippr-falkordb-url:latest,APP_JWT_SECRET=trippr-app-jwt-secret:latest,TELEGRAM_BOT_TOKEN=TELEGRAM_SECRET:latest,POSTMARK_SERVER_TOKEN=POSTMARK_SECRET:latest \
  --task-timeout 600 --max-retries 0
```

```bash
gcloud scheduler jobs create http trippr-reminders-daily \
  --location us-central1 --schedule "41 22 * * *" --time-zone UTC \
  --uri "https://run.googleapis.com/v2/projects/PROJECT/locations/us-central1/jobs/trippr-reminders:run" \
  --http-method POST --oauth-service-account-email SCHEDULER_SA@PROJECT.iam.gserviceaccount.com
```

22:41 UTC is early morning across East and Southeast Asia, where the trip is.
Try it first with `pnpm reminders --dry-run`, or `--today 2027-04-10` to see
what a given day would send.

## 6. Photos and clips on swipe cards

Every photo and clip on a card is about the place. The API looks up each place's media the first time a swipe
card needs it, in this order, up to five items:

1. **The clip the group shared** (TikTok, YouTube, Instagram), played in the platform's own player.
2. **Short YouTube videos whose title names the place** (once a YouTube key is set; see below). "Chongqing hot
   pot" finds hot pot videos, and a title that doesn't name the place is skipped.
3. **The place's own Wikidata photo (P18) and video (P10).**
4. **Wikimedia Commons photos found by searching for the place** ("Chongqing hot pot"). Files whose name says so
   come first.
5. **Openly licensed photos from Flickr and other collections that name the place**, found through Openverse (see
   below).
6. **For sights only, photos taken near its pin**, and only those whose file name names it. Restaurants, food and
   markets never get nearby photos: around a hot pot restaurant they showed whatever the photographer saw (a
   market's pig carcasses), not hot pot.

**Caching.** Answers are cached in the graph (`MediaCache`): 30 days, 7 when nothing was found, 2 for TikTok
stills, which expire, and 1 when a source could not be reached (a rate limit, a timeout), so the card is tried again
the next day instead of staying empty for a month. Changing how the lookup works, or turning YouTube on, looks every place up again.

**Wikimedia.** Its APIs need no key. Requests carry `GEOCODER_USER_AGENT`, which names the app as Wikimedia asks.

**Turning lookups off.** `MEDIA=off` turns them off; shared clips still show.

**In the browser.** Photos load straight from `upload.wikimedia.org` and, for Flickr photos, `live.staticflickr.com`,
each with its author and licence. Clips start muted, and the speaker button on the card turns sound on.

**Flickr and other open collections (Openverse).** A card with fewer than three photos is also searched for on
[Openverse](https://openverse.org) (`api.openverse.org`), which indexes openly licensed photos from Flickr and other
collections. Only photos whose title or tags name the place are used, and never "no derivatives" licences, because a
card crops the photo. No key is needed: anonymous use allows 100 searches a minute and 1,000 a day per address (as
read from its response headers on 2026-12-05). Cloud Run shares its outgoing addresses with other projects, so that
allowance can run out; when Openverse says to slow down the API stops asking for the time it names, and the cards
it missed are tried again the next day. `OPENVERSE=off` turns it off. To give the app its own allowance, register an
application with Openverse and set `OPENVERSE_CLIENT_ID` and `OPENVERSE_CLIENT_SECRET` (the secret is a secret; the
deploy does not map these yet). Cards looked up before this source existed are topped up with one Openverse search
each, the next time somebody sees them; nothing else about them is looked up again.

**How many cards have photos.** The Data page (`/data`) shows, of the ideas looked up so far, how many have a photo or
clip, and how many have a Flickr photo (`GET /data/media`, counts only).

### What a stop's dates are usually like (climate)

Each stop in the route editor says what its dates are usually like in that city: "23° / 15° · rain 2 of 5 days", with
"hot" (usual highs of 32° or more), "cold" (5° or less) and "rainy season" (rain on about half the days or more)
flagged.

- **Where it comes from.** [Open-Meteo](https://open-meteo.com)'s historical weather API
  (`archive-api.open-meteo.com`, ERA5 reanalysis, CC BY 4.0): no key, free for non-commercial use (10,000 calls a
  day when this was written). The API asks for ten years of daily highs, lows and rain (2016 to 2025) at the city's
  pin and averages them by month (`packages/rules/src/climate.ts`); a stay across two months is blended day by day.
- **Once per city.** The twelve months are kept in the graph (`ClimateCache`) and never asked for again unless the
  city's pin moves. A route's cities are looked up three at a time within eight seconds; the rest arrive when the
  page asks again a few seconds later.
- **How good it is.** Reanalysis is a model of past weather on a grid of about 10 km, not a station: rainy days run a
  little high in cities (Tokyo in May: 12 against the station's 10 or 11). It says nothing about typhoons.
- **Turning it off.** `CLIMATE=off` (the default when `NODE_ENV=test`); stops then show nothing new.

### Near you now (location and the rain forecast)

The Today page's "Near you now" asks `GET /trips/:id/nearby?lat=&lon=&at=` for up to 6 of the trip's pinned places
within 1.5 km (5 km when fewer than 3 are that close), ranked in `packages/rules/src/nearby.ts`.

- **The location.** The browser asks for it only when someone presses "Show what's near me", and rounds it to 3
  decimals (about 100 m) before sending it. The API uses it for that answer only: it is not stored, and the request
  log drops this route's query string (`apps/api/src/log-redact.ts`). It reaches Gemini only if the member presses
  "Ask Gadaboo" and sends the question with the location in it. Cloud Run's own request log (outside the app) still
  records full URLs: keep its retention short, or exclude `/nearby` there, if that matters.
- **The rain forecast.** When rain is likely in the next 2 hours, indoor places come first. The forecast is
  Open-Meteo's (`api.open-meteo.com`, no key), asked about the area only (the point rounded to 1 decimal, about
  10 km) and kept in memory for 30 minutes per area. `NEARBY_WEATHER=off` (the default when `NODE_ENV=test`) ranks
  without it.

### Turning on YouTube clips

YouTube's search needs a key. The free quota is 10,000 units a day and each search costs 100, so about 100 new
places a day. Each place is searched once a month at most, so a trip's cards fit easily.

1. In the Google Cloud console for the project, open **APIs & Services → Library** and enable **YouTube Data API
   v3**.
2. Open **APIs & Services → Credentials**, choose **Create credentials → API key**, then restrict the key to the
   YouTube Data API v3.
3. Store the key in Secret Manager:

   ```bash
   printf %s 'THE_KEY' | gcloud secrets create trippr-youtube-api-key --data-file=-
   ```

   ```bash
   gcloud secrets add-iam-policy-binding trippr-youtube-api-key --member serviceAccount:RUNTIME_SA --role roles/secretmanager.secretAccessor
   ```

4. Set the repository variable `YOUTUBE_KEY_SECRET=trippr-youtube-api-key` (GitHub → Settings → Secrets and
   variables → Actions → Variables) and deploy again. The deploy maps it to `YOUTUBE_API_KEY`.

Locally, put `YOUTUBE_API_KEY=...` in `.env`.

## 7. Notifications (web push, Telegram and email)

One place in the API sends a member a notice (`services/notify/`): mentions in
a trip's chat, chat messages, price drops, plan changes the agent made for
someone else, and the daily digest. Each member picks the channels for each
kind under **Notifications** in the account menu (`/me`). The defaults are
mentions and price drops by push, the digest by email, and the rest off. The
same notice goes to a member at most once a day (`NoticeSent` nodes, pruned by
the reminders job after a week).

- **Telegram** goes to the member's own chat with the bot (needs
  `TELEGRAM_BOT_TOKEN`). The digest still goes to each trip's linked chats as
  in section 5.
- **Email** uses Postmark, as the reminders do.
- **Web push** needs a VAPID key pair. Without it, push is off and the
  settings page says so. Browsers ask for permission only after the member
  presses "Turn on notifications". On iPhone and iPad, push works only in the
  app added to the Home Screen (iOS 16.4 and later), so the button shows only
  there. When a push service answers that a subscription is gone (404 or
  410), the API forgets it.

### Turning on web push

1. Make a key pair (once; a new pair means every browser has to turn
   notifications on again):

   ```bash
   pnpm vapid-keys
   ```

2. Store both halves in Secret Manager:

   ```bash
   printf %s 'THE_PUBLIC_KEY' | gcloud secrets create trippr-vapid-public --data-file=-
   printf %s 'THE_PRIVATE_KEY' | gcloud secrets create trippr-vapid-private --data-file=-
   ```

   ```bash
   gcloud secrets add-iam-policy-binding trippr-vapid-public --member serviceAccount:RUNTIME_SA --role roles/secretmanager.secretAccessor
   gcloud secrets add-iam-policy-binding trippr-vapid-private --member serviceAccount:RUNTIME_SA --role roles/secretmanager.secretAccessor
   ```

3. Set the repository variables `VAPID_PUBLIC_KEY_SECRET=trippr-vapid-public`
   and `VAPID_PRIVATE_KEY_SECRET=trippr-vapid-private` and deploy again. The
   deploy maps them to `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` only when
   both are set.
4. Add the same two secrets to the reminders job (section 5) so the digest can
   go by push.

`VAPID_SUBJECT` (an `https:` address or `mailto:`) tells push services who
runs the server; it defaults to `PUBLIC_WEB_URL` when that is https. Locally,
put the two keys in `.env`; push works on `http://localhost`, but not on other
plain http addresses.

To check it end to end, turn notifications on at `/me` and press "Send a
test".

## 8. Uploads

The web can send photos and PDFs to the API as `multipart/form-data`, only on the routes that take them (today:
`POST /trips/:id/inbox/upload`, up to 3 files of 10 MB, 15 MB together; `POST /seed`, one photo or PDF of 10 MB; `POST /trips/:id/assistant`, one photo or a
30-second voice clip of 1 MB; `POST /trips/:id/chat`, up to 4 photos; `POST /trips/:id/chat/transcribe`, one voice clip). Everything else keeps the 64 KB JSON
limit. The API checks each file's first bytes against its declared type, refuses PDFs over 20 pages, and passes
inbox files to Gemini as inline data without keeping them. The browser makes photos smaller first (2048 px, JPEG).

Files Gadaboo keeps (trip chat photos) go to a private bucket and are read through `GET /files/:id`, which checks
trip membership and answers with a signed URL that works for 5 minutes. Metadata (location, camera) is stripped
with sharp before a photo is stored.

1. Create the bucket, private, in the API's region, with uniform access:

   ```bash
   gcloud storage buckets create gs://PROJECT-trippr-uploads --location=REGION --uniform-bucket-level-access --public-access-prevention
   ```

2. Let the API's service account write and read it, and sign URLs as itself (v4 signing on Cloud Run uses the IAM
   signBlob call):

   ```bash
   gcloud storage buckets add-iam-policy-binding gs://PROJECT-trippr-uploads --member serviceAccount:RUNTIME_SA --role roles/storage.objectAdmin
   gcloud iam service-accounts add-iam-policy-binding RUNTIME_SA --member serviceAccount:RUNTIME_SA --role roles/iam.serviceAccountTokenCreator
   ```

3. Set `UPLOADS_BUCKET=PROJECT-trippr-uploads` (the name, without `gs://`) and deploy.

4. Deleted trips: files live under `trips/<tripId>/`. Removing a deleted trip's folder after 30 days is not
   automatic yet; a lifecycle rule can only age out files, not tell which trips are gone.

Without `UPLOADS_BUCKET`, files go to `UPLOADS_DIR` (the system temp folder by default) and `GET /files/:id`
links to the API's own `/files/:id/raw`, signed with `APP_JWT_SECRET`. In production there is no local folder
unless `UPLOADS_DIR` is set, so kept files are off.

## 9. AI budget

Every AI call (the agent, trip setup, the inbox reader and place lookup, on Gemini or Claude) goes through
`services/ai-budget.ts`. Each feature takes one call from the caller's daily allowance before it runs, and every
model request is counted for spend.

| Who | Default per UTC day | Settings |
|---|---|---|
| Member | 60 agent turns, 6 setups, 40 inbox or seed reads, 40 camera reads | `AI_MEMBER_AGENT_TURNS` (or the old `ASSISTANT_DAILY_LIMIT`), `AI_MEMBER_SETUPS`, `AI_MEMBER_READS`, `AI_MEMBER_CAMERA` |
| Guest | 15 agent turns, 2 setups, 5 reads, 10 camera reads | `AI_GUEST_*` |
| Each address | 3 new guest accounts | `AI_GUESTS_PER_IP` |
| Everyone | `AI_DAILY_BUDGET_USD` (15) | Past 80%, guests are paused. Past 100%, only members can use AI |

- **What people see.** Over an allowance the API answers 429 with `code: "ai_limit"` (details: kind, limit,
  seconds until midnight UTC) and a `retry-after` header. A paused guest or outside sender gets `code: "ai_busy"`.
  An email or Telegram message that can't be read for this reason becomes an inbox item saying so; the webhook
  still answers 200. A trip set up with the rules planner and a pasted link read without Gemini cost nothing.
- **Spend.** Each Gemini request writes one log line, `"ai call"`, with `jsonPayload.ai`: `model`, `kind`,
  `userId`, `guest`, `inputTokens`, `outputTokens`, `cachedTokens` and `costUsd`. To chart it, make a
  log-based distribution metric on `jsonPayload.ai.costUsd` with the filter `jsonPayload.msg="ai call"`. At 80% the
  API logs a warning and at 100% an error, once a day per instance; an alert on the error is enough.
- **Prices.** Estimates only, from `AI_PRICES_JSON` (US dollars per million tokens; thinking counts as output).
  Google Search grounding is charged per request and isn't in the estimate. Check the prices against the Vertex AI
  price list when a model changes.
- **Counters.** In Redis when `AI_USAGE_STORE=redis` (the default with `LIVE_BUS=redis`), as hashes that expire
  after three days. Otherwise in the graph as `(:Usage {key, day, calls, inputTokens, outputTokens, costMicros})`,
  pruned after a week. If the counters can't be reached, AI keeps working and a warning is logged.
- **Answers per feature.** The Model tells the budget how each answer ended and what it used, every call it took
  added up. The Data page's "AI in use" (`GET /data/ai`) shows the last 7 days per feature: answers, the share that
  came back, cost and tokens per answer. Counts and averages only: no people, no prompts, no daily spend.

### Choosing the provider

Every feature asks one Model (`src/ai`): the feature says what it wants, and an adapter talks to one provider.
`AI_PROVIDER=gemini` (Vertex AI or `GEMINI_API_KEY`) or `AI_PROVIDER=anthropic` (`ANTHROPIC_API_KEY`, model
`CLAUDE_MODEL`, default `claude-opus-5-5`). Unset, it is Gemini when set up, otherwise Claude with a key. Both
adapters pass the same contract test (`test/ai-adapter-contract.test.ts`). On Claude, web grounding is the web
search tool, reading pages is web fetch, and map grounding and voice clips aren't available (each is reported once
and left out). To compare the providers on the agent eval, run `pnpm eval:agent` once with each setting.

### AI apps (MCP)

`POST /mcp` is an MCP server (Streamable HTTP, stateless, JSON responses), so a member can use their trips from
Claude, ChatGPT or an editor. The tools are the agent's own (`src/mcp/server.ts` lists them from
`services/assistant/tools.ts`), each with a `tripId`, plus `list_trips`, `get_trip` (the snapshot the agent reads) and
`suggest_changes`. Every call runs as the member through the API's routes, so role checks and private fields behave as
in the app. `suggest_changes` goes through the agent's checks and writes cards into the member's agent thread: an
editor applies them there, and a viewer's become suggestions to post in trip chat. Nothing from an AI app changes the
plan by itself. A suggestion counts as one agent turn in the AI budget.

- **Tokens.** Account page, "AI apps": `POST /me/ai-apps` makes a 90-day token with `scope: "mcp"`, which the API
  takes only on `/mcp`. "Disconnect every AI app" (`DELETE /me/ai-apps`) moves the user's `mcpGen` on, which ends every
  earlier token. Guests and the demo account can't connect AI apps.
- **Connecting.** In Claude Code: `claude mcp add --transport http gadaboo https://<api>/mcp --header "Authorization: Bearer <token>"`.
  Other clients take the JSON the account page copies (`mcpServers.gadaboo` with `url` and `headers`).
- **Not yet.** OAuth sign-in for MCP (so a client can connect without pasting a token) would need an authorization
  server in front of Clerk; until then tokens are pasted.

### Tracing

Set `OTEL_EXPORTER_OTLP_ENDPOINT` (OTLP over HTTP) to turn on tracing; put a backend's key in
`OTEL_EXPORTER_OTLP_HEADERS` (for example `Authorization=Basic ...` for Grafana Cloud, `x-honeycomb-team=...` for
Honeycomb, or Langfuse's OTLP endpoint with its keys). `OTEL_TRACES_SAMPLER_ARG` keeps a share of traces (default
all). Unset, the SDK is never loaded.

One trace per request: the request's span (named by its route pattern, with `x-trace-id` on the response), each
Cypher query under it, and for AI an `invoke_agent <feature>` span with a `chat <model>` span per round (provider,
model, tokens, finish reason, `gadaboo.ai.cost_usd`) and an `execute_tool <name>` span per tool call. AI attributes
follow OpenTelemetry's GenAI conventions, so backends that know them chart tokens and models without setup. Spans
never carry prompts, answers, request bodies, query strings, raw paths or query parameters. A caller's
`traceparent` is followed. With tracing on, Sentry leaves OpenTelemetry to the app and only reports errors.

## 10. Guides

Members write guides to the cities on their route (spec feature 10). A guide is a `Guide` node written by a
member, `FOR` a trip and `ABOUT` a city, with `MENTIONS` edges to the trip's ideas. Guides are Markdown, drawn by
the web app as plain React elements, so HTML anyone types only ever shows as text, and links must be `http(s)`.

- **Who sees what.** A draft is the author's alone. A published guide is for the trip's members. A public guide
  shows to everyone else (other trips' city pages, share pages, signed-out readers of its link) only once an admin
  approves it. Changing a public guide's text asks for review again.
- **Admins.** `ADMIN_USER_IDS` is a comma list of user ids (for example `user_2abc,user_2def`; a dev sign-in's
  id is `dev_` and its email with `@` and `.` replaced by `-`). Admins see `/admin/guides`: public guides waiting
  for review and reported ones, with Approve and Turn down (a note goes to the author). Reviewing a guide clears
  its reports. Unset, nobody can review and no public guide goes out.
- **Reports.** Readers can report a public guide. Each report is a `GuideReport` node and sends admins a
  "Reported guides" notice (push and email, once per guide until reviewed). Admins can switch those off in
  their notification settings like any other notice.
- **Write it up.** From the day after the trip's return date, the trip home offers to draft a guide per city from
  what was planned, voted up or commented on, with the member's own comments under each place. Gemini
  (`GUIDE_MODEL`, default `gemini-4-hydrogen`) only puts the places in order and counts as one agent turn; with no
  Gemini or no allowance left, they're listed in planned order. Cities the member has written up are skipped.
- **Share pages.** `publicGuidesForRoute(deps, routeId)` in `apps/api/src/services/guides/service.ts` returns the
  approved public guides of a route's trip for its cities, in route order, with authors as first name and initial.

### Wikivoyage's See, Eat and Get around

City pages and a stop's activities drawer show the See, Eat and Get around sections of the city's Wikivoyage
article as written, under "From Wikivoyage travellers", with a link to the article and its licence (CC BY-SA 4.0).
The API reads them from `seed/wikivoyage-sections.json` (or `WIKIVOYAGE_SECTIONS_FILE`) at start; with no file,
nothing shows. Make the file from the dump that `extract --source wikivoyage` downloads:

```sh
cd pipelines
uv run gadaboo-data extract --source wikivoyage      # downloads the English Wikivoyage dump once (~130 MB)
uv run gadaboo-data wikivoyage-sections               # reads it and writes ../seed/wikivoyage-sections.json
```

`--dump` points at another dump, `--cities` at another city registry, `--out-file` somewhere else. Long sections
are cut at a whole block and end with a link to the rest. Redeploy the API, or restart it, to pick the file up.

## 11. Affiliate links

Booking links (Trip.com, Booking.com, Agoda, Airbnb, Klook, 12Go, Trainline, Omio, Hostelworld and the rest) are
plain searches on each site. Gadaboo can add each site's affiliate parameters to them and count the clicks. This is
off until `AFFILIATES_JSON` is set; with it unset the links go straight to the sites exactly as before, nothing is
counted and no disclosure shows.

### How it works

- The web app builds every link in the browser (`packages/rules/src/booking-links.ts`). When `GET /auth/config`
  says `affiliates: true`, each link points at the API's `GET /go/:linkId` instead of the site, and a "We may earn a
  commission." line shows under each group of links.
- The link id is the provider, the search link and the trip id as base64url JSON (`goLinkId`). It is not signed: the
  browser has no secret and links must also work offline. What keeps it safe is the API: it reads the id
  (`readGoLinkId`) and redirects only to an `https` address on that provider's own hosts (`BOOKING_HOSTS`). Anything
  else is a 404, so `/go/` can't be used as an open redirect.
- The API counts the click as one `(:BookingClick)` counter per UTC day, site, kind (flight, stay, transport,
  activity) and trip. The trip is kept only when it exists. Nothing about who clicked is stored or sent. Then it
  redirects (302, `no-store`, `no-referrer`) with the site's parameters added by `withAffiliate`, the one place
  they are added.
- `/go/` needs no sign-in (a link opened in a new tab carries no token) and has its own per-address rate limit
  (3x `RATE_LIMIT_PUBLIC_PER_MINUTE`). Counts can be inflated by someone calling it on purpose; treat them as a
  guide to what people use, not as billing figures. The programmes' own dashboards are the record.

Clicks so far, from `redis-cli` on the VM (or `GRAPH.QUERY` in FalkorDB Browser):

```
GRAPH.RO_QUERY trippr "MATCH (c:BookingClick) WHERE c.day >= '2027-01-01' RETURN c.site, c.kind, sum(c.count) AS clicks ORDER BY clicks DESC"
```

### What the owner signs up for

Gadaboo never signs up for anything itself. Read each programme's terms before turning a site on, one site at a time
(some forbid cloaked or redirected links, or links in apps; check that a redirect through our own domain is allowed).

| Site (key in `AFFILIATES_JSON`) | Programme | Parameters it gives |
|---|---|---|
| `tripcom` (flights, hotels, trains) | Trip.com Affiliates, directly or through Travelpayouts | `Allianceid`, `SID` |
| `booking` | Booking.com Affiliate Partner Programme (direct) | `aid` |
| `agoda` | Agoda Partners, directly or through Travelpayouts | `cid` |
| `klook` | Klook Affiliate, directly or through Travelpayouts | `aid` |
| `12go` | 12Go affiliate, directly or through Travelpayouts | `z` (partner id) |
| `airbnb` | No open programme at the time of writing: leave it out | |
| `hostelworld` | Hostelworld affiliate programme (through its network) | as the network says |
| `trainline`, `omio` | Their programmes run through affiliate networks (Awin, Partnerize and others) | as the network says |
| `google-flights`, `smartex`, `korail`, `amtrak`, `viarail` | No programme: leave them out | |

Travelpayouts is the obvious start since Gadaboo already uses it for flight prices: in its dashboard, join the
Trip.com, Agoda, Klook and 12Go programmes and note what each says to add to a link. Some Travelpayouts programmes
only work through their own wrapped links (`tp.media/r?...&u=<link>`); those need a small change in `withAffiliate`
and `BOOKING_HOSTS` before they can be used, since plain parameters are all `AFFILIATES_JSON` holds today. The
parameter names in the table are the usual ones; use what the programme's own dashboard gives.

### Turning it on

`AFFILIATES_JSON` maps a site to the query parameters to add (they replace a parameter of the same name). It is not a
secret: the parameters end up in the links people open.

```json
{"booking":{"aid":"1234567"},"tripcom":{"Allianceid":"1234","SID":"5678"},"klook":{"aid":"9012"}}
```

1. Set the repository variable `AFFILIATES_JSON` to that JSON, on one line (GitHub → Settings → Secrets and
   variables → Actions → Variables), and deploy again. The deploy passes it to the API. An unknown site or bad JSON
   stops the API from starting, so check it locally first: `AFFILIATES_JSON='...' pnpm --filter @gadaboo/api dev`.
2. Open a trip's To book page, check that the links point at `/go/` and the commission line shows, and open one:
   the site's page should load with the parameters on the address.
3. Add the privacy sentence to the site's privacy page when there is one: "When you open a booking link we count the
   click (the site and the trip, not who you are), and the booking site may pay us a commission."

To turn it off, clear the variable and deploy again.

## 12. Shareable trips

`SHARES=on` turns on public links. Off by default: the owner's Share button then says sharing isn't on, every
`/shares/...` address answers 404 and the gallery is empty.

- **What a link shows.** `GET /shares/:slug` is built by `services/shares/view.ts` from an allow-list: the stops
  with their cities and cover photos, nights, arrive modes, planned activities (title, day, time, length and cover)
  and a rough cost per person from the rules estimate (no flights from home, nothing booked or entered). Never
  bookings, booking references, prices paid, expenses, the inbox, chat, comments, notes, emails or ids. Names only
  when the owner turns on "Show names", as first name and initial. `apps/api/test/shares.test.ts` checks every
  field against the allow-list: add a field to the view and the test together, or the test fails.
- **Slugs.** 10 characters from the same random tokens as invites. "Stop sharing" sets `revokedAt`: the page then
  says the trip isn't shared any more (410). Sharing again makes a new slug. A deleted trip or route counts as
  revoked.
- **Search engines.** `/t/<slug>` is `noindex` unless the owner lists it in the gallery. The API also sends
  `x-robots-tag: noindex` on the JSON.
- **Rate limits.** Share pages are limited per page (`RATE_LIMIT_PUBLIC_PER_MINUTE` x 6 for each slug, since the
  web server renders them from one address), copies per address (`RATE_LIMIT_PUBLIC_PER_MINUTE`). Both answer 429.
- **Counts.** Each page view adds one to `views` (the link preview image asks with `?count=0` and doesn't). Each
  copy adds one to `copies` and to a 90-day list the gallery sorts by, and links the new trip to the share with
  `(:Trip)-[:COPIED_FROM {at}]->(:Share)`.
- **Copying.** `POST /shares/:slug/copy` (signed in, not the demo) makes a new trip owned by the copier, starting
  on their date: stops, nights, arrive modes, the planned ideas on the same day of the trip (dates moved), and the
  areas to stay in. No bookings, legs, hotels, votes, comments, notes or members.
- **The demo share.** With `SHARES=on`, `DB_AUTO_SEED` (on start) or `pnpm db:seed` copies the demo trip's
  current route into a trip owned by a "Gadaboo" account and shares it, listed, names hidden. It is made once
  (`Share {demo: true}`): delete that node to make it again. The demo login is unchanged.
- **Data.** `(:Share {id, slug, routeId, tripId, createdBy, createdAt, showNames, listed, views, copies,
  recentCopies, revokedAt})-[:OF]->(:Route)`, unique on `id` and `slug`.

## 13. Guests

"Plan a trip" on the landing page starts a guest account on that device (spec feature 2): no sign-up, a
`guest_…` user and a 30-day token from `POST /auth/guest` with a `guest` claim, kept in `trippr.token` like the
other local tokens.

| Setting | Default | What it does |
|---|---|---|
| `GUESTS` | on, except in production without Turnstile | `off` hides "Plan a trip" and `POST /auth/guest` answers 404. Guests who already have a token keep working |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` | unset | Cloudflare Turnstile checks each new guest (the web runs the widget; the API asks Cloudflare once per token). Set both or neither |
| `AI_GUESTS_PER_IP` | 3 | New guests per address per UTC day (section 9) |

- **What guests can do.** Plan, edit, vote, comment, record expenses and ask the agent on their own trips, within
  the guest AI allowances. Up to 2 trips each. Inviting people, accepting an invite, calendar feeds, the inbox
  email address and Telegram answer 403 `sign_up_needed`, and the web opens the sign-up sheet. The list is
  `GUEST_BLOCKED_ROUTES` in `apps/api/src/services/guests/access.ts`; `requireAccount(user)` does the same inside a
  handler.
- **Signing up.** The web sends the new account's token to `POST /auth/claim` with the guest token in the body. The
  guest's memberships (the higher role wins), votes, comments, agent threads, change sets, who made what, to-dos,
  expenses (as the ledger merge does) and taste quiz move to the account, and the guest is deleted. Sending it
  again is harmless.
- **Cleanup.** The daily reminders job (section 5) deletes guests not seen for 30 days, with the trips only they
  are on; the run's summary counts them as `guestsDeleted`. The web's banner warns from day 20. A dry run
  (`--dry-run`) only logs them.

## 14. The taste quiz

A one-minute quiz after sign-up, after accepting an invite and for guests before trip setup (spec feature 6),
editable under "Your taste" on `/me`. Stored as `User.tasteJson` (`GET` and `PUT /me/taste`).

- **Persona line.** Written by Gemini (`TASTE_MODEL`, one short call, at most 3 a minute per person, skipped when
  the day's budget pauses guests) from the pace, interests, "this or that" picks and spending answers, never the
  food notes. Without Gemini, or when it fails, a plain line from the answers is used. A line the person writes
  themselves is kept.
- **Who sees what.** Other members see the persona line, interests and pace (`GET /trips/:id/tastes`). Diet and
  allergies go to the agent only (for the person asking) and are never shown to the group; the setup planner hears
  diets, not allergies.
- **Where it's used.** Quiz picks count as liked places in "Suggested for this stop" (half a vote each, shared like
  votes) and interests lean the cold start; the swipe feed puts ideas that fit the viewer's interests first after
  the group's votes; trip setup fills empty interests from the members and tells the planner who's going; the
  agent gets the asker's diet, allergies and tone. `pnpm eval:recommend` reports quiz-only groups.

## 15. Trip chat and voice

**Voice and photos in the agent panel** need nothing new: they use the agent's Gemini model. A voice clip (30
seconds at most, recorded in the browser) is sent to Gemini as audio and written out first; the member sees what
was heard, can tap it to fix and resend, and changes made from it are marked "voice" and keep their Undo. Each voice
question is one agent turn. A photo of a ticket or hotel booking from an editor is also read the inbox's way (one
read from `AI_MEMBER_READS`) and offered with "Save as booking"; it waits in the Inbox until saved.

**Trip chat** is off unless `CHAT=on`. With it off the Chat tab is hidden and the chat routes answer 404.

- Messages are `(:User)-[:WROTE]->(:Message)-[:IN]->(:Trip)`, read markers `(:User)-[:READ_UP_TO {at}]->(:Trip)`.
  Deleting a trip deletes its messages; chat photos are kept files (section 8) and go when their message is deleted.
- New and changed messages go out on the trip's live stream as `change` events of kind `chat`, which carry the
  message. The public demo never gets them.
- `@Name` sends the `chat_mention` notice; everyone else gets `chat_message` only if they turned it on in their
  notification settings (off by default).
- `@gadaboo` runs the agent as the member who wrote it: their role (viewers only suggest; editors apply cards) and
  one turn from their allowance. It reads the last 30 messages and answers into the chat, streamed. Group taste
  comes from `services/chat/group-taste.ts`, which returns nothing until the taste quiz fills it in.
- Activity comments and changes made in the agent panel also show in the chat as small lines.
- **Mirror chat.** In the Inbox's Telegram panel an editor can turn on "Mirror chat" for a linked group
  (`PUT /trips/:id/telegram/chats/:chatId/mirror`). Trip chat then goes to the group as "Sam: ...", and group
  messages that mention the bot come back into the chat. Links and photos in them still go to the inbox.

## 16. The camera and the native app

### The camera

`POST /camera` (spec feature 8) takes one photo from a signed-in member, as a form upload (`photo`, up to 10 MB,
JPEG, PNG, WebP or HEIC) with `mode` `translate` or `whats_this`. The web page is `/camera`; the trip menu shows it
while a trip is on, and Today links to it.

- **Translate** sends the photo to Gemini (`CAMERA_MODEL`, default `gemini-4-hydrogen`) with a JSON schema: the
  language, and per dish or line the original, a plain translation, a one-line note and the ingredients it contains or
  may contain. The flags come from those ingredients and the member's diet and allergies (`User.tasteJson`, from the
  taste quiz, feature 6), worked out by `menuFlags` in `@gadaboo/rules`, never taken from the model. Without a taste
  profile there are no flags, and the page says how to get them. Every allergy flag says "Check with staff.
  Translation can be wrong." Nothing is ever called safe: sentences saying so are dropped.
- **What's this** asks Gemini with Google Search grounding, and shows a source link only when it was in the search
  results the model got. "Add as idea" adds it to today's stop, pinned at the phone's location (rounded to about
  110 m) only when the member ticks "Pin it where I am".
- **Cost and limits.** Each read is one camera read from the member's daily allowance (`AI_MEMBER_CAMERA`, default
  40) and is metered like every other Gemini call (section 9). The demo account can't use it.
- **Nothing is kept.** The photo goes to Gemini as inline data and is dropped: no file, no upload node.
- **Checking quality.** `pnpm eval:camera` runs the menu photos in `apps/api/test/fixtures/camera-eval/` through the
  real model and prints dishes found, flags found, false alarms, any "safe" claims and the time per photo. It costs
  money and never runs in CI; the photos are added by hand (that folder's README lists the 30 to collect).

### Push to the native app

The iOS and Android app (`apps/mobile`, see its README) registers its device token with
`POST /me/push-subscriptions` as `{kind: "fcm" | "apns", token}`. Tokens are stored like a browser's subscription,
as `PushSubscription` nodes with `kind` and the endpoint `fcm:<token>` or `apns:<token>`, and
`DELETE /me/push-subscriptions` with the same body forgets one.

Sending to them goes through `services/notify/native.ts`. Until FCM sending is wired, its sender is a no-op: tokens
are kept, nothing is sent to them, and notices still go by web push, Telegram and email. `fcmRequest` builds the FCM
HTTP v1 call, so wiring it means getting an OAuth token for the service account (scope
`https://www.googleapis.com/auth/firebase.messaging`) and sending that request.

- `FCM_SERVICE_ACCOUNT` (a secret): the Firebase service account's JSON key, with the Firebase Cloud Messaging API
  Admin role. Keep it in Secret Manager as `trippr-fcm-service-account` and map it in the deploy like the VAPID keys.
  The API checks it has `project_id`, `client_email` and `private_key` at start and refuses to start otherwise.

### Reaching Gadaboo from China

Google (Gemini included) isn't reachable from mainland China without a VPN, but the phone never talks to Google:
it talks to `gadaboo.ca` (Vercel) and the API (Cloud Run), and the API calls Gemini from Google Cloud. So what
matters is whether those two hostnames load from China. Most travellers use a roaming eSIM, which routes traffic
through their home network and gets around this anyway.

**Before a trip to China**, test both from a China-based checker, following `scripts/check-china-reachability.md`.

**If the API's `run.app` address is blocked** (common: `*.run.app` shares Google's front end), put the API behind
the `gadaboo.ca` domain as `api.gadaboo.ca`, so there's one domain to worry about:

1. Map `api.gadaboo.ca` to the `trippr-api` Cloud Run service (a Cloud Run domain mapping, or a global external
   Application Load Balancer with a serverless NEG, which also works in regions without domain mappings). Google
   gives the DNS records to add.
2. Add those records at the `gadaboo.ca` DNS host. Nothing in this repo changes DNS; that is a manual step.
3. Set `PUBLIC_API_URL=https://api.gadaboo.ca` on the API (calendar feed links), and the web app's
   `NEXT_PUBLIC_API_URL=https://api.gadaboo.ca` in Vercel, then redeploy the web app.
4. Add `https://gadaboo.ca` to the API's `WEB_ORIGIN` if it isn't there, and test again from the checker.

Behind a Google load balancer the API still sits on Google's network, so it can stay blocked even with its own
hostname. If it does, the next step is a proxy in a region China reaches well (Hong Kong or Singapore) on a
non-Google host, which is out of scope here.

## 17. Starting a trip from a link or a screenshot

"Start from a link or a screenshot" on the landing page (and `/start`) reads a TikTok, an Instagram post, a YouTube
link, a pasted list, a screenshot or a PDF itinerary, then opens the new-trip wizard with the cities, a name, notes
and the places filled in (spec feature 5). Someone signed out starts as a guest first.

| Setting | Default | What it does |
|---|---|---|
| `SEED` | on | `off` hides the button and `POST /seed` and `POST /trips/:id/seed` answer 404 |
| `SEED_MODEL` | `INBOX_MODEL` | The Gemini model that reads the link, text or file |

- **Reading.** `POST /seed` takes JSON (`url`, `text`) or multipart (one JPEG, PNG, WebP, HEIC or PDF of 10 MB, with
  `text` and `url` fields). Gemini reads links with URL context on Google's servers; the API itself only calls
  TikTok's and YouTube's oEmbed (with `INBOX_LINK_PREVIEWS`). Instagram has no oEmbed, and when URL context can't open
  a post the answer says "Send a screenshot of it instead". Without Gemini, only cities named in pasted text are found
  and files answer 503.
- **Cost.** Each `POST /seed` is one read from the caller's allowance (section 9: 40 a day for members, 5 for
  guests). Adding the places after setup (`POST /trips/:id/seed`) looks each one up with Gemini, which is one more
  read when the place lookup is on (`INBOX_LOOKUP`).
- **Long lists.** At most 10 places become ideas straight away, each looked up for its links and pin. Up to 20 more
  are kept as inbox items marked "Part of a long list" for someone to add; anything past that is dropped. The items
  show in the trip's Inbox as "From the link … started the trip with".
- **Share to Gadaboo.** The web app manifest has a `share_target` (Android, once the app is installed): sharing a
  post, a link or up to 3 photos or PDFs to Gadaboo POSTs them to `/share`. The service worker keeps them in the
  `gadaboo-share-v1` cache (only the latest share; signing out clears it) and opens `/share`, where the person picks
  a trip (links and text go to the inbox like a paste, files like an upload) or "New trip". iOS needs the native
  app's share extension (feature 8).

## 18. Booking inside Gadaboo

Spec feature 3, step 2. The partner choice is in [booking-partners-spike.md](booking-partners-spike.md). Until a
partner agreement exists, `BOOKING_PROVIDER` is `none` (the default): there is no Book button, every route below
answers 404, and the booking links from section 11 stay as they are.

| Setting | What it does |
|---|---|
| `BOOKING_PROVIDER` | `none` (default) or `demo`. `demo` is made-up offers and a checkout page with no card fields and no payment, for local demos and tests. The API refuses to start with `demo` in production. A real provider adds its name here. |
| `BOOKING_WEBHOOK_SECRET` | A secret (16 characters or more) that signs the provider's webhook. Secret Manager, never a variable. For `demo` it can be left unset: one is derived from `APP_JWT_SECRET`. |

### How it works

- **Never a card.** The person pays on the provider's own page: in a frame in Gadaboo's Book sheet when the provider
  allows it, else in a new tab. Gadaboo keeps what was booked, its state, who booked it and the provider's
  reference. No traveller names, emails or card details; the provider holds those.
- `GET /activities/:id/offers?date=&people=` and `GET /stops/:id/stays/:hotelId/offers?people=` (any member) ask the
  provider what it sells for those dates and that group. The web shows Book on planned activities and on a stop's
  hotels when there are offers.
- `POST /bookings/checkout` (editors, signed-up accounts, not the demo) asks for the offers again, so the price is the
  provider's, makes a pending `(:User)-[:BOOKED]->(:Booking)-[:FOR]->(:Trip)` record and returns the provider's
  checkout address. Deleting the trip deletes its bookings.
- `POST /webhooks/booking/:provider` takes the provider's signed webhook. The provider's `verifyWebhook` checks the
  signature over the exact bytes; anything unsigned, wrongly signed or older than five minutes is a 403 and changes
  nothing. A confirmation marks the booking confirmed with its reference, makes a stay the stop's booked hotel for
  the booking's dates (a route write at the current version), sends the member a `booking_confirmed` notice (push and
  email by default; changeable on the Notifications page) and publishes a live change. The same event twice is
  ignored. If the provider later cancels a confirmed booking, the record turns cancelled and the member who booked
  gets a notice of the same kind (a stay stays marked booked for the group to change). A webhook for a booking Gadaboo
  doesn't know gets a 200, so the provider stops sending it. It shares the
  webhook rate limit (6x `RATE_LIMIT_PUBLIC_PER_MINUTE` per address).
- `GET /trips/:id/booking-records` lists the trip's bookings. The reference is shown to editors and to whoever booked;
  viewers and the demo see "Booked" only. A pending booking shows only to whoever started it.
- **The demo provider's page** is served by the API at `/booking-demo/checkout/:sessionId` (3x
  `RATE_LIMIT_PUBLIC_PER_MINUTE` per address). The session id is signed and expires after 30 minutes. Only
  `WEB_ORIGIN` may frame it. Confirm or Cancel sends the signed webhook to the API itself, as a real provider would.

Bookings so far:

```
GRAPH.RO_QUERY trippr "MATCH (b:Booking) RETURN b.provider, b.kind, b.status, count(*) ORDER BY count(*) DESC"
```

### Adding a real provider

1. Sign the partner agreement (the owner, not the app) and get sandbox keys. Put the API key and webhook secret in
   Secret Manager.
2. Write `apps/api/src/services/booking/<name>.ts` implementing `BookingProvider` (`offers`, `createCheckout`,
   `verifyWebhook` with the provider's own signature scheme), add it to `resolveBookingProvider` and the
   `BOOKING_PROVIDER` enum, and `<name>` to `BOOKING_PROVIDERS` in `packages/contracts/src/checkout.ts`.
3. Set `embeddable` from what the provider allows. If its checkout can only be framed from a page Gadaboo serves
   (LiteAPI's payment SDK renders into an element on our page), the adapter serves that page from the API, as the
   demo does.
4. Register `https://<api>/webhooks/booking/<name>` in the provider's dashboard and test with its sandbox.
5. Add a sentence to the privacy page: what the provider receives and that it is the merchant of record.

## 19. Email: your own mailbox and each trip's Gadaboo address

gadaboo.ca has two kinds of mail, on two names, because a domain's mail can go to only one provider:

| Address | Goes to | For |
|---|---|---|
| `you@gadaboo.ca`, `hello@gadaboo.ca` | Google Workspace | The team's own mail |
| `trip-name-code@trips.gadaboo.ca` | Postmark inbound, then the API | Each trip's shared inbox |

**Google Workspace** (the root domain). Sign up with gadaboo.ca, create the mailboxes, then add at Spaceship:

| Host | Type | Value |
|---|---|---|
| `@` | MX | `smtp.google.com`, priority 1 |
| `@` | TXT | `v=spf1 include:_spf.google.com ~all` |
| `google._domainkey` | TXT | the key from Admin console → Gmail → Authenticate email |
| `_dmarc` | TXT | `v=DMARC1; p=none; rua=mailto:you@gadaboo.ca` |

**Postmark** (the `trips` subdomain and the app's own mail):

1. At Spaceship: `trips` MX → `inbound.postmarkapp.com`, priority 10.
2. In the Postmark server: Settings → Inbound → set the inbound domain to `trips.gadaboo.ca`. The inbound webhook stays
   `https://<api>/inbound/postmark?secret=<INBOX_WEBHOOK_SECRET>`.
3. Sender Signatures → add the domain gadaboo.ca and add the DKIM TXT record and the `pm-bounces` CNAME → `pm.mtasv.net`
   it shows, so mail from `trips@gadaboo.ca` isn't marked as spam.
4. Put the Postmark server token in Secret Manager (or reuse the reminders one).

**GitHub variables** for the deploy: `INBOX_USER_DOMAIN=trips.gadaboo.ca`, `INBOX_REPLY_FROM=trips@gadaboo.ca` and
`POSTMARK_SECRET` (the Secret Manager secret's name). Without `INBOX_USER_DOMAIN` trips get the older
`<INBOX_EMAIL_ADDRESS local part>+<token>@inbound.postmarkapp.com` address instead; those older addresses keep working
either way.

**What happens to mail sent to a trip's address (`japan-spring-k3x9@trips.gadaboo.ca`):**

- The handle (the trip's name and a random code, made the first time someone opens the trip's inbox) finds the trip.
  Trip handles and usernames share one set of names, so neither can take the other's. **Make a new address** (owner)
  gives the trip a new code and retires the old address and the older +token one.
- The email is kept on the trip (`:InboxMessage`, the newest 300 per trip) and everyone on the trip can read it on the
  Inbox page, as are pastes and uploads; Telegram and Instagram messages aren't kept. The public demo account never
  sees an address and sees what was read from messages but not the messages.
- An email sent to several trips' addresses goes to each of them. Booking references and seats
  on the items read from it show to editors only, as on Bookings.
- From a member's account email, with the sender checking out (as below), editors' items are added straight away;
  viewers' wait for an editor. Either way the member gets a "here's what I added" email. Anything else waits on the
  inbox page for an editor and gets no reply.
- At most `INBOX_TRIP_UNVERIFIED_DAILY_LIMIT` (100) emails a day from senders who aren't verified members are read for
  one trip; the rest are dropped, and the first one dropped leaves a "Some emails weren't read today" note in the inbox.

**Personal addresses (`brady@trips.gadaboo.ca`), from before trips had their own.** No longer offered in the app (a
Clerk username isn't copied over any more), but anyone who picked a username keeps theirs, and **My email inbox** shows
for them:

- The username finds the user. An unknown username is dropped.
- Gemini reads it once, then it's matched to one of their trips by its dates (give or take two days) and cities.
  `brady+japan@…` picks the trip whose name starts with "japan". If it can't tell, it waits on `/inbox` for them to pick.
- When it's from the email on their account and the sender checks out (SPF for an aligned envelope sender, or DKIM
  from the From domain, read from the first `Received-SPF` / `X-Spam-Tests` / `Authentication-Results` header only),
  it's added straight away and they get a "here's what I added" email with a link to undo it. Anything else waits on
  the trip's inbox page for review and gets no reply.
- At most `INBOX_UNVERIFIED_DAILY_LIMIT` (20) unverified emails a day are read for one person; the rest are dropped.

After setting it up, send one real email to a trip's address and check it's added straight away. If it waits for
review instead, look at the headers Postmark sent (Postmark → Inbound → the message → Raw) and check the first
`Received-SPF` header names an `envelope-from` on the same domain as From.
