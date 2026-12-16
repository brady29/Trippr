import { NOTHING_HEARD, type AssistantThread, type AssistantTurn, type ChangeSetList, type InboxItem, type RouteView } from "@gadaboo/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Attachment, RoundRequest } from "../src/ai";
import { createScriptedAdapter, type ScriptStep } from "../src/ai/scripted";
import { TRANSCRIBE_PROMPT } from "../src/services/assistant/service";
import type { Extracted, InboxReader } from "../src/services/inbox/reader";
import { signIn, startHarness, type Harness } from "./harness";
import { form, jpeg, webm, type FormPart } from "./upload-kit";

/** Feature 15: voice messages and photos in the agent panel. */

const TRIP = "asia-2027";
const MAIN = "route-main";

/** What the fake model "hears" in the next clip. */
let heard = "";
/** The fake model's answers after the transcript, in order. */
let steps: ((request: RoundRequest) => ScriptStep)[] = [];
const isTranscription = (r: RoundRequest) => r.instructions[0] === TRANSCRIBE_PROMPT;
const model = createScriptedAdapter();
model.script("assistant", (request) => (isTranscription(request) ? { text: heard } : (steps.shift() ?? (() => ({ text: "Done." })))(request)));
const requests = () => model.requests("assistant");
/** What the member sent in a request: their words and any files. */
const memberParts = (r: RoundRequest): (string | Attachment)[] => {
  const first = [...r.transcript].reverse().find((e) => e.role === "member");
  return first?.role === "member" ? first.parts : [];
};

/** Stands in for the inbox's Gemini reader: finds whatever the test queues. */
let found: Extracted = { items: [] };
let reads = 0;
const reader: InboxReader = {
  name: "gemini",
  async read() {
    reads++;
    return found;
  },
};

type Event = { event: string; data: any };
function parseEvents(text: string): Event[] {
  return text
    .split("\n\n")
    .map((block) => {
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      return event && data ? { event, data: JSON.parse(data) } : null;
    })
    .filter((e): e is Event => e !== null);
}

let h: Harness;
let editor: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;

async function send(token: string, parts: FormPart[]) {
  const { payload, headers } = form(parts);
  const res = await h.app.inject({ method: "POST", url: `/trips/${TRIP}/assistant`, payload, headers: { ...headers, authorization: `Bearer ${token}` } });
  return { status: res.statusCode, events: parseEvents(res.body), body: res.body };
}

const route = async () => (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body;
const voice = async (data = webm()) => send(editor.token, [{ name: "audio", filename: "voice.webm", type: "audio/webm;codecs=opus", data }]);

beforeAll(async () => {
  h = await startHarness({ modelAdapter: model, inboxReader: reader });
  const owner = await signIn(h.app, "Voice Owner");
  editor = await signIn(h.app, "Voice Editor");
  viewer = await signIn(h.app, "Voice Viewer");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  for (const [who, role] of [
    [editor, "editor"],
    [viewer, "viewer"],
  ] as const) {
    const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role });
    await who.api.post(`/invites/${invite.body.token}/accept`);
  }
});

afterAll(async () => {
  await h?.close();
});

beforeEach(() => {
  steps = [];
  heard = "";
  found = { items: [] };
});

