"use client";

import { MIC_DENIED_HELP } from "@gadaboo/contracts";
import { useEffect, useRef, useState } from "react";
import { MAX_CLIP_MS, RecorderError, startRecording, type Clip, type Recording } from "@/lib/audio-recorder";
import { releaseAction } from "@/lib/voice";
import { MicIcon, XIcon } from "./icons";

/**
 * The mic button (feature 15), in the agent panel and trip chat. Press and hold to talk, let go to send. Or tap once
 * to start and tap again to send, for people who can't hold. Clips stop by themselves at 30 seconds. The browser asks
 * for the microphone only on the first press; if it was refused, the button says how to turn it back on.
 */
export function VoiceButton({ onClip, disabled = false, label = "Hold to talk" }: { onClip: (clip: Clip) => void; disabled?: boolean; label?: string }) {
  const [state, setState] = useState<"idle" | "starting" | "recording">("idle");
  const [problem, setProblem] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const recording = useRef<Promise<Recording | null> | null>(null);
  const pressedAt = useRef(0);
  const handled = useRef(false);
  const deliver = useRef(onClip);
  useEffect(() => {
    deliver.current = onClip;
  }, [onClip]);

  // Leaving the page (or closing the panel) mid-recording throws the clip away and frees the mic.
  useEffect(
    () => () => {
      void recording.current?.then((r) => r?.cancel());
    },
    [],
  );

  useEffect(() => {
    if (state !== "recording") return;
    const started = Date.now();
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Date.now() - started), 250);
    return () => clearInterval(timer);
  }, [state]);

  const begin = () => {
    setProblem(null);
    setState("starting");
    handled.current = false;
    const started = startRecording()
      .then((r) => {
        setState("recording");
        // At 30 seconds it stops by itself: send what there is.
        void r.done.then(
          (clip) => {
            if (handled.current) return;
            handled.current = true;
            recording.current = null;
            setState("idle");
            deliver.current(clip);
          },
          () => undefined,
        );
        return r;
      })
      .catch((e: unknown) => {
        recording.current = null;
        setState("idle");
        setProblem(e instanceof RecorderError ? (e.problem === "denied" ? MIC_DENIED_HELP : e.message) : "The microphone didn't start. Try again.");
        return null;
      });
    recording.current = started;
  };

  const finish = async () => {
    const r = await recording.current;
    if (!r || handled.current) return;
    handled.current = true;
    recording.current = null;
    setState("idle");
    try {
      const clip = await r.stop();
      if (clip.durationMs < 300 || !clip.blob.size) return setProblem("That was too short. Hold the button while you talk.");
      deliver.current(clip);
    } catch {
      setProblem("The recording stopped. Try again.");
    }
  };

  const cancel = async () => {
    const r = await recording.current;
    handled.current = true;
    recording.current = null;
    setState("idle");
    r?.cancel();
  };

  const busy = state !== "idle";
  const seconds = Math.max(0, Math.round((MAX_CLIP_MS - elapsed) / 1000));
  return (
    <div className="relative flex shrink-0 items-end gap-1">
      {state === "recording" ? (
        <button
          type="button"
          onClick={() => void cancel()}
          className="grid h-11 w-11 place-items-center rounded-lg border border-line bg-paper text-ink-soft hover:text-err"
          aria-label="Cancel the voice message"
          title="Cancel"
        >
          <XIcon />
        </button>
      ) : null}
      <button
        type="button"
        disabled={disabled}
        aria-label={busy ? "Recording. Let go or tap to send." : label}
        aria-pressed={busy}
        title={busy ? "Let go or tap to send" : `${label}, or tap to start and tap again to send`}
        data-testid="voice-button"
        data-state={state}
        className={`grid h-11 min-w-11 touch-none select-none place-items-center rounded-lg border px-2 transition-colors disabled:opacity-50 ${
          busy ? "border-err bg-err text-white" : "border-line bg-paper text-ink hover:border-ink-faint"
        }`}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (e.button !== 0 || disabled) return;
          e.preventDefault();
          if (busy) {
            // The second tap of tap-to-start.
            void finish();
            return;
          }
          pressedAt.current = Date.now();
          begin();
        }}
        onPointerUp={() => {
          if (!busy || handled.current) return;
          if (releaseAction(Date.now() - pressedAt.current) === "send") void finish();
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          if (busy) void finish();
          else {
            pressedAt.current = 0;
            begin();
          }
        }}
      >
        {state === "recording" ? <span className="font-mono text-xs tabular-nums">{seconds}s</span> : <MicIcon className="h-5 w-5" />}
      </button>
      {problem ? (
        <p role="alert" className="absolute bottom-full right-0 z-10 mb-2 w-64 rounded-lg border border-line bg-card p-2 text-xs text-ink shadow-lg" data-testid="voice-problem">
          {problem}
          <button type="button" onClick={() => setProblem(null)} className="ml-1 underline">
            OK
          </button>
        </p>
      ) : null}
    </div>
  );
}
