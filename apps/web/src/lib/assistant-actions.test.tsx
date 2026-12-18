import type { AssistantChangeCard, AssistantProposal, AssistantThread, ChatMessage } from "@gadaboo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { decideProposal, staleProposal, undoChangeSet, useAction } from "./assistant-actions";
import { keys, staleAfter } from "./query-keys";

// Applying, dismissing and undoing against a faked API: the cache and the functions are real.
const T = "t1";
const open = { id: "p1", kind: "add_stop", status: "open", summary: "Add Chengdu for 2 nights.", routeId: "r1", version: 3 } as AssistantProposal;
const other = { ...open, id: "p2", summary: "Add Xi'an for 2 nights." } as AssistantProposal;
const idea = { ...open, id: "p3", kind: "add_activity", summary: "Add the panda base." } as AssistantProposal;
const change = { changeSetId: "cs_1", routeId: "r1", summary: "Added Chengdu.", lines: [], diffs: [], status: "applied", via: "agent" } as AssistantChangeCard;
const STALE_NOTE = "The plan changed; ask again.";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, code: string, message: string, details?: unknown) => json({ error: { code, message, details } }, status);

/** The API answering each request with the next of these. Returns the calls made, as "METHOD /path". */
function answers(...responses: Response[]) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      return responses.shift() ?? json({});
    }),
  );
  return calls;
}

/** A cache holding my conversation with the Assistant: one answer with two Proposals and one change. */
function seeded() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  qc.setQueryData<AssistantThread>(keys.assistantThread(T), {
    enabled: true,
    reason: null,
    dailyLimit: 30,
    usedToday: 1,
    canPropose: true,
    turns: [{ role: "assistant", text: "Here you go.", at: "", proposals: [open, other, idea], changes: [change] }],
  } as AssistantThread);
  const refreshed: unknown[] = [];
  vi.spyOn(qc, "invalidateQueries").mockImplementation(async (filters) => void refreshed.push(filters?.queryKey));
  const turn = () => qc.getQueryData<AssistantThread>(keys.assistantThread(T))!.turns[0]!;
  return { qc, refreshed, proposal: (id: string) => turn().proposals!.find((p) => p.id === id)!, change: () => turn().changes![0]! };
}

/** A chat card with the same Proposals and change, and what the chat was told to show. */
function chatCard() {
  const message = { id: "msg_1", tripId: T, kind: "card", text: "", proposals: [open, other], changes: [change] } as unknown as ChatMessage;
  const shown: ChatMessage[] = [];
  return { message, shown, place: { in: "chat" as const, message, onMessage: (m: ChatMessage) => void shown.push(m) } };
}

