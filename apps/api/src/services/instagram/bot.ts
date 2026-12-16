import { activityPageQuery, hasRole } from "@gadaboo/contracts";
import type { AppContext } from "../../app";
import { rateLimiter, replyFor } from "../telegram/bot";
import { isMetaMediaUrl, type InstagramApi } from "./api";
import type { TokenKeeper } from "./token";

/** A shared post or Reel inside a DM: where it lives and its caption (Meta sends both for Reels). */
interface AttachmentPayload {
  url?: string;
  title?: string;
  reel_video_id?: string | number;
  id?: string | number;
}

/** One messaging event from the webhook; the parts Gadaboo reads. */
export interface InstagramMessaging {
  sender: { id: string };
  recipient: { id: string };
  timestamp?: number;
  message?: {
    mid: string;
    text?: string;
    is_echo?: boolean;
    is_deleted?: boolean;
    is_self?: boolean;
    is_unsupported?: boolean;
    attachments?: { type: string; payload?: AttachmentPayload | null }[];
    /** Set when the message answers one of Gadaboo's own messages or stories. */
    reply_to?: { mid?: string; story?: { url?: string; id?: string } } | null;
  };
}

/** A mention of Gadaboo's account in someone's story, or a story shared with it: never a trip idea. */
const STORY = new Set(["story_mention", "story", "ig_story"]);

/** Someone who isn't linked hears how to link at most once a day (per API instance). */
const STRANGER_REPLY_EVERY_MS = 24 * 3600_000;

/** Attachment types that are a shared Reel or post. ("share" is Meta's older name for a shared post.) */
const SHARED = new Set(["ig_reel", "reel", "ig_post", "share"]);

const HELP = [
  "Send me Reels, posts, links or notes and they go straight into your Gadaboo trip's Inbox. Tap Share on a Reel, then send it to me.",
  "A photo of a receipt becomes a shared expense, paid by you.",
  "Say \"trip\" to see which trip you're sending to, \"top\" for the group's favourite ideas, or \"unlink\" to stop.",
].join("\n");

const NOT_LINKED =
  "Your Instagram isn't linked to a trip yet. In Gadaboo, open your trip's Inbox, find Instagram, and send me the code it shows.";

/** Longest message text passed on; Instagram's own limit is far below this. */
const MAX_TEXT_CHARS = 8000;

/** Link codes are 16 letters, digits, - or _ (see the code route). */
const CODE = /^[A-Za-z0-9_-]{16}$/;
/** A code inside a sentence ("my code is …"), for someone who isn't linked yet. */
const CODE_IN_TEXT = /(?:^|[\s:"'(])([A-Za-z0-9_-]{16})(?=$|[\s.,!?)"'])/;
/** Codes made now always have a digit, - or _ (newLinkCode), so a word without one isn't taken for a code. */
const MARKED = /[0-9_-]/;
/** How often a message still being handled refreshes its claim (well inside CLAIM_FOR_MS). */
const TOUCH_EVERY_MS = 60_000;
/** Look for messages cut off part way at most this often, per API instance. */
const SWEEP_EVERY_MS = 60_000;

/** True at most once per `everyMs` for each key (per API instance); remembers a bounded number of keys. */
function onceEvery(everyMs: number) {
  const last = new Map<string, number>();
  return (key: string, now = Date.now()) => {
    const at = last.get(key);
    if (at !== undefined && now - at < everyMs) return false;
    if (last.size > 5000) last.clear();
    last.set(key, now);
    return true;
  };
}

/**
 * "trip", "/top", "start abc…", or a bare link code → what was asked; null for anything else. For someone already
 * linked, a bare word counts as a code only with a digit, - or _ in it, so a one-word note isn't taken for one.
 */
export function parseInstagramCommand(
  text: string,
  linked = false,
): { name: "help" | "trip" | "top" | "unlink" | "link"; arg: string } | null {
  const t = text.trim();
  if (CODE.test(t) && (!linked || MARKED.test(t))) return { name: "link", arg: t };
  const m = /^\/?(help|trip|top|unlink|stop|start|link)(?:\s+(\S+))?$/i.exec(t);
  if (!m) return null;
  const word = m[1]!.toLowerCase();
  const arg = m[2] ?? "";
  if (word === "start" || word === "link") return arg ? { name: "link", arg } : { name: "help", arg: "" };
  if (word === "stop") return { name: "unlink", arg: "" };
  return { name: word as "help" | "trip" | "top" | "unlink", arg: "" };
}

/** An instagram.com address, the only kind of link from a payload put in the Inbox (others are short-lived media files). */
function permalink(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m)\./, "");
    return u.protocol === "https:" && host === "instagram.com" ? `https://www.instagram.com${u.pathname}` : null;
  } catch {
    return null;
  }
}

