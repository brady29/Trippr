import { describe, expect, it } from "vitest";
import { sentBy, uploadProblem } from "./inbox";

const file = (name: string, mb: number) => ({ name, size: Math.round(mb * 1024 * 1024) });

describe("uploading to the inbox", () => {
  it("takes up to 3 files of 10 MB", () => {
    expect(uploadProblem([file("a.jpg", 1), file("b.pdf", 9.9), file("c.png", 0.2)])).toBeNull();
    expect(uploadProblem([])).toBe("Choose a photo or a PDF to upload.");
    expect(uploadProblem([file("a", 1), file("b", 1), file("c", 1), file("d", 1)])).toBe("Choose up to 3 files at a time.");
    expect(uploadProblem([file("ticket.pdf", 10.5)])).toBe("ticket.pdf is too big. Files can be up to 10 MB.");
  });

  it("says who sent each item and how", () => {
    expect(sentBy({ source: "upload", from: "a@example.com", fromName: "Ana" })).toBe("Uploaded by Ana");
    expect(sentBy({ source: "paste", from: null, fromName: null })).toBe("Pasted by someone");
    expect(sentBy({ source: "email", from: "a@example.com", fromName: null })).toBe("Emailed by a@example.com");
    expect(sentBy({ source: "telegram", from: "@ana", fromName: "Ana" })).toBe("Sent by Ana on Telegram");
  });
});
