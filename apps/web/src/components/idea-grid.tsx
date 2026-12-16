"use client";

import type { LibraryActivity } from "@gadaboo/contracts";
import { useEffect, useState } from "react";
import { defaultLibraryView } from "@/lib/photo";
import { useVote } from "@/lib/queries";
import { ThumbDownIcon, ThumbUpIcon } from "./icons";
import { IdeaPhoto } from "./photo";
import { Tag } from "./ui";

const VIEW_KEY = "trippr.libraryView";

/** The library's grid or list, remembered on this device. A phone starts on the grid. */
export function useLibraryView(): ["grid" | "list", (view: "grid" | "list") => void] {
  const [view, setView] = useState<"grid" | "list">("list");
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(VIEW_KEY);
    } catch {
      // Private mode: no saved choice.
    }
    const narrow = typeof window.matchMedia === "function" && window.matchMedia("(max-width: 639px)").matches;
    setView(defaultLibraryView(saved, narrow));
  }, []);
  const choose = (next: "grid" | "list") => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Not saved; the choice still holds on this page.
    }
  };
  return [view, choose];
}

/** "Grid" and "List" as one control. */
export function ViewToggle({ view, onChange }: { view: "grid" | "list"; onChange: (view: "grid" | "list") => void }) {
  return (
    <div className="inline-flex rounded-full border border-line bg-card p-0.5 text-xs" role="group" aria-label="Show ideas as">
      {(["grid", "list"] as const).map((v) => (
        <button
          key={v}
          onClick={() => onChange(v)}
          aria-pressed={view === v}
          className={`rounded-full px-2.5 py-1 font-medium ${view === v ? "bg-board text-amber" : "text-ink-soft hover:text-ink"}`}
          data-testid={`view-${v}`}
        >
          {v === "grid" ? "Grid" : "List"}
        </button>
      ))}
    </div>
  );
}

/** One idea as a photo card: a 4:3 photo, its city, title, tags and the group's votes. */
export function IdeaCard({ tripId, activity }: { tripId: string; activity: LibraryActivity }) {
  const vote = useVote();
  const cast = (value: -1 | 1) => vote.mutate({ activityId: activity.id, value: activity.myVote === value ? 0 : value });
  return (
    <li className="ticket flex min-w-0 flex-col overflow-hidden" data-testid="idea-card" data-activity={activity.id}>
      <div className="overflow-hidden rounded-t-[13px]">
        <IdeaPhoto tripId={tripId} activity={activity} aspect="4/3" alt="" sizes="(min-width: 1024px) 240px, (min-width: 640px) 33vw, 50vw">
          <span className="absolute left-1.5 top-1.5 rounded bg-board/85 px-1 py-0.5 font-mono text-[10px] font-semibold text-amber">{activity.cityCode}</span>
        </IdeaPhoto>
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-2.5">
        <h3 className="line-clamp-2 text-sm font-semibold leading-snug">{activity.title}</h3>
        {activity.tags.length ? (
          <div className="flex flex-wrap gap-1">
            {activity.tags.slice(0, 2).map((t) => (
              <Tag key={t}>{t}</Tag>
            ))}
          </div>
        ) : null}
        <div className="mt-auto flex items-center gap-1 pt-1">
          <button
            onClick={() => cast(1)}
            aria-pressed={activity.myVote === 1}
            aria-label={`Yes to ${activity.title}`}
            className={`tap flex items-center gap-1 rounded-full px-2 py-1 text-xs ${activity.myVote === 1 ? "bg-ok/15 text-ok" : "text-ink-soft hover:bg-paper-2"}`}
          >
            <ThumbUpIcon /> {activity.ups ?? Math.max(0, activity.votes)}
          </button>
          <button
            onClick={() => cast(-1)}
            aria-pressed={activity.myVote === -1}
            aria-label={`No to ${activity.title}`}
            className={`tap flex items-center gap-1 rounded-full px-2 py-1 text-xs ${activity.myVote === -1 ? "bg-err/10 text-err" : "text-ink-soft hover:bg-paper-2"}`}
          >
            <ThumbDownIcon /> {activity.downs ?? 0}
          </button>
          {activity.plannedIn.length ? <span className="ml-auto text-[11px] font-medium text-ok">Planned</span> : null}
        </div>
      </div>
    </li>
  );
}
