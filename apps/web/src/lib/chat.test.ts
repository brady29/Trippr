import type { ChatMessage, ChatPage, ChatUnread } from "@gadaboo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { applyChatLive, mergeMessage, refsInText } from "./chat";
import { keys } from "./query-keys";

const msg = (id: string, createdAt: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  tripId: "t",
  kind: "member",
  text: id,
  createdAt,
  editedAt: null,
  deletedAt: null,
  author: { id: "u1", name: "Sam" },
  telegramName: null,
  refs: [],
  attachments: [],
  mentions: [],
  askedBy: null,
  proposals: [],
  changes: [],
  about: null,
  streaming: false,
  error: null,
  ...over,
});

describe("trip chat in the browser", () => {
  it("adds messages in time order and replaces changed ones", () => {
    const a = msg("a", "2027-01-01T10:00:00Z");
    const c = msg("c", "2027-01-01T12:00:00Z");
    const list = mergeMessage(mergeMessage([], c), a);
    expect(list.map((m) => m.id)).toEqual(["a", "c"]);
    expect(mergeMessage(list, { ...a, text: "edited" })[0]!.text).toBe("edited");
    // A late streamed update never undoes the finished answer.
    expect(mergeMessage([{ ...c, text: "done" }], { ...c, text: "do", streaming: true })[0]!.text).toBe("done");
  });

  it("keeps only the #references still in the text", () => {
    const refs = [
      { kind: "stop" as const, id: "s1", label: "Chengdu" },
      { kind: "stop" as const, id: "s2", label: "Xi an" },
    ];
    expect(refsInText("Two nights in #Chengdu?", refs).map((r) => r.id)).toEqual(["s1"]);
    expect(refsInText("#Xian then", refs).map((r) => r.id)).toEqual(["s2"]);
  });

  it("counts someone else's new message as unread unless the chat is open", () => {
    const qc = new QueryClient();
    qc.setQueryData<ChatPage>(keys.chat("t"), { messages: [], hasMore: false, unread: 0, readUpTo: null, agent: true, photos: true, members: [], canApply: true });
    qc.setQueryData<ChatUnread>(keys.chatUnread("t"), { enabled: true, unread: 0 });
    applyChatLive(qc, "t", { kind: "chat", action: "new", message: msg("m1", "2027-01-01T10:00:00Z") }, "me", false);
    applyChatLive(qc, "t", { kind: "chat", action: "new", message: msg("m2", "2027-01-01T10:01:00Z", { author: { id: "me", name: "Me" } }) }, "me", false);
    applyChatLive(qc, "t", { kind: "chat", action: "new", message: msg("m3", "2027-01-01T10:02:00Z") }, "me", true);
    expect(qc.getQueryData<ChatUnread>(keys.chatUnread("t"))!.unread).toBe(1);
    expect(qc.getQueryData<ChatPage>(keys.chat("t"))!.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
  });
});
