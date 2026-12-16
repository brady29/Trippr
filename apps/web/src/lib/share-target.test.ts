import type { TripListItem } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { shareableTrips, shareProblem, shareRequest, sharedFromParams, sharedText } from "./share-target";

const file = (name: string, mb = 1, type = "image/jpeg") => new File([new Uint8Array(Math.round(mb * 1024 * 1024))], name, { type });

describe("what another app shared", () => {
  it("reads a plain GET share", () => {
    expect(sharedFromParams(new URLSearchParams("title=Hot%20pot&text=So%20good&url=https%3A%2F%2Fwww.tiktok.com%2F%40a%2Fvideo%2F1"))).toEqual({
      title: "Hot pot",
      text: "So good",
      url: "https://www.tiktok.com/@a/video/1",
      files: [],
    });
    expect(sharedFromParams(new URLSearchParams(""))).toEqual({ title: "", text: "", url: "", files: [] });
  });

  it("puts the title, caption and link together once each", () => {
    expect(sharedText({ title: "Best hot pot", text: "Queue early", url: "https://www.tiktok.com/@a/video/1" })).toBe("Best hot pot\nQueue early\nhttps://www.tiktok.com/@a/video/1");
    // Android often sends the link inside the text, and a title that repeats the caption.
    expect(sharedText({ title: "Queue early", text: "Queue early https://vt.tiktok.com/abc/", url: "https://vt.tiktok.com/abc/" })).toBe("Queue early https://vt.tiktok.com/abc/");
    expect(sharedText({ title: "", text: "", url: " https://instagram.com/p/x/ " })).toBe("https://instagram.com/p/x/");
  });
});

describe("checking a share before it's sent", () => {
  it("needs a link, some text or a file", () => {
    expect(shareProblem("", [])).toMatch(/Nothing came through/);
    expect(shareProblem("  ", [])).toMatch(/Nothing came through/);
    expect(shareProblem("https://www.tiktok.com/@a/video/1", [])).toBeNull();
    expect(shareProblem("", [file("menu.jpg")])).toBeNull();
  });

  it("takes up to 3 files of 10 MB", () => {
    expect(shareProblem("", [file("a.jpg"), file("b.jpg"), file("c.jpg"), file("d.jpg")])).toBe("Gadaboo takes up to 3 files at a time. Remove 1.");
    expect(shareProblem("", [file("ticket.pdf", 10.5, "application/pdf")])).toBe("ticket.pdf is too big. Files can be up to 10 MB.");
  });
});

describe("sending a share to a trip", () => {
  it("pastes a link or text into the trip's inbox", () => {
    expect(shareRequest("trip-1", " https://www.tiktok.com/@a/video/1 ", [])).toEqual({
      kind: "paste",
      path: "/trips/trip-1/inbox",
      body: { text: "https://www.tiktok.com/@a/video/1" },
    });
  });

  it("uploads files with the text alongside, in one message", () => {
    const shot = file("screenshot.png", 1, "image/png");
    expect(shareRequest("trip-1", "From Instagram", [shot])).toEqual({ kind: "upload", path: "/trips/trip-1/inbox/upload", files: [shot], text: "From Instagram" });
    const many = [file("a.jpg"), file("b.jpg"), file("c.jpg"), file("d.jpg")];
    const sent = shareRequest("trip-1", "", many);
    expect(sent?.kind === "upload" && sent.files).toHaveLength(3);
  });

  it("sends nothing when there's nothing", () => {
    expect(shareRequest("trip-1", "   ", [])).toBeNull();
  });

  it("offers the trips I can add to, soonest first", () => {
    const trip = (id: string, role: TripListItem["role"], startDate: string, more: Partial<TripListItem> = {}) =>
      ({ id, name: id, role, startDate, routeCount: 1, ...more }) as TripListItem;
    const list = [
      trip("late", "owner", "2028-01-01"),
      trip("soon", "editor", "2027-05-01"),
      trip("looking", "viewer", "2027-01-01"),
      trip("demo", "editor", "2027-01-01", { demo: true }),
      trip("old", "owner", "2026-01-01", { archivedAt: "2026-02-01T00:00:00Z" }),
    ];
    expect(shareableTrips(list).map((t) => t.id)).toEqual(["soon", "late"]);
  });
});
