# Checking that Gadaboo loads from mainland China

Do this a week or two before a trip to China, and again after any change to domains or hosting. Background and what
to do when something is blocked: `docs/operations.md`, "Reaching Gadaboo from China".

## The addresses to test

| What | Address |
|---|---|
| The web app (Vercel) | `https://gadaboo.ca/` |
| A web app asset | `https://gadaboo.ca/manifest.webmanifest` |
| The API's health check | `https://<the API's address>/health` (the `trippr-api` Cloud Run URL ending in `.run.app`, or `https://api.gadaboo.ca/health` once it has its own name) |

The API's address is at the top of the Cloud Run service `trippr-api` in the Google Cloud console, or
`gcloud run services describe trippr-api --region <region> --format 'value(status.url)'`.

## With an online checker

These run requests from servers inside mainland China. None needs an account for a basic test.

1. **Chinaz ping and speed test**: <https://ping.chinaz.com/> and <https://tool.chinaz.com/speedtest/>. Enter each
   address. Look for most provinces answering, with times under about 1 s. Timeouts from every node mean blocked.
2. **17CE**: <https://www.17ce.com/>. Enter the full https address; it tries from many Chinese ISPs (China Telecom,
   China Unicom, China Mobile). Check the HTTP status column says 200 for most of them.
3. **GreatFire Analyzer**: <https://en.greatfire.org/analyzer>. Shows whether a domain is known to be blocked and its
   recent history.
4. **Dotcom-Tools or similar**, with a Beijing or Shanghai location, for a full page load: the page should load its
   scripts and styles too, not only the HTML.

Test both the web app and the API: the web app can load fine while every call to the API fails, which looks like
"I can't reach the server" in the app.

## What counts as passing

- `https://gadaboo.ca/` loads with status 200 from most nodes of all three big ISPs.
- The API's `/health` answers 200 from most of the same nodes.
- A full page load finishes in under about 10 seconds.

## Writing it down

Add a line to the trip's notes or the ops log with the date, the checker used, the addresses tested, and the result
per address (for example "2027-04-20, 17CE: gadaboo.ca 200 from 28/30 nodes; run.app API timeouts from 30/30").
If the API is blocked, follow the steps in `docs/operations.md` to move it to `api.gadaboo.ca` and test again.
