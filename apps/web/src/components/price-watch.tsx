"use client";

import { useId, useState } from "react";
import { useAuth } from "@/lib/auth";
import { othersWatching, useChangeWatch, useWatch, watchSummary, type WatchKind } from "@/lib/watch";
import { useToast } from "./toast";
import { Button, Input } from "./ui";

/**
 * Watch a flight's price, or an area's typical stay price: a toggle, and when
 * on, the drop percent and an optional target. Notices go out by the
 * channels the member picked for price drops (Notifications page).
 */
export function PriceWatch({
  kind,
  id,
  unit = "",
  what = "the price",
}: {
  kind: WatchKind;
  id: string;
  /** After a price: "a night" for stays. */
  unit?: string;
  /** What is being watched, for the button's label: "the price", "the typical price". */
  what?: string;
}) {
  const demo = useAuth().me?.isDemo === true;
  const q = useWatch(kind, id);
  const change = useChangeWatch(kind, id);
  const toast = useToast();
  const formId = useId();
  const [editing, setEditing] = useState(false);
  const [threshold, setThreshold] = useState("");
  const [target, setTarget] = useState("");
  const state = q.data;
  if (!state || !state.watchable) return null;
  const mine = state.mine;
  const fail = (e: unknown) => toast(e instanceof Error ? e.message : "That didn't work", "error");
  const others = othersWatching(state.watchers);

  const openEdit = () => {
    setThreshold(String(mine?.thresholdPct ?? state.defaultThresholdPct));
    setTarget(mine?.targetCad != null ? String(mine.targetCad) : "");
    setEditing(true);
  };
  const save = () => {
    const pct = Math.round(Number(threshold));
    const cad = target.trim() === "" ? null : Number(target);
    if (!(pct >= 1 && pct <= 90)) {
      toast("Pick a drop between 1% and 90%.", "error");
      return;
    }
    if (cad != null && !(cad > 0)) {
      toast("A target needs to be more than $0, or left empty.", "error");
      return;
    }
    change.mutate(
      { on: true, body: { thresholdPct: pct, targetCad: cad } },
      {
        onSuccess: () => {
          setEditing(false);
          toast("Watching the price", "ok");
        },
        onError: fail,
      },
    );
  };

  return (
    <div className="space-y-1.5 rounded-md border border-line bg-paper px-2 py-1.5 text-xs" data-testid="price-watch" data-watching={mine ? "yes" : "no"}>
      <div className="flex flex-wrap items-center gap-2">
        {mine ? (
          <>
            <span className="font-semibold text-ok">Watching</span>
            <span className="text-ink-soft" data-testid="price-watch-summary">
              {watchSummary(mine, unit)}
            </span>
          </>
        ) : (
          <span className="text-ink-soft">Get a notice when {what} drops.</span>
        )}
        {demo ? null : (
          <span className="ml-auto flex items-center gap-1.5">
            {mine ? (
              <>
                <button type="button" className="font-medium text-sky hover:underline" onClick={openEdit} aria-expanded={editing} aria-controls={formId}>
                  Change
                </button>
                <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => change.mutate({ on: false }, { onError: fail })}>
                  Stop watching
                </Button>
              </>
            ) : (
              <>
                <button type="button" className="font-medium text-sky hover:underline" onClick={openEdit} aria-expanded={editing} aria-controls={formId}>
                  Set a target
                </button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={change.isPending}
                  onClick={() => change.mutate({ on: true, body: {} }, { onSuccess: () => toast("Watching the price", "ok"), onError: fail })}
                >
                  Watch
                </Button>
              </>
            )}
          </span>
        )}
      </div>
      {editing ? (
        <form
          id={formId}
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <label className="flex flex-col gap-0.5">
            <span className="text-ink-soft">Drop of at least (%)</span>
            <Input className="h-8 w-20" type="number" inputMode="numeric" min={1} max={90} value={threshold} onChange={(e) => setThreshold(e.target.value)} />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="text-ink-soft">Or a price of ($){unit ? `, ${unit}` : ""}</span>
            <Input className="h-8 w-28" type="number" inputMode="decimal" min={1} placeholder="Optional" value={target} onChange={(e) => setTarget(e.target.value)} />
          </label>
          <Button size="sm" variant="primary" type="submit" disabled={change.isPending}>
            {mine ? "Save" : "Watch"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </form>
      ) : null}
      {others ? <p className="text-[11px] text-ink-faint">{others}</p> : null}
    </div>
  );
}
