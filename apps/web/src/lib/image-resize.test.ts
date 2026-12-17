import { describe, expect, it } from "vitest";
import { fitWithin, isResizable, jpegName, resizeImage } from "./image-resize";

describe("resizing photos before upload", () => {
  it("fits the long side within 2048 px and never enlarges", () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithin(3024, 4032)).toEqual({ width: 1536, height: 2048 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(10_000, 3)).toEqual({ width: 2048, height: 1 });
  });

  it("names the result as a JPEG", () => {
    expect(jpegName("IMG_0001.HEIC")).toBe("IMG_0001.jpg");
    expect(jpegName("receipt.final.png")).toBe("receipt.final.jpg");
    expect(jpegName("photo")).toBe("photo.jpg");
    expect(jpegName(".png")).toBe("photo.jpg");
  });

  it("tries photos, including HEIC with no type, and leaves PDFs alone", async () => {
    expect(isResizable({ type: "image/jpeg", name: "a.jpg" })).toBe(true);
    expect(isResizable({ type: "image/heic", name: "a.heic" })).toBe(true);
    expect(isResizable({ type: "", name: "IMG_1.HEIC" })).toBe(true);
    expect(isResizable({ type: "application/pdf", name: "ticket.pdf" })).toBe(false);
    const pdf = new File(["%PDF-1.7"], "ticket.pdf", { type: "application/pdf" });
    expect(await resizeImage(pdf)).toBe(pdf);
  });
});
