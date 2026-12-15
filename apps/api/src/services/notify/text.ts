import { createHash } from "node:crypto";
import type { PushPayload } from "@gadaboo/contracts";
import type { Notice } from "./service";

/** Telegram refuses messages over 4096 characters: split a long text at line breaks. */
export function telegramChunks(text: string, max = 4000): string[] {
  const parts: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    const piece = line.length > max ? line.slice(0, max - 1) + "…" : line;
    if (current && current.length + 1 + piece.length > max) {
      parts.push(current);
      current = piece;
    } else {
      current = current ? `${current}\n${piece}` : piece;
    }
  }
  if (current) parts.push(current);
  return parts;
}

/**
 * The record that a notice went to a member on a day. The same dedupe key on
 * the same day gives the same id, so the notice goes out once; the next day
 * it can go again. The key is hashed so any length fits.
 */
export function noticeSentId(userId: string, day: string, dedupeKey: string): string {
  return `${userId}|${day}|${createHash("sha256").update(dedupeKey).digest("base64url").slice(0, 22)}`;
}

/** A path in the web app as a full address (for email and Telegram); full addresses are kept. */
export function absoluteUrl(url: string, publicWebUrl: string): string {
  if (/^https?:\/\//.test(url)) return url;
  return `${publicWebUrl.replace(/\/$/, "")}${url.startsWith("/") ? "" : "/"}${url}`;
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** What the service worker gets. Push services take about 4 KB, so the text is kept short. */
export function pushPayload(notice: Omit<PushPayload, "tag"> & { dedupeKey: string }): string {
  const payload: PushPayload = {
    kind: notice.kind,
    tripId: notice.tripId,
    title: clip(notice.title, 120),
    body: clip(notice.body, 400),
    url: notice.url.length > 1000 ? "/" : notice.url,
    tag: clip(notice.dedupeKey, 64),
  };
  return JSON.stringify(payload);
}

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A notice as an email, unless it brings its own wording. */
export function noticeEmail(notice: Notice, publicWebUrl: string): { subject: string; text: string; html: string } {
  if (notice.email) return notice.email;
  const url = absoluteUrl(notice.url, publicWebUrl);
  const font = 'style="font-family:system-ui,sans-serif"';
  return {
    subject: notice.title,
    text: `${notice.title}\n\n${notice.body}\n\n${url}`,
    html: `<h2 ${font}>${escape(notice.title)}</h2><p ${font}>${escape(notice.body).replace(/\n/g, "<br>")}</p><p ${font}><a href="${escape(url)}">Open in Gadaboo</a></p>`,
  };
}

/** A notice as a Telegram message, unless it brings its own wording. */
export function noticeTelegram(notice: Notice, publicWebUrl: string): string {
  return notice.telegram ?? `${notice.title}\n${notice.body}\n${absoluteUrl(notice.url, publicWebUrl)}`;
}
