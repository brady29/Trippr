import { describe, expect, it } from "vitest";
import { clipName, MAX_CLIP_MS, pickAudioType, RecorderError } from "./audio-recorder";

describe("recording voice clips", () => {
  it("records Opus in WebM where it can, and AAC in MP4 on Safari", () => {
    expect(pickAudioType(() => true)).toBe("audio/webm;codecs=opus");
    expect(pickAudioType((t) => t === "audio/webm")).toBe("audio/webm");
    expect(pickAudioType((t) => t.startsWith("audio/mp4"))).toBe("audio/mp4;codecs=mp4a.40.2");
    expect(pickAudioType(() => false)).toBeNull();
  });

  it("names clips by their container and stops at 30 seconds", () => {
    expect(clipName("audio/webm;codecs=opus")).toBe("voice.webm");
    expect(clipName("audio/mp4")).toBe("voice.m4a");
    expect(MAX_CLIP_MS).toBe(30_000);
  });

  it("explains a refused microphone in plain words", () => {
    expect(new RecorderError("denied").message).toBe("Gadaboo can't use the microphone. Allow it in your browser's site settings, then try again.");
    expect(new RecorderError("unsupported").problem).toBe("unsupported");
  });
});
