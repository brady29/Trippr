# The Instagram bot

Members send Reels and posts to Gadaboo's Instagram account with Instagram's own Share button, the way they already
send them to friends. Each one lands in the trip's Inbox **with its caption**, which a bare Reel link never carries
(Instagram's link preview returns no caption or author, so a pasted link gives the reader only an id).

## How it works

1. A member opens **Inbox → Share from Instagram** in Gadaboo, copies their code, and messages it to Gadaboo's
   Instagram account once. That links their Instagram account to the trip, as them. A code works once and for a
   week, so someone else who sees it can't link their own account as that member.
2. From then on they tap **Share** on any Reel or post and send it to the account. Meta's webhook delivers it as an
   `ig_reel` (or `ig_post`) attachment with the Reel's address and its caption. Gadaboo gives both to the inbox reader,
   the same one that reads forwarded emails and Telegram messages.
3. The bot replies in the DM with what it added ("Added: Shibuya Sky…"), or what is waiting in the Inbox for a check.
   The caption is kept on the Inbox item, so whoever checks it sees what the post said.

The webhook answers Meta within 10 seconds (`INSTAGRAM_WEBHOOK_WAIT_MS`); a message that takes longer (the place
lookup can take most of a minute) finishes after the answer. Cloud Run slows an instance's CPU once it has answered,
so such a message can take a while longer to land; deploying the API with `--no-cpu-throttling` avoids that, at the
cost of paying for the instance while it is up rather than per request. Meta never resends a message it got an answer
for, so each message is kept in the graph until it has been handled: if an instance stops part way through one, the
next webhook call or the next start (at least 3 minutes later) handles it again, up to 3 tries.

Story mentions and replies to the account's stories are ignored, and someone who messages the account without being
linked hears how to link at most once a day. Someone linked who sends more than 30 messages in a minute has the rest
skipped, and is told once a minute to send them again.

They can also send plain text and links, and photos of receipts, which become expenses paid by them. They can type
`trip` (which trip they're sending to), `top` (the group's favourite ideas), `help`, or `unlink`.

What it can't do:
- **Group chats.** Instagram has no bots in group DMs, so each person links their own account. A Reel shared in the
  group chat has to be sent to the account as well.
- **Reminders.** Meta allows replies only within 24 hours of the person's last message, so the daily reminders stay
  on Telegram and email.
- **Watching the video.** Only the caption and the person's own words are read, never the video. A Reel whose caption
  doesn't name the place may need a word about it ("ramen in Shinjuku").

Code: [`services/instagram/`](../apps/api/src/services/instagram/), [`routes/instagram.ts`](../apps/api/src/routes/instagram.ts),
tests in [`instagram.test.ts`](../apps/api/test/instagram.test.ts).

## Setting it up

You need an Instagram **professional** (Business or Creator) account for Gadaboo, and a Meta developer app. The bot
uses the *Instagram API with Instagram Login* (no Facebook Page needed).

1. **Make the account professional.** In the Instagram app: Settings → Account type and tools → Switch to professional
   account. Under Settings → Messages and story replies → Message controls, turn on **Allow access to messages**
   (connected tools).
2. **Create the Meta app.** On developers.facebook.com: My Apps → Create app → use case "Manage messaging & content on
   Instagram". In the app, open **Instagram → API setup with Instagram login**.
3. **Add the account and get a token.** Under "Generate access tokens", add Gadaboo's Instagram account and generate a
   token. It needs `instagram_business_basic` and `instagram_business_manage_messages`. This is a long-lived token
   (60 days); the API swaps it for a fresh one every week (checking when it starts and when a message arrives) and
   keeps the fresh one in the graph, encrypted with a key made from the app secret, so backups hold only ciphertext.
4. **Note the app secret.** Instagram → API setup with Instagram login → "Instagram app secret".
5. **Make a verify token.** Any random string of 16 or more characters, for example `openssl rand -hex 24`.
6. **Store the three secrets** in Google Secret Manager (project `trippr-...`), for example `trippr-instagram-token`,
   `trippr-instagram-app-secret` and `trippr-instagram-verify-token`, and give the API's service account
   *Secret Manager Secret Accessor* on them.
7. **Set the GitHub variables** (Settings → Secrets and variables → Actions → Variables):
   - `INSTAGRAM_TOKEN_SECRET` = `trippr-instagram-token`
   - `INSTAGRAM_APP_SECRET_NAME` = `trippr-instagram-app-secret`
   - `INSTAGRAM_VERIFY_SECRET_NAME` = `trippr-instagram-verify-token`
   - `INSTAGRAM_USERNAME` = the account's username, without the @
8. **Deploy** (Actions → Deploy → Run workflow), so the API has the secrets before Meta checks the address.
9. **Point the webhook at the API.** Back in the app's Instagram API setup, under "Configure webhooks": callback URL =
   the API's address plus `/instagram/webhook` (the address is shown at the top of the Cloud Run service
   `trippr-api` and ends in `.run.app`), verify token = the string from step 5. Verify and save, then subscribe to the
   **messages** field, and turn on webhooks for Gadaboo's account in the token list.
10. **Let the group in.** While the app is in development, only people with a role on it can message the bot. Under
    App roles → Roles, add each traveller as an **Instagram Tester**; they accept in Instagram (Settings → Website
    permissions → Apps and websites → Tester invites). For people outside the group you would need Meta's Advanced
    Access for `instagram_business_manage_messages`, which means App Review and business verification.
11. **Link and test.** In Gadaboo, open Inbox → Share from Instagram, copy your code, send it to the account, then share
    a Reel to it. The bot should reply within a few seconds.

Run it locally by putting the four `INSTAGRAM_*` values in `.env` and exposing the API with a tunnel (for example
`cloudflared tunnel --url http://localhost:8080`), then using the tunnel's address as the callback URL.

## If it stops answering

- **Replies fail with an OAuth error in the logs:** the token expired (nobody used Gadaboo for over 60 days, so it was
  never refreshed). Generate a new one (step 3) and add it as a new version of the secret; the new token wins over the
  stored one on the next deploy.
- **The logs say the stored token can't be opened:** the app secret was changed. The stored token is encrypted with a
  key made from the app secret, so a new secret can't read it and the API falls back to the token set on the server,
  which may have run out. Whenever you change the app secret, also generate a new token (step 3) and set it.
- **Nothing arrives at all:** check the webhook subscription (step 9), that the person is an accepted tester
  (step 10), and that "Allow access to messages" is on (step 1). Calls with a bad signature get a 403, so a wrong app
  secret shows in the Cloud Run request log.
