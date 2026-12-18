# User tests: Trippr the way a person uses it

These are journeys a real person takes through Trippr, run on two browsers:

| Device | Browser | Screen |
| --- | --- | --- |
| `desktop` | Chrome | 1440×900, mouse and keyboard |
| `mobile` | Chrome as a Pixel 7 | 412×839, touch, phone user agent, 2.6× pixels |
| `mobile-safari` (opt-in) | Safari as an iPhone 15 (WebKit) | 393×659, touch. Turn on with `USERTEST_WEBKIT=1` |

After every step the run takes a screenshot of what the person sees and checks for what a person would notice. It ends with a report, `apps/web/usertest-results/report.md`, that says what a user would hit, step by step, with links to the screenshots.

They differ from the end-to-end tests in `e2e/`. Those check that features work and fail on any change. These describe the experience: a step that can't be done becomes a finding with a screenshot, the journey carries on, and the report reads like a usability test write-up.

## Running them

```bash
pnpm --filter @gadaboo/web exec playwright install chromium   # once (add webkit for mobile-safari)

# Every journey, on the local throwaway stack (needs FalkorDB: pnpm db:up)
pnpm usertest

# The look-around journeys, against a deployed copy
USERTEST_URL=https://gadaboo.ca pnpm usertest

# A Vercel preview (behind Vercel Authentication)
USERTEST_URL=https://<preview-address>.vercel.app \
VERCEL_AUTOMATION_BYPASS_SECRET=<secret> pnpm usertest

# One device, one journey
USERTEST_DEVICES=mobile pnpm usertest -g "Demo visitor"
```

Other settings: `USERTEST_FULLPAGE=1` takes whole-page screenshots instead of what fits on the screen, `USERTEST_VIDEO=1` records a video of each journey, `USERTEST_TRACE=1` keeps a Playwright trace of every journey (open it with `pnpm --filter @gadaboo/web exec playwright show-trace <file>`).

In GitHub, **Actions → User test → Run workflow** runs it on any URL (or, with the URL left empty, on the local stack in CI) and keeps the report and screenshots as the `usertest-remote` or `usertest-local` artifact. The report is also on the run's summary page.

## Where they run, and what that allows

| Target | How you sign in | Journeys |
| --- | --- | --- |
| Local (no `USERTEST_URL`) | Local sign-in by name. The API runs with `AUTH_DEV_LOGIN` on, on the throwaway graph `gadaboo_e2e`, reset and seeded every run, exactly as for the end-to-end tests | All of them, including ones that create trips and use up invites |
| A deployment (`USERTEST_URL`) | "Look around a sample trip first" (read-only, a made-up trip) or signed out | Only the look-around ones. Production and previews talk to the real API and the group's real data, so journeys that write (`target.canWrite`) skip themselves |

**Signed-in journeys on a deployment** would need a test account in Clerk: a Clerk user made for testing, its email and password stored as secrets (for example `USERTEST_CLERK_EMAIL` and `USERTEST_CLERK_PASSWORD`), and ideally a test trip kept apart from the real one. Any change such a journey made would land in the real database. That isn't set up; until it is, write-journeys stay local.

**Previews** are behind Vercel Authentication. For a run against one, the Vercel project needs a Protection Bypass for Automation secret (Vercel → the project → Settings → Deployment Protection), stored in GitHub as the repository secret `VERCEL_AUTOMATION_BYPASS_SECRET`. With it, the workflow also runs by itself each time Vercel finishes a preview. Without it, the preview run is skipped and pull requests run against production.

## The journeys

| Journey | File | Where |
| --- | --- | --- |
| First visit, signed out: is there a way in on the first screen, the guide, the data page | `journeys/first-visit.journey.ts` | Anywhere |
| Demo visitor: My trips, the route, a stop's activities, the map, booked, to book, activities, itinerary, today, back home | `journeys/demo-tour.journey.ts` | Anywhere |
| First-time planner: sign in, the new-trip form, create, trip setup, the route and its cost, add a stop | `journeys/new-planner.journey.ts` | Local |
| A friend opens an invite link on a phone, signed out, and joins | `journeys/invite-on-phone.journey.ts` | Local, phone only |

## What each step checks

- **Couldn't do it:** the step's action failed (a button wasn't there, a page didn't load). High.
- **Sideways scrolling:** the page is wider than the screen. High on a phone, medium on a laptop. Names what sticks out.
- **Tap targets:** buttons and links under 24×24 px (medium), and on a phone under 44×44 px (low). Links inside a sentence are exempt.
- **No accessible name:** a button or link with no text, label or title.
- **Text cut short:** text clipped by an ellipsis or a hidden overflow, with the full text so you can see what was lost.
- **Tiny text** on a phone (under 12 px), **broken images**, and **messages on screen** (anything with `role="alert"`).
- **Errors:** uncaught page errors, console errors, failed requests and responses of 400 and up (analytics and error reporting are ignored).
- **Slow steps:** over 8 seconds.
- **Couldn't find it in the menu:** `user.openPage()` looks for a link the way a person would (unfolding the menu and opening its groups) and only goes by the address if that fails, which it notes.

## For agents: how to test like a user

1. **Run it.** `pnpm usertest` (local, everything) or with `USERTEST_URL` for a deployment. On a deployment, only look around; never sign in with a real account or change data there.
2. **Read the report.** Start with `apps/web/usertest-results/report.md`. "What a user would hit" lists each problem once, with how often and on which devices.
3. **Look at the screenshots.** They are PNGs under `usertest-results/screenshots/<device>/<journey>/`, named by step. Open them (an agent can read images) and judge them as a person would: is it clear what to do next, does anything look broken, crowded or off on the phone. The automatic checks find layout problems; only looking finds confusing ones.
4. **Go beyond the scripts.** Write your own journey in `apps/web/usertest/scratch/` (ignored by git) and run it the same way. A template:

   ```ts
   // apps/web/usertest/scratch/budget.journey.ts
   import { expect, test } from "../fixtures";

   test("Organiser checks the budget on a phone", async ({ user, page }) => {
     await user.step("Look around the sample trip", () => user.signInDemo(), { required: true });
     await user.step("Open the trip", () => page.locator('a[href^="/trips/"]').first().click());
     await user.step("Find the cost of the trip", async () => {
       await expect(page.getByText(/per person/i).first()).toBeVisible();
     });
     await user.look("How the trip home looks now");
   });
   ```

   Then `pnpm usertest -g "budget"`. Use `user.step(title, action)` for each thing the person does, `user.look(title)` to screenshot and check without acting, `user.openPage(label, fallbackPath)` to go somewhere through the menu, `user.scroll(dy)` to scroll, and `user.flag(severity, kind, message)` to record something you noticed. Give steps the person's words ("Find the cost"), not the code's. Find things by role and visible name, as a person would, rather than by test id.
5. **Report back** with the problems that matter to a person, most serious first, each with its screenshot, device and step. Say which ones you only saw in a screenshot. If a journey here should stay, move it from `scratch/` to `journeys/`.

## Files

- `usertest.config.ts`: devices, target, and on a local run the same API and web servers as `playwright.config.ts`.
- `target.ts`: where the run points and whether it may write.
- `fixtures.ts`: the `user` fixture, its steps and checks.
- `reporter.ts`: writes `report.md`, `report.json` and the screenshots folder.
- `journeys/`: the scripted journeys. `scratch/`: yours, not committed.