const THREAD = keys.assistantThread(T);
const AFTER_CHANGE_SET = staleAfter({ kind: "changeSet", tripId: T });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a Proposal in the Assistant panel", () => {
  it("is applied: the card says so, and the Route and the conversation are refreshed", async () => {
    const { qc, refreshed, proposal } = seeded();
    const calls = answers(json({ proposal: { ...open, status: "applied" } }));
    const next = await decideProposal(qc, { in: "assistant", tripId: T }, open, "apply");
    expect(calls).toEqual([`POST /trips/${T}/assistant/proposals/p1/apply`]);
    expect(next.status).toBe("applied");
    expect(proposal("p1").status).toBe("applied");
    expect(proposal("p2").status).toBe("open");
    expect(refreshed).toEqual([...staleAfter({ kind: "route", tripId: T }), THREAD]);
  });

  it("refreshes the Ideas, not the Route's bookings, when it added an Idea", async () => {
    const { qc, refreshed } = seeded();
    answers(json({ proposal: { ...idea, status: "applied" } }));
    await decideProposal(qc, { in: "assistant", tripId: T }, idea, "apply");
    expect(refreshed).toEqual([...staleAfter({ kind: "idea", tripId: T }), THREAD]);
  });

  it("is dismissed: the card says so and nothing is refetched", async () => {
    const { qc, refreshed, proposal } = seeded();
    const calls = answers(json({ proposal: { ...open, status: "dismissed" } }));
    await decideProposal(qc, { in: "assistant", tripId: T }, open, "dismiss");
    expect(calls).toEqual([`POST /trips/${T}/assistant/proposals/p1/dismiss`]);
    expect(proposal("p1").status).toBe("dismissed");
    expect(refreshed).toEqual([]);
  });

  it("went Stale: the card says so, it is no error, and only the conversation is refreshed", async () => {
    const { qc, refreshed, proposal } = seeded();
    answers(refusal(409, "version_conflict", STALE_NOTE, { proposal: { ...open, status: "stale", note: STALE_NOTE } }));
    const next = await decideProposal(qc, { in: "assistant", tripId: T }, open, "apply");
    expect(next).toMatchObject({ id: "p1", status: "stale", note: STALE_NOTE });
    expect(proposal("p1")).toMatchObject({ status: "stale", note: STALE_NOTE });
    expect(refreshed).toEqual([THREAD]);
  });

  it("couldn't be applied (the change itself failed): the card says so and the plan is left alone", async () => {
    const { qc, refreshed, proposal } = seeded();
    answers(json({ proposal: { ...open, status: "failed", note: "Chengdu is already on the route." } }));
    expect((await decideProposal(qc, { in: "assistant", tripId: T }, open, "apply")).status).toBe("failed");
    expect(proposal("p1").status).toBe("failed");
    expect(refreshed).toEqual([]);
  });

  it("throws a failed request, leaves the card open, and asks for the conversation again", async () => {
    const { qc, refreshed, proposal } = seeded();
    answers(refusal(403, "forbidden", "Only editors and owners can apply suggested changes."));
    await expect(decideProposal(qc, { in: "assistant", tripId: T }, open, "apply")).rejects.toMatchObject({ status: 403, code: "forbidden" });
    expect(proposal("p1").status).toBe("open");
    expect(refreshed).toEqual([THREAD]);
  });

  it("treats a version conflict that names no Proposal as a failure", async () => {
    const { qc } = seeded();
    answers(refusal(409, "version_conflict", "This route changed since you loaded it."));
    await expect(decideProposal(qc, { in: "assistant", tripId: T }, open, "apply")).rejects.toBeInstanceOf(ApiError);
    expect(staleProposal(new Error("no"))).toBeNull();
  });
});

describe("a Proposal on a chat card", () => {
  it("is applied: the chat shows the message as it is now, and what a change set touches is refreshed", async () => {
    const { qc, refreshed } = seeded();
    const { message, shown, place } = chatCard();
    const after = { ...message, proposals: [{ ...open, status: "applied" }, other] } as ChatMessage;
    const calls = answers(json({ message: after }));
    const next = await decideProposal(qc, place, open, "apply");
    expect(calls).toEqual(["POST /messages/msg_1/proposals/p1/apply"]);
    expect(next.status).toBe("applied");
    expect(shown).toEqual([after]);
    // My own conversation with the Assistant is not refetched for a card in chat.
    expect(refreshed).toEqual(AFTER_CHANGE_SET.filter((k) => JSON.stringify(k) !== JSON.stringify(THREAD)));
    expect(refreshed).not.toContainEqual(THREAD);
  });

  it("is dismissed: the chat shows it and nothing is refetched", async () => {
    const { qc, refreshed } = seeded();
    const { message, shown, place } = chatCard();
    const after = { ...message, proposals: [{ ...open, status: "dismissed" }, other] } as ChatMessage;
    answers(json({ message: after }));
    expect((await decideProposal(qc, place, open, "dismiss")).status).toBe("dismissed");
    expect(shown).toEqual([after]);
    expect(refreshed).toEqual([]);
  });

  it("went Stale in the answer: the card says so and the plan is not refetched", async () => {
    const { qc, refreshed } = seeded();
    const { message, shown, place } = chatCard();
    const after = { ...message, proposals: [{ ...open, status: "stale", note: STALE_NOTE }, other] } as ChatMessage;
    answers(json({ message: after }));
    expect((await decideProposal(qc, place, open, "apply")).status).toBe("stale");
    expect(shown).toEqual([after]);
    expect(refreshed).toEqual([]);
  });

  it("went Stale as a refusal: the card on the message says so, as it does in the panel", async () => {
    const { qc, refreshed } = seeded();
    const { shown, place } = chatCard();
    answers(refusal(409, "version_conflict", STALE_NOTE, { proposal: { ...open, status: "stale", note: STALE_NOTE } }));
    const next = await decideProposal(qc, place, open, "apply");
    expect(next.status).toBe("stale");
    expect(shown).toHaveLength(1);
    expect(shown[0]!.proposals.map((p) => p.status)).toEqual(["stale", "open"]);
    expect(refreshed).toEqual([]);
  });

  it("throws a failed request and shows nothing new", async () => {
    const { qc, refreshed } = seeded();
    const { shown, place } = chatCard();
    answers(refusal(500, "internal", "Something went wrong."));
    await expect(decideProposal(qc, place, open, "apply")).rejects.toMatchObject({ status: 500 });
    expect(shown).toEqual([]);
    expect(refreshed).toEqual([]);
  });
});

