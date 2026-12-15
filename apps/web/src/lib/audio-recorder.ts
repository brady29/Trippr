/**
 * Short voice clips for the agent and trip chat (feature 15): Opus in WebM where the browser records it, AAC in MP4
 * on Safari, at most 30 seconds. The microphone is asked for only when recording starts.
 */

export const MAX_CLIP_MS = 30_000;

/** What to record in, best first. */
export const AUDIO_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4;codecs=mp4a.40.2", "audio/mp4"] as const;

/** The first type this browser can record, or null when it can't record any of them. */
export function pickAudioType(isSupported: (type: string) => boolean): (typeof AUDIO_TYPES)[number] | null {
  return AUDIO_TYPES.find((t) => isSupported(t)) ?? null;
}

/** The file name for a clip of this type. */
export const clipName = (type: string) => (type.startsWith("audio/mp4") ? "voice.m4a" : "voice.webm");

export interface Clip {
  blob: Blob;
  /** Without codec parameters, as the API expects it. */
  type: "audio/webm" | "audio/mp4";
  name: string;
  durationMs: number;
}

/** Why recording couldn't start: no recorder in this browser, the microphone was refused, or none was found. */
export type RecorderProblem = "unsupported" | "denied" | "no_microphone";

export class RecorderError extends Error {
  constructor(readonly problem: RecorderProblem) {
    super(
      problem === "denied"
        ? "Gadaboo can't use the microphone. Allow it in your browser's site settings, then try again."
        : problem === "no_microphone"
          ? "No microphone was found."
          : "This browser can't record audio. Type your message instead.",
    );
    this.name = "RecorderError";
  }
}

export interface Recording {
  /** Stops and gives the clip (also called by itself at 30 seconds; `done` gets the clip then). */
  stop(): Promise<Clip>;
  /** Stops and throws the clip away. */
  cancel(): void;
  /** Settles with the clip once recording stops, however it stopped. */
  done: Promise<Clip>;
}

/**
 * Starts recording from the microphone. Throws RecorderError when it can't. Stops by itself after `maxMs`.
 */
export async function startRecording(options: { maxMs?: number } = {}): Promise<Recording> {
  const maxMs = options.maxMs ?? MAX_CLIP_MS;
  if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) throw new RecorderError("unsupported");
  const type = pickAudioType((t) => MediaRecorder.isTypeSupported(t));
  if (!type) throw new RecorderError("unsupported");
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (error) {
    const name = (error as { name?: string }).name;
    throw new RecorderError(name === "NotFoundError" || name === "OverconstrainedError" ? "no_microphone" : "denied");
  }

  // Low bitrate: speech only, and the API takes clips up to 1 MB.
  const recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 32_000 });
  const chunks: Blob[] = [];
  const started = performance.now();
  let cancelled = false;
  const release = () => stream.getTracks().forEach((t) => t.stop());
  const done = new Promise<Clip>((resolve, reject) => {
    recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    recorder.onerror = () => {
      release();
      reject(new Error("Recording stopped unexpectedly."));
    };
    recorder.onstop = () => {
      release();
      if (cancelled) return reject(new Error("Cancelled"));
      const base = type.startsWith("audio/mp4") ? "audio/mp4" : "audio/webm";
      resolve({ blob: new Blob(chunks, { type: base }), type: base, name: clipName(type), durationMs: Math.min(maxMs, Math.round(performance.now() - started)) });
    };
  });
  // A cancelled clip rejects `done`; nobody needs to hear about that.
  done.catch(() => undefined);
  const timer = setTimeout(() => {
    if (recorder.state !== "inactive") recorder.stop();
  }, maxMs);
  recorder.start(1000);

  return {
    done,
    stop() {
      clearTimeout(timer);
      if (recorder.state !== "inactive") recorder.stop();
      return done;
    },
    cancel() {
      clearTimeout(timer);
      cancelled = true;
      if (recorder.state !== "inactive") recorder.stop();
      else release();
    },
  };
}
