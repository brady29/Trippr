import { describe, expect, it } from "vitest";
import { appendNote, browserLanguages, cameraForm, cameraHref, dishLine, photoProblem, placeHint, tripIsOn } from "./camera";

describe("camera helpers", () => {
  it("knows when a trip is on", () => {
    expect(tripIsOn("2027-05-01", "2027-05-20", "2027-05-01")).toBe(true);
    expect(tripIsOn("2027-05-01", "2027-05-20", "2027-05-20")).toBe(true);
    expect(tripIsOn("2027-05-01", "2027-05-20", "2027-04-30")).toBe(false);
    expect(tripIsOn("2027-05-01", null, "2027-05-02")).toBe(false);
  });

  it("builds the form, leaving out empty fields", () => {
    const photo = new File([new Uint8Array([1, 2])], "menu.jpg", { type: "image/jpeg" });
    const form = cameraForm(photo, { mode: "whats_this", to: "en-CA", place: "  ", question: null });
    expect(form.get("mode")).toBe("whats_this");
    expect(form.get("to")).toBe("en-CA");
    expect(form.has("place")).toBe(false);
    expect(form.has("question")).toBe(false);
    expect((form.get("photo") as File).name).toBe("menu.jpg");
  });

  it("checks the photo before sending", () => {
    expect(photoProblem(null)).toMatch(/Take a photo/);
    expect(photoProblem({ size: 11 * 1024 * 1024, type: "image/jpeg", name: "a.jpg" })).toMatch(/too big/);
    expect(photoProblem({ size: 10, type: "application/pdf", name: "a.pdf" })).toMatch(/isn't a photo/);
    expect(photoProblem({ size: 10, type: "image/jpeg", name: "a.jpg" })).toBeNull();
  });

  it("writes a dish as a note line, with its flags", () => {
    const line = dishLine({
      original: "宫保鸡丁",
      translated: "Kung pao chicken",
      note: "Chicken with peanuts and chili.",
      flags: [{ kind: "allergy", text: "Contains peanuts", warning: "Check with staff. Translation can be wrong." }],
    });
    expect(line).toBe("Menu: Kung pao chicken (宫保鸡丁): Chicken with peanuts and chili. Contains peanuts.");
    expect(dishLine({ original: "Pho", translated: "Pho", note: "", flags: [] })).toBe("Menu: Pho");
  });

  it("adds a note line once, and refuses one that won't fit", () => {
    expect(appendNote(null, "Menu: Pho")).toBe("Menu: Pho");
    expect(appendNote("Book the hot pot\n", "Menu: Pho")).toBe("Book the hot pot\nMenu: Pho");
    expect(appendNote("Book the hot pot\nMenu: Pho", "Menu: Pho")).toBe("Book the hot pot\nMenu: Pho");
    expect(appendNote("x".repeat(1995), "Menu: Pho")).toBeNull();
  });

  it("names the place and links the page", () => {
    expect(placeHint({ name: "Chengdu", countryName: "China" })).toBe("Chengdu, China");
    expect(placeHint(null)).toBeNull();
    expect(cameraHref("asia-2027")).toBe("/camera?trip=asia-2027");
    expect(cameraHref()).toBe("/camera");
    expect(browserLanguages({ languages: ["fr-CA", "en"], language: "fr-CA" })).toEqual(["fr-CA", "en"]);
    expect(browserLanguages({ languages: [], language: "ja" })).toEqual(["ja"]);
  });
});
