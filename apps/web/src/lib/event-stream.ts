import { request } from "./api";

/** One server-sent event: its `event:` name (null when it has none) and its `data:`. */
export interface Frame {
  event: string | null;
  data: string;
}

/**
 * Puts server-sent events back together from the text as it arrives. A frame ends at a blank line, wherever the
 * chunks happen to be cut; what is left over waits for the next chunk. Comments (the server's `: ping`) and frames
 * without data are dropped.
 */
export function frameReader(): (chunk: string) => Frame[] {
  let buffer = "";
  return (chunk) => {
    buffer += chunk;
    const frames: Frame[] = [];
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const frame = parseFrame(buffer.slice(0, cut));
      buffer = buffer.slice(cut + 2);
      if (frame) frames.push(frame);
    }
    return frames;
  };
}

function parseFrame(block: string): Frame | null {
  let event: string | null = null;
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("event: ")) event = line.slice(7);
    else if (line.startsWith("data: ")) data.push(line.slice(6));
  }
  return data.length && data.some(Boolean) ? { event, data: data.join("\n") } : null;
}

export interface EventStreamOptions {
  method?: "GET" | "POST";
  /** JSON as text, or a form with files (the browser sets its boundary). */
  body?: string | FormData;
  /** Aborting it stops the request, or the reading; `eventStream` then rejects with the abort. */
  signal?: AbortSignal;
  /** The server accepted the request and the stream is open; frames follow. */
  onOpen?: () => void;
  onFrame: (frame: Frame) => void;
}

/**
 * Opens a stream of server-sent events on the API as the current user and hands over each frame until the server
 * ends it. A request the API turns down is thrown as the same ApiError api() throws (its code, message and details,
 * and the sign-up sheet for a guest); a stream stopped through `signal` rejects with the abort itself, so the caller
 * can tell stopping from failing by its own signal.
 */
export async function eventStream(path: string, { method = "GET", body, signal, onOpen, onFrame }: EventStreamOptions): Promise<void> {
  let res: Response;
  try {
    res = await request(path, { method, ...(body !== undefined ? { body } : {}), ...(signal ? { signal } : {}) });
  } catch (e) {
    // Stopped, not unreachable.
    if (signal?.aborted) throw signal.reason ?? e;
    throw e;
  }
  if (!res.body) throw new Error(`No stream in the answer (${res.status})`);
  onOpen?.();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const read = frameReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    for (const frame of read(decoder.decode(value, { stream: true }))) onFrame(frame);
  }
}
