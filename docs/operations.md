# Operations: backups, restore, the restore drill and daily reminders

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

## 7. Affiliate links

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
