import { describe, expect, it } from "vitest";
import { itemNote, sentBy, uploadProblem } from "./inbox";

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

describe("itemNote", () => {
  const waiting = { status: "pending" as const, kind: "stay" as const, note: "Kyoto isn't on the current route. Pick a stop to add it to." };
  it("gives an editor the inbox's note, which says what to do", () => {
    expect(itemNote(waiting, true)).toBe(waiting.note);
  });
  it("tells someone who can't add that a waiting item waits for an editor", () => {
    expect(itemNote(waiting, false)).toBe("Waiting for an editor to add it.");
    expect(itemNote({ status: "pending", kind: "unknown", note: "Add it yourself in Activities, or discard it." }, false)).toMatch(/An editor can add it by hand/);
  });
  it("shows what already happened to everyone", () => {
    expect(itemNote({ status: "applied", kind: "leg", note: "Added to Kyoto (stop 3) as booked." }, false)).toBe("Added to Kyoto (stop 3) as booked.");
    expect(itemNote({ status: "failed", kind: "unknown", note: "Couldn't read this: overloaded" }, false)).toBe("Couldn't read this: overloaded");
  });
});