describe("undoing a change set", () => {
  it("marks its card undone in the conversation and refreshes what a change set touches", async () => {
    const { qc, refreshed, change: card } = seeded();
    const calls = answers(json({ changeSet: { id: "cs_1", undoneAt: "2027-01-02T08:00:00Z" }, route: null, note: "Undone: Added Chengdu." }));
    const res = await undoChangeSet(qc, T, "cs_1");
    expect(calls).toEqual(["POST /changesets/cs_1/undo"]);
    expect(res.note).toBe("Undone: Added Chengdu.");
    expect(card()).toMatchObject({ status: "undone", undoneAt: "2027-01-02T08:00:00Z" });
    expect(refreshed).toEqual(AFTER_CHANGE_SET);
    expect(refreshed).toContainEqual(keys.changeSets(T));
  });

  it("works from the History sheet, with no conversation cached", async () => {
    const qc = new QueryClient();
    answers(json({ changeSet: { id: "cs_9", undoneAt: null }, route: null, note: "Undone." }));
    await expect(undoChangeSet(qc, T, "cs_9")).resolves.toMatchObject({ note: "Undone." });
    expect(qc.getQueryData(THREAD)).toBeUndefined();
  });

  it("throws a failed request, leaves the card as it was, and asks for the conversation again", async () => {
    const { qc, refreshed, change: card } = seeded();
    answers(refusal(409, "version_conflict", "The route has changed since, so this can't be undone."));
    await expect(undoChangeSet(qc, T, "cs_1")).rejects.toMatchObject({ status: 409, message: "The route has changed since, so this can't be undone." });
    expect(card().status).toBe("applied");
    expect(refreshed).toEqual([THREAD]);
  });
});

describe("a card's busy and error state", () => {
  it("is busy with the action under way, then free again, and says it went through", async () => {
    const { result } = renderHook(() => useAction<"apply" | "dismiss">());
    expect(result.current).toMatchObject({ busy: null, error: null });
    let finish!: () => void;
    let went!: Promise<boolean>;
    act(() => {
      went = result.current.run("apply", () => new Promise<void>((resolve) => (finish = resolve)));
    });
    expect(result.current.busy).toBe("apply");
    await act(async () => {
      finish();
      await went;
    });
    expect(await went).toBe(true);
    expect(result.current).toMatchObject({ busy: null, error: null });
  });

  it("keeps a failure to show, and clears it when the next action starts", async () => {
    const { result } = renderHook(() => useAction());
    const failure = new ApiError(500, "internal", "Something went wrong.");
    let went = true;
    await act(async () => {
      went = await result.current.run("undo", () => Promise.reject(failure));
    });
    expect(went).toBe(false);
    expect(result.current).toMatchObject({ busy: null, error: failure });
    await act(async () => {
      await result.current.run("undo", async () => undefined);
    });
    expect(result.current.error).toBeNull();
  });
});