describe("voice messages to the agent", () => {
  it("sends the clip to Gemini as audio, says what it heard first, and answers that", async () => {
    heard = "What's still unbooked?";
    let asked: RoundRequest | undefined;
    steps = [
      (request) => {
        asked = request;
        return { text: "Most of the trains." };
      },
    ];
    const res = await voice();
    expect(res.status).toBe(200);
    expect(res.events[0]).toEqual({ event: "transcript", data: { type: "transcript", text: "What's still unbooked?" } });
    expect(res.events.at(-1)!.event).toBe("done");

    // The transcription request carried the clip as audio, and nothing else ran with it.
    const transcription = requests().find(isTranscription)!;
    const audio = memberParts(transcription).find((p): p is Attachment => typeof p !== "string")!;
    expect(audio.mediaType).toBe("audio/webm");
    expect(Buffer.from(audio.data, "base64").equals(webm())).toBe(true);
    expect(transcription.tools).toEqual([]);
    // The answer was asked with the words, as the member's message, and told it was spoken.
    const question = memberParts(asked!).filter((p) => typeof p === "string").join("");
    expect(question).toBe("What's still unbooked?");
    expect(asked!.instructions.join("\n")).toContain("voice message");

    const thread = (await editor.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    expect(thread.turns.at(-2)).toMatchObject({ role: "user", text: "What's still unbooked?", input: "voice" });
  });

  it("marks changes made by voice, with an Undo", async () => {
    const before = await route();
    const seoul = before.stops.find((s) => s.city.code === "SEL")!;
    heard = "Add a night in Seoul";
    steps = [() => ({ calls: [{ name: "change_plan", args: { changes: [{ kind: "set_nights", stopId: seoul.id, nights: seoul.nights + 1 }] } }] }), () => ({ text: "Added a night in Seoul." })];
    const res = await voice();
    expect(res.events[0]!.event).toBe("transcript");
    const turn = res.events.at(-1)!.data.turn as AssistantTurn;
    expect(turn.changes).toHaveLength(1);
    expect(turn.changes![0]).toMatchObject({ status: "applied", via: "voice" });
    expect((await route()).stops.find((s) => s.id === seoul.id)!.nights).toBe(seoul.nights + 1);

    const history = (await editor.api.get<ChangeSetList>(`/trips/${TRIP}/changesets`)).body.changeSets;
    expect(history[0]).toMatchObject({ id: turn.changes![0]!.changeSetId, via: "voice", canUndo: true });
    expect((await editor.api.post(`/changesets/${turn.changes![0]!.changeSetId}/undo`)).status).toBe(200);
    expect((await route()).stops.find((s) => s.id === seoul.id)!.nights).toBe(seoul.nights);
  });

  it("says so when nothing was heard, and asks nothing", async () => {
    const before = requests().length;
    heard = "  ";
    const res = await voice();
    expect(res.events).toEqual([{ event: "error", data: { type: "error", message: NOTHING_HEARD } }]);
    // Only the transcription ran.
    expect(requests().slice(before).every(isTranscription)).toBe(true);
  });

  it("refuses a clip that isn't audio it can read, or too long", async () => {
    const fake = await send(editor.token, [{ name: "audio", filename: "voice.webm", type: "audio/webm", data: Buffer.from("not really a clip") }]);
    expect(fake.status).toBe(415);
    const big = await voice(Buffer.concat([webm(), Buffer.alloc(1024 * 1024 + 10)]));
    expect(big.status).toBe(413);
  });
});

describe("photos to the agent", () => {
  it("sends the photo with the question as an attachment", async () => {
    let asked: RoundRequest | undefined;
    steps = [
      (request) => {
        asked = request;
        return { text: "That's the Bund in Shanghai." };
      },
    ];
    const photo = await jpeg();
    const res = await send(editor.token, [
      { name: "message", value: "What is this?" },
      { name: "photo", filename: "IMG_1.jpg", type: "image/jpeg", data: photo },
    ]);
    expect(res.status).toBe(200);
    const parts = memberParts(asked!);
    expect(parts[0]).toMatchObject({ mediaType: "image/jpeg" });
    expect(parts[1]).toBe("What is this?");
    // Nothing that looks like a booking: no offer, and nothing left in the Inbox.
    expect((res.events.at(-1)!.data.turn as AssistantTurn).bookings).toBeUndefined();
    const inbox = (await editor.api.get<{ items: InboxItem[] }>(`/trips/${TRIP}/inbox`)).body.items;
    expect(inbox).toHaveLength(0);
    const thread = (await editor.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    expect(thread.turns.at(-2)).toMatchObject({ role: "user", text: "What is this?", input: "photo" });
  });

  it("offers a booking screenshot as Save as booking, and changes nothing until it is saved", async () => {
    const view = await route();
    const csx = view.stops.find((s) => s.city.code === "CSX")!;
    found = {
      items: [
        {
          kind: "leg",
          summary: "Train G89 Guangzhou South to Changsha South",
          expense: null,
          stay: null,
          activity: null,
          leg: {
            mode: "hsr",
            status: "booked",
            fromCityCode: "CAN",
            toCityCode: "CSX",
            fromName: "Guangzhou South",
            toName: "Changsha South",
            fromAirport: null,
            toAirport: null,
            operator: "China Railway",
            number: "G89",
            departAt: `${csx.arrive}T09:00+08:00`,
            arriveAt: `${csx.arrive}T13:30+08:00`,
            pricePerPersonCad: 120,
            bookingRef: "E99887766",
            seat: "05C",
          },
        },
        // Only bookings are offered: an idea in the same photo is left out.
        { kind: "activity", summary: "Pozi Street", expense: null, stay: null, leg: null, activity: { title: "Pozi Street", cityCode: "CSX", url: null, tags: [], costCad: null, note: null } },
      ],
    };
    steps = [() => ({ text: "That's your train to Changsha." })];
    const res = await send(editor.token, [
      { name: "message", value: "Is this the right train?" },
      { name: "photo", filename: "ticket.jpg", type: "image/jpeg", data: await jpeg() },
    ]);
    const turn = res.events.at(-1)!.data.turn as AssistantTurn;
    expect(turn.bookings).toHaveLength(1);
    const [offer] = turn.bookings!;
    expect(offer).toMatchObject({ kind: "leg", status: "open", summary: "Train G89 Guangzhou South to Changsha South" });
    // Not applied: the route has no G89 yet, and the item waits in the Inbox.
    expect(JSON.stringify(await route())).not.toContain("G89");
    const items = (await editor.api.get<{ items: InboxItem[] }>(`/trips/${TRIP}/inbox`)).body.items;
    expect(items.map((i) => [i.id, i.status])).toEqual([[offer!.inboxItemId, "pending"]]);

    // Save as booking: the inbox's own accept.
    const saved = await editor.api.post<InboxItem>(`/inbox/${offer!.inboxItemId}/accept`);
    expect(saved.body.status).toBe("applied");
    expect(JSON.stringify(await route())).toContain("G89");
    const thread = (await editor.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    expect(thread.turns.at(-1)!.bookings![0]).toMatchObject({ status: "saved" });
  });

  it("reads no bookings for viewers", async () => {
    const before = reads;
    steps = [() => ({ text: "A train ticket." })];
    const res = await send(viewer.token, [
      { name: "message", value: "What is this?" },
      { name: "photo", filename: "ticket.jpg", type: "image/jpeg", data: await jpeg() },
    ]);
    expect(res.status).toBe(200);
    expect(reads).toBe(before);
    expect((res.events.at(-1)!.data.turn as AssistantTurn).bookings).toBeUndefined();
  });

  it("still takes plain JSON questions, and needs words with a photo", async () => {
    steps = [() => ({ text: "Hi." })];
    expect((await editor.api.post(`/trips/${TRIP}/assistant`, { message: "Hello?" })).status).toBe(200);
    const bare = await send(editor.token, [{ name: "photo", filename: "x.jpg", type: "image/jpeg", data: await jpeg() }]);
    expect(bare.status).toBe(400);
  });
});
