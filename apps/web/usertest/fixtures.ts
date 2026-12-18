import { test as base, expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { E2E_API_URL, E2E_OWNER_INVITE } from "../playwright.config";
import { target } from "./target";
import { STEPS_ATTACHMENT, type Finding, type JourneyRecord, type Severity, type StepRecord } from "./types";

export type { Finding, JourneyRecord, Severity, StepRecord };

/**
 * The words people see on the way in. Kept in one place so a copy change on the
 * welcome or invite page is one edit here, not one per journey.
 */
export const WAY_IN = {
  /** The local sign-in's name field (local runs only). */
  name: /what should your group call you|your name/i,
  /** The button that sends the local sign-in. */
  signIn: /^(get started|sign in)$/i,
  /** The read-only demo: "Look around a sample trip first". */
  demo: /sample trip|demo/i,
};

/**
 * The user-test fixture. A journey drives the app the way a person would and
 * calls `user.step()` for each thing they do. After every step the fixture
 * takes a screenshot of what the person sees and runs a few checks a person
 * would notice (sideways scrolling, buttons too small to tap, text cut short,
 * errors on screen, broken images, failed requests, console errors). A step
 * that can't be done is recorded as a finding and the journey carries on,
 * because "I couldn't find the button" is the result of a user test, not a
 * crash. The reporter (reporter.ts) turns all of it into a readable report.
 */

interface StepOptions {
  /** Stop (and fail) the journey if this step fails, because later steps depend on it. Default false. */
  required?: boolean;
  /** Skip the screenshot and checks (for small in-between actions). Default false. */
  quiet?: boolean;
}

/** Network noise that says nothing about Trippr: analytics, error reporting, browser extras. */
const IGNORED_REQUESTS = [/sentry\.io/, /vercel-insights|\/_vercel\/(insights|speed-insights)/, /favicon\.ico$/, /clerk\.(accounts\.dev|com)\/v1\/environment/];

export class User {
  readonly steps: StepRecord[] = [];
  private pending: Finding[] = [];
  private stopped = false;

  constructor(
    readonly page: Page,
    private readonly info: TestInfo,
    readonly isMobile: boolean,
  ) {
    page.on("pageerror", (err) => this.flag("high", "page-error", `The page threw an error: ${firstLine(err.message)}`));
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const text = firstLine(msg.text());
      // A failed request is reported once, as a request below, not again as its console line.
      if (/Failed to load resource/.test(text)) return;
      this.flag("medium", "console-error", `Console error: ${text}`);
    });
    page.on("requestfailed", (req) => {
      const url = req.url();
      const why = req.failure()?.errorText ?? "failed";
      // Cancelled by the page itself (navigation, aborted fetch): not something a person sees.
      if (/ERR_ABORTED|NS_BINDING_ABORTED|cancelled/i.test(why) || IGNORED_REQUESTS.some((r) => r.test(url))) return;
      this.flag("medium", `request-failed:${shortUrl(url)}`, `A request failed (${why}): ${shortUrl(url)}`);
    });
    page.on("response", (res) => {
      const status = res.status();
      const url = res.url();
      if (status < 400 || IGNORED_REQUESTS.some((r) => r.test(url))) return;
      const severity: Severity = status >= 500 ? "high" : "medium";
      this.flag(severity, `http-${status}:${shortUrl(url)}`, `${res.request().method()} ${shortUrl(url)} answered ${status}`);
    });
  }

  /** Record something the journey noticed. It goes on the current (or next) step. */
  flag(severity: Severity, kind: string, message: string, samples?: string[]) {
    this.pending.push({ severity, kind, message, ...(samples?.length ? { samples } : {}) });
  }

  /**
   * One thing a person does. Failures are recorded, screenshotted and kept
   * going, unless `required` is set: then the journey stops there and fails,
   * since nothing after it can work.
   */
  async step(title: string, action?: () => Promise<void>, opts: StepOptions = {}): Promise<boolean> {
    if (this.stopped) return false;
    const index = this.steps.length + 1;
    const started = Date.now();
    let ok = true;
    let error: string | undefined;
    await base.step(title, async () => {
      try {
        await action?.();
        await this.settle();
      } catch (e) {
        ok = false;
        error = firstLine(e instanceof Error ? e.message : String(e));
      }
    });
    const ms = Date.now() - started;
    const record: StepRecord = { index, title, ok, url: this.page.url(), ms, findings: [] };
    if (error) record.error = error;
    if (!ok) record.findings.push({ severity: "high", kind: `step-failed:${title}`, message: `Couldn't do this step: ${error}` });
    if (ms > 8000 && ok) record.findings.push({ severity: "low", kind: `slow:${title}`, message: `This step took ${(ms / 1000).toFixed(1)} s` });
    if (!opts.quiet || !ok) {
      record.screenshot = await this.shoot(index, title);
      record.findings.push(...(await this.check().catch(() => [])));
    }
    record.findings.push(...this.pending.splice(0));
    this.steps.push(record);
    if (!ok && opts.required) {
      this.stopped = true;
      // The rest of the journey depends on this step, so the journey stops here (and counts as failed).
      throw new Error(`"${title}" couldn't be done, so the journey stopped: ${error}`);
    }
    return ok;
  }

  /** A step with no action: look at the screen as it is now. */
  look(title: string) {
    return this.step(title);
  }

  /**
   * Go to a page the way a person would: by its link in the menu. If the link
   * isn't on screen, open the menu or its groups first. Only if that fails,
   * go by the address and note that the person couldn't find it.
   */
  async openPage(label: string | RegExp, fallbackPath: string, expectPath = fallbackPath): Promise<boolean> {
    const page = this.page;
    const link = () => visible(page.getByRole("link", { name: label, exact: typeof label === "string" }));
    let found = await link();
    if (!found) {
      // A folded or slid-away menu: unfold it.
      const toggle = await visible(page.getByRole("button", { name: /^(unfold menu|open menu|menu)$/i }));
      if (toggle) {
        await toggle.click();
        found = await link();
      }
    }
    if (!found) {
      // Pages sorted into dropdown groups: open each closed group in the menu until the link shows.
      const groups = page.locator("nav, aside").getByRole("button", { expanded: false });
      const count = Math.min(await groups.count(), 8);
      for (let i = 0; i < count && !found; i++) {
        const g = groups.nth(i);
        if (!(await g.isVisible().catch(() => false))) continue;
        await g.click().catch(() => {});
        found = await link();
        if (!found) await page.keyboard.press("Escape").catch(() => {});
      }
    }
    if (found) {
      await found.click();
      await page.waitForURL((u) => u.pathname.startsWith(expectPath.split("?")[0]!), { timeout: 15_000 }).catch(() => {});
      return true;
    }
    this.flag("medium", `not-found-in-menu:${String(label)}`, `Couldn't find a "${String(label)}" link on this screen, so went there by its address`);
    await page.goto(fallbackPath);
    return false;
  }

  /** Scroll the way a thumb or a mouse wheel would. Falls back to scrolling the window. */
  async scroll(dy: number) {
    const { page } = this;
    if (this.isMobile) {
      // Pages that scroll inside a panel rather than the window: scroll whichever is under the middle of the screen.
      await page.evaluate((y) => {
        const mid = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
        let el: Element | null = mid;
        while (el && el !== document.body) {
          const s = getComputedStyle(el);
          if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight) {
            el.scrollBy({ top: y });
            return;
          }
          el = el.parentElement;
        }
        window.scrollBy({ top: y });
      }, dy);
    } else {
      await page.mouse.move(page.viewportSize()!.width / 2, page.viewportSize()!.height / 2);
      await page.mouse.wheel(0, dy);
    }
    await page.waitForTimeout(500);
  }

  /** Sign in as the read-only demo visitor, from the welcome page, as a person would. */
  async signInDemo() {
    await this.page.goto("/");
    await this.page.getByRole("button", { name: WAY_IN.demo }).filter({ visible: true }).first().click();
    // Signed in once the app has stored its token; some screens keep a demo button around afterwards.
    await expect
      .poll(() => this.page.evaluate(() => localStorage.getItem("trippr.token")), { timeout: 30_000, message: "the demo didn't sign in" })
      .toBeTruthy();
    await this.settle();
  }

  /** Local runs only: sign in with a name through the local sign-in form. */
  async signInLocal(name: string) {
    if (!target.canWrite) throw new Error("Local sign-in only exists on a local run");
    await this.page.goto("/");
    await this.page.getByLabel(WAY_IN.name).fill(name);
    await this.page.getByRole("button", { name: WAY_IN.signIn }).last().click();
    await expect(this.page.getByLabel(WAY_IN.name)).toHaveCount(0, { timeout: 20_000 });
  }

  /** Local runs only: sign in as the seeded trip's owner without the UI (for journeys that start deep in the trip). */
  async signInAsOwner(name = "Usertest Owner") {
    if (!target.canWrite) throw new Error("The seeded owner only exists on a local run");
    const login = await this.page.request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name } });
    expect(login.ok()).toBeTruthy();
    const token = (await login.json()).token as string;
    const accept = await this.page.request.post(`${E2E_API_URL}/invites/${E2E_OWNER_INVITE}/accept`, { headers: { authorization: `Bearer ${token}` } });
    expect([200, 404]).toContain(accept.status());
    await this.page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
  }

  /** Wait for the page to stop loading: network quiet (briefly) and no spinner. */
  private async settle() {
    await this.page.waitForLoadState("domcontentloaded").catch(() => {});
    await this.page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
    await this.page
      .locator('[role="status"][aria-busy="true"], [aria-label="Loading"], [aria-label="Connecting"]')
      .first()
      .waitFor({ state: "hidden", timeout: 10_000 })
      .catch(() => {});
    await this.page.waitForTimeout(300);
  }

  private async shoot(index: number, title: string) {
    const file = this.info.outputPath(`${String(index).padStart(2, "0")}-${slug(title)}.png`);
    try {
      await this.page.screenshot({ path: file, fullPage: process.env.USERTEST_FULLPAGE === "1", animations: "disabled" });
      return file;
    } catch {
      return undefined;
    }
  }

  /** The checks run on the screen after each step. */
  private async check(): Promise<Finding[]> {
    const raw = await this.page.evaluate(pageChecks, { mobile: this.isMobile });
    const out: Finding[] = [];
    const vw = raw.viewportWidth;
    if (raw.overflow > 1) {
      out.push({
        severity: this.isMobile ? "high" : "medium",
        kind: "sideways-scroll",
        message: `The page is ${raw.overflow}px wider than the ${vw}px screen, so it scrolls sideways`,
        samples: raw.overflowBy,
      });
    }
    if (raw.tinyTargets.length) {
      out.push({ severity: "medium", kind: "tap-target-tiny", message: `${raw.tinyTargets.length} buttons or links are smaller than 24×24 px, hard to tap`, samples: raw.tinyTargets.slice(0, 6) });
    }
    if (this.isMobile && raw.smallTargets.length) {
      out.push({ severity: "low", kind: "tap-target-small", message: `${raw.smallTargets.length} buttons or links are under the 44×44 px phones recommend`, samples: raw.smallTargets.slice(0, 6) });
    }
    if (raw.unnamed.length) {
      out.push({ severity: "medium", kind: "no-accessible-name", message: `${raw.unnamed.length} buttons or links have no name a screen reader can read`, samples: raw.unnamed.slice(0, 6) });
    }
    if (raw.truncated.length) {
      out.push({ severity: "low", kind: "text-cut-short", message: `${raw.truncated.length} bits of text are cut short`, samples: raw.truncated.slice(0, 6) });
    }
    if (raw.brokenImages.length) {
      out.push({ severity: "medium", kind: "broken-image", message: `${raw.brokenImages.length} images didn't load`, samples: raw.brokenImages.slice(0, 4) });
    }
    if (this.isMobile && raw.tinyText.length) {
      out.push({ severity: "low", kind: "tiny-text", message: `${raw.tinyText.length} bits of text are smaller than 12px on a phone`, samples: raw.tinyText.slice(0, 6) });
    }
    for (const text of raw.alerts) out.push({ severity: "medium", kind: `alert:${text.slice(0, 60)}`, message: `The page shows: "${text}"` });
    return out;
  }
}

