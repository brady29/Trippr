"use client";

import type { StayStatus, StopView } from "@gadaboo/contracts";

export const STATUS_LABEL: Record<StayStatus, string> = { shortlist: "Shortlisted", chosen: "Chosen", booked: "Booked" };
export const STATUS_STYLE: Record<StayStatus, string> = {
  shortlist: "border border-dashed border-ink-faint text-ink-soft",
  chosen: "bg-sky/15 text-sky",
  booked: "bg-ok/15 text-ok",
};

/** One line on the stop card: the chosen or booked hotel, or how many are shortlisted. */
export function StaySummary({ stop, onOpen }: { stop: StopView; onOpen: () => void }) {
  const stays = stop.stays ?? [];
  const picked = stays.find((s) => s.status === "booked") ?? stays.find((s) => s.status === "chosen");
  const shortlisted = stays.filter((s) => s.status === "shortlist").length;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="stay-summary">
      <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-faint">Stay</span>
      {picked ? (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-2 py-0.5">
          <span className="font-medium">{picked.hotel.name}</span>
          <span className="text-ink-faint">· {picked.hotel.areaName}</span>
          {picked.perPersonCadPerNight != null ? <span className="font-mono">· ${picked.perPersonCadPerNight} pp/night</span> : null}
          <span className={`rounded-full px-1.5 py-px text-[10px] font-semibold uppercase ${STATUS_STYLE[picked.status]}`}>{STATUS_LABEL[picked.status]}</span>
        </span>
      ) : (
        <span className="text-ink-faint">{shortlisted ? `${shortlisted} shortlisted` : "Not picked yet"}</span>
      )}
      <button onClick={onOpen} className="font-medium text-sky hover:underline">
        Where to stay
      </button>
    </div>
  );
}