/**
 * What the reader is given for a message: the person's own words, then each shared Reel or post. A post's caption
 * becomes its link's title, as TikTok and YouTube titles are; a caption without an instagram.com link stays in the text.
 */
export function inboxMessage(text: string, shared: { url: string | null; caption: string | null }[]): { text: string; linkTitles: Record<string, string> } {
  const parts = text ? [text] : [];
  const linkTitles: Record<string, string> = {};
  for (const s of shared) {
    if (s.url) {
      parts.push(s.url);
      if (s.caption) linkTitles[s.url] = s.caption;
    } else if (s.caption) {
      parts.push(`Caption of the shared post: ${s.caption}`);
    }
  }
  return { text: parts.join("\n\n"), linkTitles };
}

export function createInstagramBot(ctx: Pick<AppContext, "repos" | "config" | "inbox" | "inboxReader" | "log" | "notify">, api: InstagramApi, tokens: TokenKeeper) {
  const { repos, config } = ctx;
  const allow = rateLimiter();
  /** An unlinked sender hears how to link once a day; a linked one hears they're sending too much once a minute. */
  const tellStranger = onceEvery(STRANGER_REPLY_EVERY_MS);
  const tellTooMany = onceEvery(60_000);
  const web = config.PUBLIC_WEB_URL.replace(/\/$/, "");
  const say = async (igsid: string, text: string, replyTo?: string) => {
    try {
      await api.sendMessage(await tokens.current(), igsid, text, { replyTo });
    } catch (e) {
      ctx.log.warn({ err: String(e) }, "instagram reply failed");
    }
  };

  async function topIdeas(tripId: string, userId: string | null): Promise<string> {
    if (!userId) return "Nobody on the trip has voted yet.";
    const page = await repos.activities.page(tripId, userId, activityPageQuery.parse({ scope: "mine", limit: 5 }));
    const voted = page.items.filter((a) => a.votes > 0);
    if (!voted.length) return `No favourites yet. Swipe some ideas: ${web}/trips/${tripId}/swipe`;
    return [
      "The group's favourites so far:",
      ...voted.map((a, i) => `${i + 1}. ${a.title} (${a.cityName}) · ${a.ups ?? a.votes} yes`),
      `Swipe more: ${web}/trips/${tripId}/swipe`,
    ].join("\n");
  }

  /** One messaging event. `accountId` is Gadaboo's own Instagram account (the webhook entry's id). */
  async function handle(event: InstagramMessaging, accountId: string): Promise<void> {
    void tokens.maybeRefresh();
    const msg = event.message;
    const igsid = event.sender?.id;
    if (!msg?.mid || !igsid || msg.is_echo || msg.is_deleted || msg.is_self || igsid === accountId) return;
    // Story mentions and replies to the account's stories arrive as messages too; they aren't trip ideas.
    if (msg.reply_to?.story || (msg.attachments ?? []).some((a) => STORY.has(a.type))) return;
    // Kept with the claim (trimmed to what is read), so a sweep can handle it again if this instance stops part way.
    const kept = {
      sender: { id: igsid },
      message: {
        mid: msg.mid,
        ...(msg.text ? { text: msg.text.slice(0, MAX_TEXT_CHARS) } : {}),
        ...(msg.attachments ? { attachments: msg.attachments.slice(0, 20) } : {}),
      },
    };
    if (!(await repos.instagram.claim(msg.mid, { event: JSON.stringify(kept), accountId }))) return;
    const touching = setInterval(() => {
      repos.instagram.touch(msg.mid).catch(() => {});
    }, TOUCH_EVERY_MS);
    touching.unref();
    try {
      await respond(msg, igsid);
    } finally {
      clearInterval(touching);
      // Done, even when it failed: handling it again would only repeat the failure. If the instance stops part way,
      // this never runs and the claim goes stale; Meta won't resend (it got its 200), so sweep() picks it up.
      await repos.instagram.done(msg.mid).catch((e) => ctx.log.warn({ err: String(e) }, "instagram message not marked done"));
    }
  }

  let lastSweep = 0;
  let sweeping: Promise<void> | null = null;
  /**
   * Handles again any message an instance stopped part way through (it claimed it, then never finished). Runs when the
   * API starts and after each webhook call, at most once a minute per instance.
   */
  function sweep(now = Date.now()): Promise<void> {
    if (sweeping || now - lastSweep < SWEEP_EVERY_MS) return sweeping ?? Promise.resolve();
    lastSweep = now;
    sweeping = (async () => {
      try {
        for (const m of await repos.instagram.unfinished(now)) {
          let event: InstagramMessaging;
          try {
            event = JSON.parse(m.event) as InstagramMessaging;
          } catch {
            await repos.instagram.done(m.mid);
            continue;
          }
          ctx.log.info({ mid: m.mid }, "instagram message handled again after being cut off");
          await handle(event, m.accountId).catch((e) => ctx.log.error({ err: e }, "instagram message failed"));
        }
      } catch (e) {
        ctx.log.warn({ err: String(e) }, "instagram sweep failed");
      } finally {
        sweeping = null;
      }
    })();
    return sweeping;
  }

  /** Links the sender with a code, or says why not. */
  async function linkWith(igsid: string, code: string, mid: string): Promise<void> {
    // The code is used up in the same step that reads it, so two accounts can't link with one code.
    const owner = await repos.instagram.claimCode(code);
    if (!owner?.userId || !owner.role || !hasRole(owner.role, "editor")) {
      return say(igsid, "That code didn't work. Each code works once, for a week: get your current one in Gadaboo, in your trip's Inbox → Share from Instagram.", mid);
    }
    const who = await api.profile(await tokens.current(), igsid).catch(() => ({ username: null, name: null }));
    try {
      await repos.instagram.link(igsid, owner.tripId, owner.userId, who.username, who.name);
    } catch (e) {
      // The code is used up already: say so, and refresh the member's Inbox so it shows the new one.
      ctx.log.error({ err: e }, "instagram link failed");
      ctx.notify(owner.tripId, { kind: "inbox" }, "instagram");
      return say(igsid, "Something went wrong linking your account. Your trip's Inbox → Share from Instagram has a new code now: send me that one.", mid);
    }
    // Not "by" the member, so their own open Inbox refreshes too and shows the account and the new code.
    ctx.notify(owner.tripId, { kind: "inbox" }, "instagram");
    return say(igsid, `Linked to ${owner.tripName}. Reels and posts you send me now land in the trip's Inbox.\n${HELP}`, mid);
  }

  async function respond(msg: NonNullable<InstagramMessaging["message"]>, igsid: string): Promise<void> {
    const link = await repos.instagram.account(igsid);
    if (!allow(igsid)) {
      // Only someone linked hears about it, and once a minute: strangers get no stream of replies. What was skipped is
      // skipped for good, so the reply says to send it again.
      if (link && tellTooMany(igsid)) {
        await say(igsid, "That's a lot at once, so I skipped some. Send the rest again in a minute.", msg.mid);
      }
      return;
    }

    const text = (msg.text ?? "").trim().slice(0, MAX_TEXT_CHARS);
    const attachments = msg.attachments ?? [];
    const shared = attachments
      .filter((a) => SHARED.has(a.type))
      .map((a) => ({ url: permalink(a.payload?.url), caption: a.payload?.title?.trim() || null }));
    const photoUrl = attachments.find((a) => a.type === "image" && a.payload?.url && isMetaMediaUrl(a.payload.url))?.payload?.url ?? null;
    const cmd = shared.length || photoUrl ? null : parseInstagramCommand(text, Boolean(link));

    if (cmd?.name === "link") return linkWith(igsid, cmd.arg, msg.mid);

    if (!link) {
      // "my code is …": someone who isn't linked yet and sends a code-shaped word (with a digit, - or _, so not just a
      // long word) is trying to link.
      const found = !shared.length && !photoUrl ? CODE_IN_TEXT.exec(text)?.[1] : undefined;
      const inText = found && MARKED.test(found) ? found : undefined;
      if (inText) return linkWith(igsid, inText, msg.mid);
      // Someone who messages the account for another reason hears about linking once, not on every message.
      if (tellStranger(igsid)) await say(igsid, NOT_LINKED, msg.mid);
      return;
    }

    if (cmd) {
      if (cmd.name === "help") return say(igsid, HELP, msg.mid);
      if (cmd.name === "trip") return say(igsid, `You're sending to ${link.tripName}${link.userName ? `, as ${link.userName}` : ""}.\n${web}/trips/${link.tripId}`, msg.mid);
      if (cmd.name === "top") return say(igsid, await topIdeas(link.tripId, link.userId), msg.mid);
      await repos.instagram.unlink(igsid, null);
      ctx.notify(link.tripId, { kind: "inbox" }, link.userId ?? "instagram");
      return say(igsid, `Done. You no longer send to ${link.tripName}.`, msg.mid);
    }

    const { text: body, linkTitles } = inboxMessage(text, shared);
    if (!body && !photoUrl) {
      return shared.length
        ? say(igsid, "Instagram didn't tell me what that post is. Send it again with a word about the place, like \"ramen in Shinjuku\".", msg.mid)
        : say(igsid, "I can read Reels, posts, links, notes and photos of receipts, but not that. Try sharing the Reel itself.", msg.mid);
    }

    // A photo (a receipt, a booking screenshot) is read by Gemini; the basic reader only knows links.
    let images: { name: string; mediaType: "image/jpeg"; base64: string }[] = [];
    if (photoUrl) {
      if (ctx.inboxReader.name !== "gemini" || !api.downloadImage) {
        if (!body) return say(igsid, "I can only read photos once Gemini is set up for the trip inbox.", msg.mid);
      } else {
        try {
          images = [{ name: "photo.jpg", mediaType: "image/jpeg", base64: (await api.downloadImage(photoUrl)).toString("base64") }];
        } catch (e) {
          ctx.log.warn({ err: String(e) }, "instagram photo download failed");
          if (!body) return say(igsid, "I couldn't fetch that photo. Try sending it again.", msg.mid);
        }
      }
    }

    const items = await ctx.inbox.receive({
      tripId: link.tripId,
      source: "instagram",
      from: link.username ? `@${link.username}` : null,
      fromName: link.name ?? link.userName,
      // The first caption, so whoever checks the Inbox sees what the post said even when nothing was found in it.
      subject: shared.find((s) => s.caption)?.caption?.slice(0, 200) ?? null,
      text: body,
      linkTitles,
      images,
      // Applied as the member who linked the account; if they're a viewer (or left), items wait for an editor.
      sender: link.userId ? { id: link.userId, name: link.userName, role: link.role } : null,
      trusted: Boolean(link.role),
      // A direct message is one person, so they paid for a receipt they send.
      payerKnown: true,
    });
    await say(igsid, replyFor(items, `${web}/trips/${link.tripId}/inbox`), msg.mid);
  }

  return { handle, sweep };
}

export type InstagramBot = ReturnType<typeof createInstagramBot>;
