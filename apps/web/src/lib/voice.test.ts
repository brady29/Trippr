import { describe, expect, it } from "vitest";
import { HOLD_MS, questionForm, releaseAction } from "./voice";

describe("voice and photo input", () => {
  it("sends when the mic was held, and keeps recording after a tap", () => {
    expect(releaseAction(HOLD_MS + 50)).toBe("send");
    expect(releaseAction(HOLD_MS)).toBe("send");
    expect(releaseAction(120)).toBe("keep");
  });

  it("sends a clip or a photo with the words as a form", () => {
    const clip = { blob: new Blob(["x"], { type: "audio/webm" }), name: "voice.webm" };
    const withClip = questionForm("", { clip });
    expect(withClip.has("message")).toBe(false);
    expect((withClip.get("audio") as File).name).toBe("voice.webm");

    const photo = new File(["y"], "IMG_1.jpg", { type: "image/jpeg" });
    const withPhoto = questionForm("  What is this? ", { photo });
    expect(withPhoto.get("message")).toBe("What is this?");
    expect((withPhoto.get("photo") as File).name).toBe("IMG_1.jpg");
    // A clip wins over a photo: one file per question.
    expect(questionForm("hi", { photo, clip }).has("photo")).toBe(false);
  });
});
