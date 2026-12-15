"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useDialogFocus } from "@/lib/focus";
import { Button } from "./ui";

/** A yes-or-no question before something that deletes, replaces or can't be undone. */
export interface Ask {
  /** The question, as a short heading: `Delete "Day trip to Nara"?` */
  title: string;
  /** What happens if they go ahead. */
  body?: ReactNode;
  /** The button that goes ahead, named for what it does: "Delete", "Make a new link". */
  confirmLabel: string;
  /** Deleting or anything else that can't be taken back: the button is red and Cancel has the focus. */
  danger?: boolean;
}

type Asking = Ask & { settle: (yes: boolean) => void };

const ConfirmContext = createContext<(ask: Ask) => Promise<boolean>>(async () => false);

/**
 * The app's own "are you sure?", in place of the browser's. The browser's box is unstyled, names the site's address
 * rather than the thing being deleted, can be switched off for good by a stray tick ("don't show again"), and offers
 * only OK and Cancel; this one looks like the rest of the app and its button says what it will do.
 *
 *   const confirm = useConfirm();
 *   if (await confirm({ title: `Delete "${name}"?`, confirmLabel: "Delete", danger: true })) remove.mutate();
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [asking, setAsking] = useState<Asking | null>(null);
  const open = useRef<Asking | null>(null);
  const confirm = useCallback(
    (ask: Ask) =>
      new Promise<boolean>((resolve) => {
        // One question at a time: a second one answers the first with "no".
        open.current?.settle(false);
        const next = { ...ask, settle: resolve };
        open.current = next;
        setAsking(next);
      }),
    [],
  );
  const answer = useCallback((yes: boolean) => {
    open.current?.settle(yes);
    open.current = null;
    setAsking(null);
  }, []);
  // Leaving the screen with the question still open is a "no".
  useEffect(() => () => open.current?.settle(false), []);
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {asking ? <ConfirmDialog ask={asking} onAnswer={answer} /> : null}
    </ConfirmContext.Provider>
  );
}

export const useConfirm = () => useContext(ConfirmContext);

function ConfirmDialog({ ask, onAnswer }: { ask: Ask; onAnswer: (yes: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const go = useRef<HTMLButtonElement>(null);
  // Something that can't be undone starts on Cancel, so a stray Enter does no harm.
  useDialogFocus(box, () => onAnswer(false), ask.danger ? cancel : go);
  return (
    // Above the drawers (z-50) and the toasts (z-60): the question is asked from inside a drawer as often as not.
    <div
      ref={box}
      className="fixed inset-0 z-[70] grid place-items-center p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
      aria-describedby={ask.body ? "confirm-body" : undefined}
      data-testid="confirm"
    >
      <div className="stage-backdrop absolute inset-0 bg-board/50" aria-hidden onClick={() => onAnswer(false)} />
      <div className="stage-dialog relative w-full max-w-md space-y-3 rounded-2xl border border-line bg-card p-5 shadow-2xl">
        <h2 id="confirm-title" className="text-base font-semibold">
          {ask.title}
        </h2>
        {ask.body ? (
          <div id="confirm-body" className="space-y-2 text-sm text-ink-soft">
            {ask.body}
          </div>
        ) : null}
        {/* On a phone the two answers split the bottom row edge to edge: big targets where the thumb already is. */}
        <div className="grid grid-cols-2 gap-2 pt-1 sm:flex sm:justify-end">
          <Button ref={cancel} variant="ghost" className="h-11 sm:h-10" onClick={() => onAnswer(false)}>
            Cancel
          </Button>
          <Button ref={go} variant={ask.danger ? "danger" : "primary"} className="h-11 sm:h-10" onClick={() => onAnswer(true)} data-testid="confirm-yes">
            {ask.confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
