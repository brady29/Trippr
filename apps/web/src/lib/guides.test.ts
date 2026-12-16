import type { GuideSummary } from "@gadaboo/contracts";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/toast", () => ({ useToast: () => () => {} }));
const { countByCity, guideName, guidesLabel, mentionedInText } = await import("./guides");

const guide = (over: Partial<GuideSummary>): GuideSummary => ({
  id: "g",
  title: "Chengdu guide",
  cityCode: "CTU",
  cityName: "Chengdu",
  status: "published",
  visibility: "trip",
  review: null,
  reviewNote: null,
  author: { name: "Sam Lee", me: false },
  tripId: "t",
  tripDates: null,
  excerpt: "",
  mentions: [],
  createdAt: "",
  updatedAt: "",
  publishedAt: "",
  canEdit: false,
  canDelete: false,
  ...over,
});

describe("guides on stop cards and map pins", () => {
  it("counts guides per city", () => {
    const counts = countByCity([guide({}), guide({ id: "h" }), guide({ cityCode: "CKG" })]);
    expect(counts.get("CTU")).toBe(2);
    expect(counts.get("CKG")).toBe(1);
    expect(guidesLabel(1)).toBe("1 guide");
    expect(guidesLabel(2)).toBe("2 guides");
  });

  it("names a guide the way people say it", () => {
    expect(guideName(guide({}))).toBe("Sam's Chengdu guide");
    expect(guideName(guide({ title: "Two days of hotpot" }))).toBe("Sam's guide, Two days of hotpot");
    expect(guideName(guide({ author: { name: "Ana", me: true } }))).toBe("your Chengdu guide");
  });

  it("says which published guides mention an idea", () => {
    const guides = [guide({ mentions: ["a1"] }), guide({ id: "d", status: "draft", mentions: ["a1", "a2"] }), guide({ id: "x", title: "Pandas", author: { name: "Bo Chen", me: false }, mentions: ["a1"] })];
    expect(mentionedInText(guides, "a1")).toBe("Mentioned in Sam's Chengdu guide and 1 more");
    expect(mentionedInText(guides, "a2")).toBeNull();
    expect(mentionedInText(guides, "zz")).toBeNull();
  });
});
