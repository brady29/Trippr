import { describe, expect, it } from "vitest";
import { plainCredit, rankNearbyFiles, socialVideo, usableCommonsFile } from "../src/media";

describe("socialVideo", () => {
  it("reads YouTube watch, short and youtu.be links", () => {
    for (const url of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10", "https://youtube.com/shorts/dQw4w9WgXcQ?feature=share", "https://youtu.be/dQw4w9WgXcQ"]) {
      expect(socialVideo(url)).toMatchObject({ provider: "youtube", id: "dQw4w9WgXcQ", thumbUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" });
    }
    expect(socialVideo("https://www.youtube.com/shorts/dQw4w9WgXcQ")!.embedUrl).toMatch(/^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?autoplay=1&mute=1/);
  });

  it("reads TikTok and Instagram links", () => {
    expect(socialVideo("https://www.tiktok.com/@traveller/video/7212345678901234567?lang=en")).toMatchObject({
      provider: "tiktok",
      id: "7212345678901234567",
      embedUrl: expect.stringContaining("/player/v1/7212345678901234567?autoplay=1&muted=1"),
    });
    expect(socialVideo("https://www.instagram.com/reel/C1a2B3c4D5e/?igsh=x")).toMatchObject({ provider: "instagram", id: "C1a2B3c4D5e", embedUrl: "https://www.instagram.com/reel/C1a2B3c4D5e/embed" });
    expect(socialVideo("https://www.instagram.com/reels/C1a2B3c4D5e/")?.watchUrl).toBe("https://www.instagram.com/reel/C1a2B3c4D5e/");
  });

  it("ignores everything else", () => {
    expect(socialVideo("https://vm.tiktok.com/ZMabc/")).toBeNull();
    expect(socialVideo("https://www.youtube.com/@channel")).toBeNull();
    expect(socialVideo("https://example.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(socialVideo("javascript:alert(1)")).toBeNull();
    expect(socialVideo(null)).toBeNull();
  });
});

describe("Commons files", () => {
  const f = (title: string, over: Partial<Parameters<typeof usableCommonsFile>[0]> = {}) => ({ title, mime: "image/jpeg", width: 2000, height: 1300, ...over });

  it("keeps photos and clips, and leaves out maps, logos, small and odd files", () => {
    expect(usableCommonsFile(f("File:Senso-ji at night.jpg"))).toBe("image");
    expect(usableCommonsFile(f("File:Senso-ji.webm", { mime: "video/webm", width: 0, height: 0 }))).toBe("video");
    expect(usableCommonsFile(f("File:Asakusa_map.jpg"))).toBeNull();
    expect(usableCommonsFile(f("File:Logo of the temple.png", { mime: "image/png" }))).toBeNull();
    expect(usableCommonsFile(f("File:Tiny.jpg", { width: 300, height: 200 }))).toBeNull();
    expect(usableCommonsFile(f("File:Plan.svg", { mime: "image/svg+xml" }))).toBeNull();
    expect(usableCommonsFile(f("File:Long strip.jpg", { width: 6000, height: 900 }))).toBeNull();
  });

  it("puts photos named after the place first, then the closest, without burst duplicates", () => {
    const ranked = rankNearbyFiles(
      [
        { ...f("File:Street near the station.jpg"), distanceM: 20 },
        { ...f("File:Sensoji Kaminarimon 01.jpg"), distanceM: 180 },
        { ...f("File:Sensoji Kaminarimon 02.jpg"), distanceM: 170 },
        { ...f("File:Neighbourhood map.jpg"), distanceM: 5 },
        { ...f("File:Shop front.jpg"), distanceM: 60 },
      ],
      "Sensoji Temple",
      3,
    );
    expect(ranked.map((r) => r.title)).toEqual(["File:Sensoji Kaminarimon 02.jpg", "File:Street near the station.jpg", "File:Shop front.jpg"]);
  });

  it("turns the HTML credit into plain words", () => {
    expect(plainCredit('<a href="//commons.wikimedia.org/wiki/User:Kakidai" title="User:Kakidai">Kakidai</a>')).toBe("Kakidai");
    expect(plainCredit("<span>Ana &amp; Ben</span>")).toBe("Ana & Ben");
    expect(plainCredit(null)).toBeNull();
    expect(plainCredit("x".repeat(100))!.length).toBe(80);
  });
});

describe("telling whether media is about the place", () => {
  it("keeps the words that pick the place out, without the city and generic words", async () => {
    const { placeKeywords, mentionsPlace, mediaSearchText } = await import("../src/media");
    expect(placeKeywords("Chongqing hot pot", "Chongqing")).toEqual(["hot", "pot"]);
    expect(placeKeywords("Museo Larco", "Lima")).toEqual(["larco"]);
    expect(placeKeywords("National Museum", "Tokyo")).toEqual([]);

    const hotpot = placeKeywords("Chongqing hot pot", "Chongqing");
    expect(mentionsPlace("Spicy Chongqing HOT POT 🔥 #shorts", hotpot)).toBe(true);
    expect(mentionsPlace("Pig farm near Chongqing", hotpot)).toBe(false);
    expect(mentionsPlace("Hot weather in Chongqing", hotpot)).toBe(false);
    expect(mentionsPlace("Larco Museum, Lima.jpg", placeKeywords("Museo Larco", "Lima"))).toBe(true);
    expect(mentionsPlace("anything", [])).toBe(false);

    expect(mediaSearchText("Chongqing hot pot", "Chongqing")).toBe("Chongqing hot pot");
    expect(mediaSearchText("Senso-ji", "Tokyo")).toBe("Senso-ji Tokyo");
  });
});
