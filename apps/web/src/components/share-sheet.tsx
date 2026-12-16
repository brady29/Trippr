"use client";

import type { ShareStatus } from "@gadaboo/contracts";
import { useRef } from "react";
import { useDialogFocus } from "@/lib/focus";
import { useRevokeShare, useRouteShare, useSaveShare } from "@/lib/share";
import { copiedTimes } from "@/lib/share-format";
import { useConfirm } from "./confirm";
import { useToast } from "./toast";
import { Button, ErrorNote, Spinner } from "./ui";

/**
 * Share → Public link (feature 13). The owner makes a read-only page of this route that anyone can open and copy
 * into a trip of their own, without bookings, prices paid, notes or anything else private. Others on the trip see the
 * link once it exists.
 */
export function ShareSheet({ routeId, onClose }: { routeId: string; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box, onClose);
  const state = useRouteShare(routeId);
  const save = useSaveShare(routeId);
  const revoke = useRevokeShare(routeId);
  const toast = useToast();
  const confirm = useConfirm();
  const share = state.data?.share ?? null;
  const canManage = state.data?.canManage === true;
  const busy = save.isPending || revoke.isPending;

  const change = (body: { showNames?: boolean; listed?: boolean }, done?: string) =>
    save.mutate(body, {
      onSuccess: () => (done ? toast(done, "ok") : undefined),
      onError: (e) => toast(e instanceof Error ? e.message : "That didn't save", "error"),
    });
  const copy = (url: string) =>
    void navigator.clipboard?.writeText(url).then(
      () => toast("Link copied", "ok"),
      () => toast("I couldn't copy it. Select the link and copy it yourself.", "error"),
    );
  const stop = async () => {
    const yes = await confirm({
      title: "Stop sharing this route?",
      body: "The link will say the trip isn't shared any more. Trips people already copied stay theirs.",
      confirmLabel: "Stop sharing",
      danger: true,
    });
    if (yes)
      revoke.mutate(undefined, {
        onSuccess: () => toast("The link is off", "ok"),
        onError: (e) => toast(e instanceof Error ? e.message : "That didn't work", "error"),
      });
  };

  return (
    <div ref={box} className="fixed inset-0 z-50 grid place-items-center p-4" role="dialog" aria-modal="true" aria-labelledby="share-title" data-testid="share-sheet">
      <div className="stage-backdrop absolute inset-0 bg-board/50" aria-hidden onClick={onClose} />
      <div className="stage-dialog relative w-full max-w-md space-y-4 rounded-2xl border border-line bg-card p-5 text-sm shadow-2xl">
        <div className="flex items-center gap-2">
          <h2 id="share-title" className="text-base font-semibold">
            Public link
          </h2>
          <button className="ml-auto text-xs text-ink-soft hover:underline" onClick={onClose}>
            Close
          </button>
        </div>

        {state.isPending ? (
          <Spinner />
        ) : state.error ? (
          <ErrorNote error={state.error} />
        ) : state.data?.enabled === false ? (
          <p className="text-ink-soft">Sharing trips isn&apos;t turned on here yet.</p>
        ) : share ? (
          <Shared share={share} canManage={canManage} busy={busy} onCopy={copy} onChange={change} onStop={() => void stop()} />
        ) : canManage ? (
          <div className="space-y-3">
            <p className="text-ink-soft">
              Anyone with the link can see this route: the stops, nights, planned activities and a rough cost. They can copy it into a trip of their
              own. Bookings, prices you paid, notes, expenses and chat stay private.
            </p>
            <Button variant="primary" disabled={busy} onClick={() => change({}, "Link made")} data-testid="share-make">
              {save.isPending ? "Making the link…" : "Make a public link"}
            </Button>
          </div>
        ) : (
          <p className="text-ink-soft">This route isn&apos;t shared. Only the trip&apos;s owner can make a public link.</p>
        )}
      </div>
    </div>
  );
}

function Shared({
  share,
  canManage,
  busy,
  onCopy,
  onChange,
  onStop,
}: {
  share: ShareStatus;
  canManage: boolean;
  busy: boolean;
  onCopy: (url: string) => void;
  onChange: (body: { showNames?: boolean; listed?: boolean }) => void;
  onStop: () => void;
}) {
  const copied = copiedTimes(share.copies);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded bg-paper-2 px-2 py-1 font-mono text-xs select-all" data-testid="share-url">
          {share.url}
        </code>
        <Button size="sm" onClick={() => onCopy(share.url)}>
          Copy link
        </Button>
      </div>
      <p className="font-mono text-xs text-ink-soft" data-testid="share-counts">
        {share.views === 1 ? "1 view" : `${share.views} views`} · {copied ?? "Not copied yet"}
      </p>
      {canManage ? (
        <>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5" checked={share.showNames} disabled={busy} onChange={(e) => onChange({ showNames: e.target.checked })} />
            <span>
              Show names
              <span className="block text-xs text-ink-faint">First name and initial only, like &quot;Ada L.&quot;</span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5" checked={share.listed} disabled={busy} onChange={(e) => onChange({ listed: e.target.checked })} />
            <span>
              List in the gallery
              <span className="block text-xs text-ink-faint">Shown in popular trips and to search engines. Off: only people with the link.</span>
            </span>
          </label>
          <Button size="sm" variant="danger" disabled={busy} onClick={onStop} data-testid="share-revoke">
            Stop sharing
          </Button>
        </>
      ) : null}
    </div>
  );
}
