import { ALLERGY_WARNING } from "@gadaboo/rules";
import { describe, expect, it } from "vitest";
import { languageName } from "../src/routes/camera";
import { checkIdentification, checkTranslation, MAX_ITEMS } from "../src/services/camera/check";
import { createModel } from "../src/ai";
import { createScriptedAdapter } from "../src/ai/scripted";
import { CameraModelError, createModelCameraModel, rawTranslationSchema } from "../src/services/camera/model";

describe("checkTranslation", () => {
  const food = { diet: ["no pork"], allergies: ["peanut"] };

  it("flags dishes only, from the ingredients, and drops safe claims", () => {
    const out = checkTranslation(
      {
        language: " Thai ",
        items: [
          { original: "ผัดไทย", translated: "Pad thai", note: "Rice noodles. Allergen-free.", kind: "dish", contains: ["rice noodles", "peanuts"], mayContain: ["pork"] },
          { original: "ห้องน้ำ", translated: "Toilet", note: null, kind: "text", contains: ["peanuts"], mayContain: [] },
          { original: "", translated: "", note: "", kind: "text", contains: [], mayContain: [] },
        ],
      },
      food,
    );
    expect(out).toMatchObject({ mode: "translate", language: "Thai", checkedDiet: true });
    expect(out.items).toHaveLength(2);
    expect(out.items[0]!.note).toBe("Rice noodles.");
    expect(out.items[0]!.flags).toEqual([
      { kind: "allergy", text: "Contains peanuts", warning: ALLERGY_WARNING },
      { kind: "diet", text: "May contain pork", warning: null },
    ]);
    expect(out.items[1]).toMatchObject({ dish: false, flags: [], note: "" });
  });

  it("caps the list and fills an unknown language", () => {
    const items = Array.from({ length: MAX_ITEMS + 10 }, (_, i) => ({ original: `x${i}`, translated: `y${i}`, note: "", kind: "text" as const, contains: [], mayContain: [] }));
    const out = checkTranslation({ language: null, items }, null);
    expect(out.items).toHaveLength(MAX_ITEMS);
    expect(out.language).toBe("Unknown");
    expect(out.checkedDiet).toBe(false);
  });

  it("reads a sloppy model answer without failing", () => {
    const parsed = rawTranslationSchema.parse({ language: "Japanese", items: [{ original: "ラーメン", translated: "Ramen", kind: "soup", contains: "pork" }] });
    expect(parsed.items[0]).toMatchObject({ kind: "text", contains: [], mayContain: [] });
  });
});

describe("checkIdentification", () => {
  it("keeps the model's link only when the search results had it", () => {
    const seen = ["https://en.wikipedia.org/wiki/Mapo_tofu"];
    expect(checkIdentification({ name: "Mapo tofu", summary: "Tofu in a spicy sauce.", kind: "dish", sourceUrl: seen[0]!, seenUrls: seen }).source).toEqual({ url: seen[0], title: "en.wikipedia.org" });
    expect(checkIdentification({ name: "Mapo tofu", summary: "s", kind: "dish", sourceUrl: "javascript:alert(1)", seenUrls: [] }).source).toBeNull();
  });

  it("says so when it can't tell", () => {
    const out = checkIdentification({ name: null, summary: "", kind: "place", sourceUrl: null, seenUrls: [] });
    expect(out).toMatchObject({ name: null, kind: "unknown", source: null });
    expect(out.summary).toMatch(/couldn't tell/);
  });
});

describe("languageName", () => {
  it("names a language tag in English, and falls back to English", () => {
    expect(languageName("fr-CA")).toBe("Canadian French");
    expect(languageName("ja")).toBe("Japanese");
    expect(languageName(undefined)).toBe("English");
  });
});

describe("the camera on the Model", () => {
  const image = { mimeType: "image/jpeg", base64: "AAAA" };

  it("identifies with web search and takes links and titles from the search, not the model", async () => {
    const adapter = createScriptedAdapter();
    adapter.script("camera", [
      {
        answer: { name: "Wuhou Shrine", summary: "A temple.", kind: "place", sourceUrl: "https://en.wikipedia.org/wiki/Wuhou_Shrine" },
        sources: [{ url: "https://en.wikipedia.org/wiki/Wuhou_Shrine", title: "Wuhou Shrine - Wikipedia", site: "https://en.wikipedia.org/" }],
      },
    ]);
    const result = await createModelCameraModel(createModel(adapter)).identify({ image, place: "Chengdu, China" });
    expect(result.name).toBe("Wuhou Shrine");
    expect(result.seenUrls).toEqual(["https://en.wikipedia.org/wiki/Wuhou_Shrine", "https://en.wikipedia.org/"]);
    expect(result.titles?.["https://en.wikipedia.org/wiki/Wuhou_Shrine"]).toBe("Wuhou Shrine - Wikipedia");
    const [request] = adapter.requests("camera");
    expect(request!.ground).toEqual(["web"]);
    const first = request!.transcript[0]!;
    expect(first.role === "member" && first.parts[0]).toEqual({ mediaType: "image/jpeg", data: "AAAA" });
  });

  it("reads a translation leniently, and a refusal is the photo's fault", async () => {
    const adapter = createScriptedAdapter();
    adapter.script("camera", [{ answer: { language: "Chinese", items: [{ original: "宫保鸡丁", translated: "Kung pao chicken", kind: "menu" }] } }]);
    const model = createModelCameraModel(createModel(adapter));
    const translation = await model.translate({ image, to: "English", food: null });
    expect(translation.items[0]).toMatchObject({ kind: "text", contains: [], mayContain: [] });
    adapter.script("camera", [{ text: "", finish: "refused" }]);
    const refused = await model.translate({ image, to: "English", food: null }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(CameraModelError);
    expect((refused as CameraModelError).refused).toBe(true);
  });
});
