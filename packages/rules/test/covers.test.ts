import { describe, expect, it } from "vitest";
import { commonsFileFromUrl, commonsFileKey, commonsSrcSet, commonsThumbUrl, coverWidths, md5 } from "../src/covers";

describe("md5", () => {
  it("matches the reference digests, multi-block and non-ASCII input included", () => {
    expect(md5("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(md5("abc")).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(md5("Example.jpg")).toBe("a91fe217e45a700fc2dab0cc476f01c7");
    expect(md5("x".repeat(100))).toBe("aed563ecafb4bcc5654c597a421547b2");
    expect(md5("Sensō-ji_2012.jpg")).toBe("032db178cbcf1aa1e2c12196b6a18253");
  });
});

describe("commonsThumbUrl", () => {
  it("builds the scaled copy's URL from the hash of the underscored name", () => {
    expect(commonsThumbUrl("Example.jpg", 640)).toBe("https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Example.jpg/640px-Example.jpg");
    expect(commonsThumbUrl("File:Tokyo Tower and around Skyscrapers.jpg", 320)).toBe(
      "https://upload.wikimedia.org/wikipedia/commons/thumb/c/c0/Tokyo_Tower_and_around_Skyscrapers.jpg/320px-Tokyo_Tower_and_around_Skyscrapers.jpg",
    );
  });

  it("encodes the name, draws SVGs to PNG, and refuses what it can't scale to a photo", () => {
    expect(commonsThumbUrl("Sensō-ji 2012.jpg", 320)).toBe("https://upload.wikimedia.org/wikipedia/commons/thumb/0/03/Sens%C5%8D-ji_2012.jpg/320px-Sens%C5%8D-ji_2012.jpg");
    expect(commonsThumbUrl("Flag.svg", 320)).toMatch(/\/320px-Flag\.svg\.png$/);
    expect(commonsThumbUrl("Scan.tif", 320)).toBeNull();
    expect(commonsThumbUrl("  ", 320)).toBeNull();
  });

  it("spells the key the way Commons does", () => {
    expect(commonsFileKey("file:tokyo tower.jpg")).toBe("Tokyo_tower.jpg");
  });
});

describe("srcset", () => {
  it("offers 320, 640 and 1280 px, never wider than the original", () => {
    expect(coverWidths(null)).toEqual([320, 640, 1280]);
    expect(coverWidths(4000)).toEqual([320, 640, 1280]);
    expect(coverWidths(800)).toEqual([320, 640]);
    expect(coverWidths(200)).toEqual([320]);
    const set = commonsSrcSet("Example.jpg", 1000);
    expect(set).toBe(
      "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Example.jpg/320px-Example.jpg 320w, https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Example.jpg/640px-Example.jpg 640w",
    );
    expect(commonsSrcSet("Scan.tif")).toBe("");
  });
});

describe("commonsFileFromUrl", () => {
  it("finds the file behind a scaled copy or an original", () => {
    expect(commonsFileFromUrl("https://upload.wikimedia.org/wikipedia/commons/thumb/0/03/Sens%C5%8D-ji_2012.jpg/960px-Sens%C5%8D-ji_2012.jpg")).toBe("Sensō-ji 2012.jpg");
    expect(commonsFileFromUrl("https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg")).toBe("Example.jpg");
  });

  it("ignores any other URL", () => {
    expect(commonsFileFromUrl("https://live.staticflickr.com/65535/1_abc.jpg")).toBeNull();
    expect(commonsFileFromUrl("https://upload.wikimedia.org/wikipedia/en/a/a9/Example.jpg")).toBeNull();
    expect(commonsFileFromUrl(null)).toBeNull();
  });
});
