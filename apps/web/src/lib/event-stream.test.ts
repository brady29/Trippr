import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, SIGN_UP_NEEDED_EVENT } from "./api";
import { eventStream, frameReader, type Frame } from "./event-stream";

const bytes = (text: string) => new TextEncoder().encode(text);

/** An event stream that arrives in exactly these chunks, then ends. */
function streamOf(...chunks: (string | Uint8Array)[]) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(typeof c === "string" ? bytes(c) : c);
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const errorBody = (status: number, error: { code: string; message: string; details?: unknown }) =>
  new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } });

async function collect(path = "/trips/t1/live", options: Partial<Parameters<typeof eventStream>[1]> = {}) {
  const frames: Frame[] = [];
  await eventStream(path, { ...options, onFrame: (f) => frames.push(f) });
  return frames;
}

afterEach(() => vi.unstubAllGlobals());

describe("frameReader", () => {
  it("hands over whole frames only, wherever the chunks are cut", () => {
    const read = frameReader();
    expect(read("event: change\nda")).toEqual([]);
    expect(read('ta: {"kind":"trip"}\n')).toEqual([]);
    expect(read("\nevent: presence\ndata: []\n\ndata: tail")).toEqual([
      { event: "change", data: '{"kind":"trip"}' },
      { event: "presence", data: "[]" },
    ]);
    expect(read("\n\n")).toEqual([{ event: null, data: "tail" }]);
  });

  it("gives the same frames whether the text comes at once or a character at a time", () => {
    const text = 'event: text\ndata: {"type":"text","text":"Hi"}\n\n: ping\n\nevent: done\ndata: {"type":"done"}\n\n';
    const whole = frameReader()(text);
    const read = frameReader();
    const piecemeal = [...text].flatMap((c) => read(c));
    expect(whole).toHaveLength(2);
    expect(piecemeal).toEqual(whole);
  });

  it("drops the server's pings and frames without data", () => {
    expect(frameReader()(": ping\n\nevent: empty\n\ndata: x\n\n")).toEqual([{ event: null, data: "x" }]);
  });
});

describe("eventStream", () => {
  it("asks the API and reads frames split across chunks, a letter cut in two included", async () => {
    const snow = bytes('data: {"text":"Sapporo ☃"}\n\n');
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => streamOf("event: text\nda", 'ta: {"text":"Hel', 'lo"}\n', "\n", snow.slice(0, 26), snow.slice(26)));
    vi.stubGlobal("fetch", fetched);
    const opened = vi.fn();
    const frames = await collect("/trips/t1/assistant", { method: "POST", body: JSON.stringify({ message: "Hi" }), onOpen: opened });
    expect(frames).toEqual([
      { event: "text", data: '{"text":"Hello"}' },
      { event: null, data: '{"text":"Sapporo ☃"}' },
    ]);
    expect(opened).toHaveBeenCalledTimes(1);
    const [url, init] = fetched.mock.calls[0]!;
    expect(url).toMatch(/\/trips\/t1\/assistant$/);
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
  });

  it("leaves a form's content type to the browser", async () => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => streamOf());
    vi.stubGlobal("fetch", fetched);
    await collect("/trips/t1/assistant", { method: "POST", body: new FormData() });
    expect(new Headers(fetched.mock.calls[0]![1]?.headers).has("content-type")).toBe(false);
  });

  it("throws the API's error, details and all, when the request is turned down before the stream starts", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => errorBody(429, { code: "ai_limit", message: "That's all for today.", details: { resetsAt: "2027-01-02" } })));
    const opened = vi.fn();
    const error = await collect("/trips/t1/assistant", { method: "POST", body: "{}", onOpen: opened }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 429, code: "ai_limit", message: "That's all for today.", details: { resetsAt: "2027-01-02" } });
    expect(opened).not.toHaveBeenCalled();
  });

  it("opens the sign-up sheet for a guest, as api() does", async () => {
    const page = new EventTarget();
    vi.stubGlobal("window", page);
    const asked = vi.fn();
    page.addEventListener(SIGN_UP_NEEDED_EVENT, (e) => asked((e as CustomEvent<string>).detail));
    vi.stubGlobal("fetch", vi.fn(async () => errorBody(403, { code: "sign_up_needed", message: "Sign up to ask Gadaboo." })));
    await expect(collect("/trips/t1/assistant", { method: "POST", body: "{}" })).rejects.toMatchObject({ code: "sign_up_needed" });
    expect(asked).toHaveBeenCalledWith("Sign up to ask Gadaboo.");
  });

  it("says it can't reach the server when the request never gets there", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    await expect(collect()).rejects.toMatchObject({ status: 0, code: "network" });
  });

  it("rejects with the abort, not an error to show, when stopped before or while reading", async () => {
    const before = new AbortController();
    before.abort();
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => Promise.reject(init?.signal?.reason)));
    await expect(collect("/trips/t1/live", { signal: before.signal })).rejects.toMatchObject({ name: "AbortError" });

    const during = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes("data: one\n\n"));
            init?.signal?.addEventListener("abort", () => controller.error(init.signal!.reason));
          },
        });
        return new Response(body, { status: 200 });
      }),
    );
    const frames: Frame[] = [];
    const reading = eventStream("/trips/t1/live", {
      signal: during.signal,
      onFrame: (f) => {
        frames.push(f);
        during.abort();
      },
    });
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(frames).toEqual([{ event: null, data: "one" }]);
  });
});
