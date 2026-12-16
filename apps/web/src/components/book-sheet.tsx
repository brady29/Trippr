"use client";

import type { BookingOffer, BookingProviderInfo, CheckoutResult } from "@gadaboo/contracts";
import { dayDate } from "@gadaboo/rules";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  bookedLabel,
  bookedRecord,
  checkoutRequest,
  offerPrice,
  readCheckoutMessage,
  useBookingOffers,
  useBookingProvider,
  useBookingRecords,
  useCheckout,
  type BookTarget,
} from "@/lib/booking";
import { useDialogFocus } from "@/lib/focus";
import { useToast } from "./toast";
import { Button, buttonClass, ErrorNote, Spinner } from "./ui";

/** The line every booking step shows: who takes the money. */
export function payWithLine(provider: Pick<BookingProviderInfo, "name">): string {
  return `You pay ${provider.name} on their page, not Gadaboo. Gadaboo never sees your card.`;
}

/**
 * Book an activity or a stop's hotel inside Gadaboo (feature 3, step 2). Shows "Booked" with the reference once a
 * booking is confirmed, else a Book button when the provider has offers and the member can edit. With no provider it
 * shows nothing, and the booking links around it stay as they are.
 */
export function BookControl({ target, people, canBook }: { target: BookTarget; people: number; canBook: boolean }) {
  const provider = useBookingProvider();
  const records = useBookingRecords(target.tripId);
  const booked = bookedRecord(records.data?.records, target.kind === "activity" ? { activityId: target.activityId } : { stopId: target.stopId, hotelId: target.hotelId });
  const offers = useBookingOffers(target, people, canBook && !booked);
  const [open, setOpen] = useState(false);
  if (!provider) return null;
  if (booked) {
    return (
      <span className="inline-flex items-center rounded-full bg-ok/15 px-2 py-0.5 text-[11px] font-semibold text-ok" data-testid="booked-badge">
        {bookedLabel(booked)}
      </span>
    );
  }
  if (!canBook || !offers.data?.offers.length) return null;
  return (
    <>
      <Button size="sm" variant="primary" onClick={() => setOpen(true)} aria-label={`Book ${target.title}`} data-testid="book-button">
        Book
      </Button>
      {open ? <BookSheet target={target} people={people} provider={provider} offers={offers.data.offers} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

type Phase = { step: "offers" } | { step: "paying"; result: CheckoutResult } | { step: "done"; status: "confirmed" | "cancelled"; bookingId: string };

/** The sheet: the offers, then the provider's checkout in a frame (or a new tab when it can't be framed). */
export function BookSheet({
  target,
  people,
  provider,
  offers,
  onClose,
}: {
  target: BookTarget;
  people: number;
  provider: BookingProviderInfo;
  offers: BookingOffer[];
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box, onClose);
  const toast = useToast();
  const checkout = useCheckout(target.tripId);
  const records = useBookingRecords(target.tripId);
  const [phase, setPhase] = useState<Phase>({ step: "offers" });

  // The checkout page tells us when the person confirms or cancels; the booking records say so too (polled while pending).
  const paying = phase.step === "paying" ? phase.result : null;
  useEffect(() => {
    if (!paying) return;
    const origin = new URL(paying.checkout.url).origin;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== origin) return;
      const m = readCheckoutMessage(e.data);
      if (m && m.bookingId === paying.booking.id) setPhase({ step: "done", status: m.status, bookingId: m.bookingId });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [paying]);
  const settled = paying ? records.data?.records.find((r) => r.id === paying.booking.id && (r.status === "confirmed" || r.status === "cancelled")) : undefined;
  useEffect(() => {
    if (settled) setPhase({ step: "done", status: settled.status === "confirmed" ? "confirmed" : "cancelled", bookingId: settled.id });
  }, [settled]);

  const choose = (offer: BookingOffer) =>
    checkout.mutate(checkoutRequest(target, offer.id, people), {
      onSuccess: (result) => setPhase({ step: "paying", result }),
      onError: (e) => toast(e instanceof Error ? e.message : "That didn't work", "error"),
    });

  const done = phase.step === "done" ? records.data?.records.find((r) => r.id === phase.bookingId) : undefined;

  return createPortal(
    <div ref={box} tabIndex={-1} className="fixed inset-0 z-[60] grid place-items-center p-3 focus:outline-none" role="dialog" aria-modal="true" aria-labelledby="book-title" data-testid="book-sheet">
      <div className="stage-backdrop absolute inset-0 bg-board/50" aria-hidden onClick={onClose} />
      <div className="stage-dialog relative flex max-h-[92vh] w-full max-w-lg flex-col rounded-2xl border border-line bg-card text-sm shadow-2xl">
        <div className="flex items-start gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <h2 id="book-title" className="truncate text-base font-semibold">
              Book {target.title}
            </h2>
            <p className="text-xs text-ink-soft">
              From {provider.name} · {people} {people === 1 ? "person" : "people"}
            </p>
          </div>
          <button className="ml-auto text-xs text-ink-soft hover:underline" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {phase.step === "offers" ? (
            <ul className="space-y-2" data-testid="book-offers">
              {offers.map((o) => (
                <li key={o.id} className="flex items-start gap-3 rounded-xl border border-line p-3" data-testid="book-offer">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{o.title}</div>
                    {o.detail ? <div className="text-xs text-ink-soft">{o.detail}</div> : null}
                    <div className="mt-1 text-xs text-ink-soft">
                      {o.date ? (o.endDate ? `${dayDate(o.date)} to ${dayDate(o.endDate)} · ` : `${dayDate(o.date)} · `) : null}
                      {o.cancellation}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span className="font-mono font-semibold">{offerPrice(o.amount, o.currency)}</span>
                    <Button size="sm" variant="primary" disabled={checkout.isPending} onClick={() => choose(o)} aria-label={`Choose ${o.title}`}>
                      Choose
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          {checkout.isPending ? <Spinner label="Opening the checkout" /> : null}
          {checkout.error ? <ErrorNote error={checkout.error} /> : null}

          {phase.step === "paying" && phase.result.checkout.embeddable ? (
            <iframe
              src={phase.result.checkout.url}
              title={`${provider.name} checkout`}
              className="h-[60vh] w-full rounded-lg border border-line bg-white"
              referrerPolicy="no-referrer"
              sandbox="allow-forms allow-scripts allow-same-origin allow-popups allow-top-navigation-by-user-activation"
              data-testid="book-checkout-frame"
            />
          ) : null}
          {phase.step === "paying" && !phase.result.checkout.embeddable ? (
            <div className="space-y-3" data-testid="book-checkout-tab">
              <p>{provider.name} opens its checkout in a new tab. Pay there, then come back. We&apos;ll mark it booked when they confirm.</p>
              <a
                href={phase.result.checkout.url}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonClass({ variant: "primary" })}
              >
                Open the {provider.name} checkout
              </a>
            </div>
          ) : null}

          {phase.step === "done" ? (
            <div className="space-y-2" data-testid="book-done">
              {phase.status === "confirmed" ? (
                <>
                  <p className="text-base font-semibold">Booked</p>
                  {done?.reference ? <p>Reference <span className="font-mono">{done.reference}</span></p> : <p className="text-ink-soft">The reference shows here once {provider.name} sends it.</p>}
                  <p className="text-ink-soft">{provider.name} handles changes, cancellations and refunds for this booking.</p>
                </>
              ) : (
                <>
                  <p className="text-base font-semibold">Not booked</p>
                  <p className="text-ink-soft">Nothing was paid. Pick another offer or close this.</p>
                  <Button size="sm" onClick={() => setPhase({ step: "offers" })}>
                    See the offers again
                  </Button>
                </>
              )}
            </div>
          ) : null}
        </div>

        <p className="border-t border-line px-4 py-2 text-[11px] text-ink-faint" data-testid="book-pay-note">
          {payWithLine(provider)}
        </p>
      </div>
    </div>,
    document.body,
  );
}