/** Runs in the browser. Kept self-contained: no closures over Node values. */
function pageChecks({ mobile }: { mobile: boolean }) {
  const vw = window.innerWidth;
  const doc = document.documentElement;
  const describe = (el: Element) => {
    const name = (el.getAttribute("aria-label") || el.getAttribute("title") || (el as HTMLElement).innerText || el.getAttribute("alt") || "").trim().replace(/\s+/g, " ");
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute("role");
    return `${role ?? tag}${name ? ` "${name.slice(0, 50)}"` : ""}`;
  };
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) return false;
    if (el.closest('[aria-hidden="true"], [inert], .sr-only')) return false;
    return true;
  };

  // Sideways scrolling, and what sticks out.
  const overflow = Math.max(0, doc.scrollWidth - vw);
  const overflowBy: string[] = [];
  if (overflow > 1) {
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      if (overflowBy.length >= 4) break;
      if (!shown(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1 && r.width <= doc.scrollWidth && el.children.length === 0) overflowBy.push(`${describe(el)} reaches ${Math.round(r.right)}px`);
    }
  }

  // Tap targets.
  const interactive = Array.from(
    document.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="option"]'),
  ).filter(shown);
  const tinyTargets: string[] = [];
  const smallTargets: string[] = [];
  const unnamed: string[] = [];
  for (const el of interactive) {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    // Links inside a sentence are exempt from target size (WCAG 2.5.8).
    const inlineLink = el.tagName === "A" && s.display === "inline";
    const isCheck = el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio");
    if (!inlineLink && !isCheck) {
      if (r.width < 24 || r.height < 24) tinyTargets.push(`${describe(el)} ${Math.round(r.width)}×${Math.round(r.height)}`);
      else if (mobile && (r.width < 44 || r.height < 44)) smallTargets.push(`${describe(el)} ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
    if (el.tagName === "A" || el.tagName === "BUTTON" || el.getAttribute("role") === "button") {
      const labelled = el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.getAttribute("title");
      const text = (el.textContent ?? "").trim();
      const img = el.querySelector("img[alt]:not([alt=''])");
      if (!labelled && !text && !img) unnamed.push(el.outerHTML.slice(0, 80));
    }
  }

  // Text cut short (by an ellipsis or a hidden overflow), and tiny text.
  const truncated: string[] = [];
  const tinyText: string[] = [];
  for (const el of Array.from(document.body.querySelectorAll("*"))) {
    if (el.children.length > 0 && el.childNodes.length === el.children.length) continue;
    const text = (el.textContent ?? "").trim().replace(/\s+/g, " ");
    if (text.length < 3 || !shown(el)) continue;
    const s = getComputedStyle(el);
    const h = el as HTMLElement;
    const hides = s.overflow !== "visible" || s.textOverflow === "ellipsis" || s.overflowX !== "visible";
    if (hides && (h.scrollWidth > h.clientWidth + 1 || h.scrollHeight > h.clientHeight + 2) && truncated.length < 40) truncated.push(`"${text.slice(0, 70)}" (${describe(el).split(" ")[0]})`);
    if (mobile && parseFloat(s.fontSize) < 12 && tinyText.length < 40) tinyText.push(`"${text.slice(0, 40)}" at ${s.fontSize}`);
  }

  const brokenImages = Array.from(document.images)
    .filter((img) => shown(img) && img.complete && img.naturalWidth === 0)
    .map((img) => img.currentSrc || img.src)
    .map((src) => src.slice(0, 100));

  // Errors on screen.
  const alerts = Array.from(document.querySelectorAll('[role="alert"]'))
    .filter(shown)
    .map((el) => (el.textContent ?? "").trim().replace(/\s+/g, " "))
    .filter((t) => t.length > 0)
    .map((t) => t.slice(0, 160));

  return { viewportWidth: vw, overflow, overflowBy, tinyTargets, smallTargets, unnamed, truncated, tinyText, brokenImages, alerts: Array.from(new Set(alerts)) };
}

async function visible(locator: Locator): Promise<Locator | null> {
  const n = await locator.count();
  for (let i = 0; i < n; i++) {
    const l = locator.nth(i);
    if (await l.isVisible().catch(() => false)) return l;
  }
  return null;
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

function firstLine(s: string) {
  // Playwright colours its messages for a terminal; the report is plain text.
  return s.replace(ANSI, "").split("\n")[0]!.slice(0, 200);
}

function shortUrl(url: string) {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`.slice(0, 120);
  } catch {
    return url.slice(0, 120);
  }
}

function slug(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50);
}

export const test = base.extend<{ user: User }>({
  // The second argument is usually called `use`; renamed so the React hooks lint rule leaves it alone.
  user: async ({ page, isMobile }, provide, info) => {
    if (target.bypassSecret) {
      // Vercel's protection bypass for automation: one visit with the secret sets a cookie for the deployment.
      await page.goto(`/?x-vercel-protection-bypass=${encodeURIComponent(target.bypassSecret)}&x-vercel-set-bypass-cookie=true`);
    }
    const user = new User(page, info, isMobile);
    await provide(user);
    const record: JourneyRecord = {
      journey: info.titlePath.slice(1).join(" › "),
      device: info.project.name,
      viewport: page.viewportSize(),
      isMobile,
      steps: user.steps,
    };
    await info.attach(STEPS_ATTACHMENT, { body: JSON.stringify(record), contentType: "application/json" });
  },
});

export { expect };
