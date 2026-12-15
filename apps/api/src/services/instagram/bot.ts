import { activityPageQuery, hasRole } from "@trippr/contracts";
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

/** One messaging event from the webhook; the parts Trippr reads. */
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
  };
}

/** Attachment types that are a shared Reel or post. ("share" is Meta's older name for a shared post.) */
const SHARED = new Set(["ig_reel", "reel", "ig_post", "share"]);

const HELP = [
  "Send me Reels, posts, links or notes and they go straight into your Trippr trip's Inbox. Tap Share on a Reel, then send it to me.",
  "A photo of a receipt becomes a shared expense, paid by you.",
  "Say \"trip\" to see which trip you're sending to, \"top\" for the group's favourite ideas, or \"unlink\" to stop.",
].join("\n");

const NOT_LINKED =
  "Your Instagram isn't linked to a trip yet. In Trippr, open your trip's Inbox, find Instagram, and send me the code it shows.";

/** Link codes are 16 letters, digits, - or _ (see the code route). */
const CODE = /^[A-Za-z0-9_-]{16}$/;

/** "trip", "/top", "start abc…", or a bare link code → what was asked; null for anything else. */
export function parseInstagramCommand(text: string): { name: "help" | "trip" | "top" | "unlink" | "link"; arg: string } | null {
  const t = text.trim();
  if (CODE.test(t)) return { name: "link", arg: t };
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

export function createInstagramBot(ctx: AppContext, api: InstagramApi, tokens: TokenKeeper) {
  const { repos, config } = ctx;
  const allow = rateLimiter();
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

  /** One messaging event. `accountId` is Trippr's own Instagram account (the webhook entry's id). */
  async function handle(event: InstagramMessaging, accountId: string): Promise<void> {
    void tokens.maybeRefresh();
    const msg = event.message;
    const igsid = event.sender?.id;
    if (!msg?.mid || !igsid || msg.is_echo || msg.is_deleted || msg.is_self || igsid === accountId) return;
    if (!(await repos.instagram.fresh(msg.mid))) return;
    if (!allow(igsid)) return say(igsid, "That's a lot at once. I'll take more in a minute.", msg.mid);

    const text = (msg.text ?? "").trim();
    const attachments = msg.attachments ?? [];
    const shared = attachments
      .filter((a) => SHARED.has(a.type))
      .map((a) => ({ url: permalink(a.payload?.url), caption: a.payload?.title?.trim() || null }));
    const photoUrl = attachments.find((a) => a.type === "image" && a.payload?.url && isMetaMediaUrl(a.payload.url))?.payload?.url ?? null;
    const cmd = shared.length || photoUrl ? null : parseInstagramCommand(text);

    if (cmd?.name === "link") {
      const owner = await repos.instagram.byCode(cmd.arg);
      if (!owner?.userId || !owner.role || !hasRole(owner.role, "editor")) {
        return say(igsid, "That code didn't work. Make a new one in Trippr: your trip's Inbox → Instagram.", msg.mid);
      }
      const who = await api.profile(await tokens.current(), igsid).catch(() => ({ username: null, name: null }));
      await repos.instagram.link(igsid, owner.tripId, owner.userId, who.username, who.name);
      ctx.notify(owner.tripId, { kind: "inbox" }, owner.userId);
      return say(igsid, `Linked to ${owner.tripName}. Reels and posts you send me now land in the trip's Inbox.\n${HELP}`, msg.mid);
    }

    const link = await repos.instagram.account(igsid);
    if (!link) return say(igsid, NOT_LINKED, msg.mid);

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
      subject: null,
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

  return { handle };
}

export type InstagramBot = ReturnType<typeof createInstagramBot>;
