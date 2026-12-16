import type { TripListItem } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { shareableTrips, sharedText, takeSharedFiles } from "./share-target";

describe("share to Gadaboo", () => {
  it("puts the title, text and link together once", () => {
    expect(sharedText({ title: "Hot pot", text: "Best hot pot in Chengdu https://vm.tiktok.com/abc/", url: "https://vm.tiktok.com/abc/" })).toBe("Hot pot\nBest hot pot in Chengdu https://vm.tiktok.com/abc/");
    expect(sharedText({ url: " https://x.com/a " })).toBe("https://x.com/a");
    expect(sharedText({})).toBe("");
  });

  it("offers trips the member can edit and hasn't put away", () => {
    const trip = (id: string, role: TripListItem["role"], archivedAt: string | null = null) => ({ id, name: id, startDate: "2027-01-01", role, routeCount: 1, archivedAt }) as TripListItem;
    expect(shareableTrips([trip("a", "owner"), trip("b", "viewer"), trip("c", "editor", "2026-01-01"), trip("d", "editor")]).map((t) => t.id)).toEqual(["a", "d"]);
  });

  it("takes the kept files and forgets them", async () => {
    const entries = new Map<string, Response>([["/shared-file/0", new Response(new Blob(["hi"], { type: "image/jpeg" }), { headers: { "content-type": "image/jpeg", "x-name": "IMG%201.jpg" } })]]);
    const cache = {
      match: async (k: string) => entries.get(k),
      delete: async (k: string) => entries.delete(k),
    };
    const files = await takeSharedFiles(2, { open: async () => cache as unknown as Cache });
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toBe("IMG 1.jpg");
    expect(files[0]!.type).toBe("image/jpeg");
    expect(entries.size).toBe(0);
    expect(await takeSharedFiles(0, { open: async () => cache as unknown as Cache })).toEqual([]);
    expect(await takeSharedFiles(1, undefined)).toEqual([]);
  });
});
