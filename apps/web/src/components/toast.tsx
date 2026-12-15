"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { XIcon } from "./icons";

type Tone = "info" | "error" | "ok";
type Toast = { id: number; text: string; tone: Tone };

/**
 * How long a message stays. Something that went wrong stays nearly twice as long as a "saved": it is the one
 * that must not be missed, and it used to leave after five seconds like the rest, read or not.
 */
const LIFE_MS: Record<Tone, number> = { info: 5000, ok: 5000, error: 9000 };

const ToastContext = createContext<(text: string, tone?: Tone) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const remove = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (text: string, tone: Tone = "info") => {
      const id = Date.now() + Math.random();
      setToasts((t) => [...t.slice(-2), { id, text, tone }]);
      setTimeout(() => remove(id), LIFE_MS[tone]);
    },
    [remove],
  );
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.tone === "error" ? "alert" : "status"}
            data-testid="toast"
            className={`stage-dialog pointer-events-auto flex max-w-md items-start gap-2 rounded-lg py-2.5 pl-4 pr-2 text-sm shadow-lg ${
              t.tone === "error" ? "bg-err text-on-err" : t.tone === "ok" ? "bg-ok text-on-ok" : "bg-board text-amber-soft"
            }`}
          >
            <span className="min-w-0 flex-1">{t.text}</span>
            {/* It can be put away at once, by mouse or keyboard, instead of sitting over the page until its time is up. */}
            <button type="button" onClick={() => remove(t.id)} aria-label="Dismiss this message" className="tap -my-1.5 grid h-8 w-8 shrink-0 place-items-center rounded-md opacity-80 hover:opacity-100">
              <XIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
