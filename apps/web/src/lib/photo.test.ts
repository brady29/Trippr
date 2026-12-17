import type { Cover, MediaItem, RouteView } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { coverAsMedia, coverFromMedia, defaultLibraryView, offlineUrl, photoSources, routeCityCovers, routeCoverUrls } from "./photo";

const credit = { author: "Kakidai", licence: "CC BY-SA 4.0", licenceUrl: null, sourceUrl: "https://commons.wikimedia.org/wiki/File:Example.jpg", source: "Wikimedia Commons" };
const commons = (file: string, width: number | null = 4000): Cover => ({ file, url: null, width, height: 3000, credit });
const THUMB = "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Example.jpg";

describe("photoSources", () => {
  it("gives a Commons file a 640 px src and a srcset at 320, 640 and 1280 px", () => {
    expect(photoSources(commons("Example.jpg"))).toEqual({
      src: `${THUMB}/640px-Example.jpg`,
      srcSet: `${THUMB}/320px-Example.jpg 320w, ${THUMB}/640px-Example.jpg 640w, ${THUMB}/1280px-Example.jpg 1280w`,
    });
  });

  it("never asks for a copy wider than the original", () => {
    expect(photoSources(commons("Example.jpg", 500))).toEqual({ src: `${THUMB}/320px-Example.jpg`, srcSet: `${THUMB}/320px-Example.jpg 320w` });
  });

  it("shows any other photo as it is, and nothing when there is nothing to show", () => {
    expect(photoSources({ ...commons("x"), file: null, url: "https://live.staticflickr.com/1/2_b.jpg" })).toEqual({ src: "https://live.staticflickr.com/1/2_b.jpg" });
    expect(photoSources({ ...commons("Scan.tif"), url: null })).toBeNull();
    expect(photoSources(null)).toBeNull();
    expect(offlineUrl(commons("Example.jpg"))).toBe(`${THUMB}/640px-Example.jpg`);
  });
});

describe("covers from the media lookup", () => {
  const image = (url: string): MediaItem => ({ kind: "image", url, width: 960, height: 640, credit });

  it("takes the first photo, keeping a Commons file so it can scale", () => {
    const items: MediaItem[] = [
      { kind: "embed", provider: "youtube", embedUrl: "https://www.youtube-nocookie.com/embed/x", poster: null, watchUrl: "https://youtu.be/x", credit },
      image(`${THUMB}/960px-Example.jpg`),
      image("https://live.staticflickr.com/1/2_b.jpg"),
    ];
    expect(coverFromMedia(items)).toEqual({ file: "Example.jpg", url: null, width: null, height: null, credit });
    expect(coverFromMedia([image("https://live.staticflickr.com/1/2_b.jpg")])).toEqual({ file: null, url: "https://live.staticflickr.com/1/2_b.jpg", width: 960, height: 640, credit });
    expect(coverFromMedia([])).toBeNull();
    expect(coverFromMedia(undefined)).toBeNull();
  });

  it("turns a cover into the Taste feed's credit item", () => {
    expect(coverAsMedia(commons("Example.jpg"), "https://x/640px-Example.jpg")).toEqual({ kind: "image", url: "https://x/640px-Example.jpg", width: 4000, height: 3000, credit });
  });
});

describe("a route's covers", () => {
  const stop = (code: string, cover: Cover | null, planned: { id: string; cover?: Cover | null }[] = []) =>
    ({ city: { code, name: code, cover }, planned: planned.map((p) => ({ title: p.id, ...p })) }) as unknown as RouteView["stops"][number];
  const route = { stops: [stop("TYO", commons("Example.jpg"), [{ id: "a", cover: commons("Example.jpg") }, { id: "b" }]), stop("OSA", null), stop("TYO", commons("Example.jpg"))] };

  it("lists each city once, in order, for the trip home's strip", () => {
    expect(routeCityCovers(route).map((c) => c.code)).toEqual(["TYO"]);
    expect(routeCityCovers(null)).toEqual([]);
  });

  it("keeps each 640 px photo once for offline use", () => {
    expect(routeCoverUrls(route)).toEqual([`${THUMB}/640px-Example.jpg`]);
  });
});

describe("defaultLibraryView", () => {
  it("starts phones on the grid and wider screens on the list, unless the person picked one", () => {
    expect(defaultLibraryView(null, true)).toBe("grid");
    expect(defaultLibraryView(null, false)).toBe("list");
    expect(defaultLibraryView("list", true)).toBe("list");
    expect(defaultLibraryView("grid", false)).toBe("grid");
    expect(defaultLibraryView("tiles", false)).toBe("list");
  });
});
