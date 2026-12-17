"use client";

import type { AdminGuideItem } from "@gadaboo/contracts";
import { shortDate } from "@gadaboo/rules";
import { useState } from "react";
import { GuideText, PlaceCards } from "@/components/guide-text";
import { BoardHeader, BoardStat, RequireAuth } from "@/components/shell";
import { Button, ErrorNote, Input, Spinner, Tag } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { useAdminGuides, useGuideActions } from "@/lib/guides";

function ReviewItem({ guide }: { guide: AdminGuideItem }) {
  const { review } = useGuideActions();
  const [note, setNote] = useState("");
  return (
    <li className="ticket space-y-3 p-4" data-testid="review-item">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold">{guide.title}</h3>
          <p className="text-xs text-ink-soft">
            {guide.cityName} · by {guide.author.name}
            {guide.tripName ? ` · ${guide.tripName}` : ""} · updated {shortDate(guide.updatedAt.slice(0, 10))}
          </p>
        </div>
        <Tag tone={guide.review === "approved" ? "amber" : "plain"}>{guide.review === "approved" ? "Public" : guide.review === "rejected" ? "Not approved" : "Waiting"}</Tag>
      </div>
      {guide.reports.length ? (
        <ul className="space-y-1 rounded-lg bg-err/10 px-3 py-2 text-xs">
          {guide.reports.map((r, i) => (
            <li key={i}>
              <span className="font-medium">{r.by}:</span> {r.reason}
            </li>
          ))}
        </ul>
      ) : null}
      <details>
        <summary className="cursor-pointer text-sm text-sky">Read it</summary>
        <div className="mt-2 space-y-3">
          <GuideText markdown={guide.bodyMd} places={guide.places} />
          <PlaceCards places={guide.places} />
        </div>
      </details>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" disabled={review.isPending} onClick={() => review.mutate({ id: guide.id, body: { decision: "approve" } })}>
          {guide.review === "approved" ? "Keep it public" : "Approve"}
        </Button>
        <Input className="h-8 max-w-xs text-xs" aria-label={`Why not, for ${guide.title}`} placeholder="Why not (the author sees this)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        <Button size="sm" variant="danger" disabled={review.isPending} onClick={() => review.mutate({ id: guide.id, body: { decision: "reject", ...(note.trim() ? { note: note.trim() } : {}) } })}>
          {guide.review === "approved" ? "Take it down" : "Turn down"}
        </Button>
      </div>
    </li>
  );
}

function AdminGuides() {
  const q = useAdminGuides();
  const forbidden = q.error instanceof ApiError && q.error.status === 403;
  return (
    <>
      <BoardHeader
        eyebrow="Admin"
        title="Guide review"
        doc="Guide review"
        width="max-w-3xl"
        meta={
          q.data ? (
            <>
              <BoardStat label="Waiting" value={q.data.pending.length} />
              <BoardStat label="Reported" value={q.data.reported.length} />
            </>
          ) : null
        }
      />
      <main className="mx-auto max-w-3xl space-y-6 px-4 py-5 sm:px-6">
        {q.isPending ? <Spinner /> : null}
        {forbidden ? <p className="text-sm text-ink-soft">Only Gadaboo&apos;s admins can see this page.</p> : q.error ? <ErrorNote error={q.error} /> : null}
        {q.data ? (
          <>
            <section aria-label="Reported guides" className="space-y-2">
              <h2 className="text-sm font-semibold">Reported</h2>
              {q.data.reported.length ? (
                <ul className="space-y-3">
                  {q.data.reported.map((g) => (
                    <ReviewItem key={g.id} guide={g} />
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-ink-soft">No reports.</p>
              )}
            </section>
            <section aria-label="Waiting for review" className="space-y-2">
              <h2 className="text-sm font-semibold">Waiting for review</h2>
              {q.data.pending.length ? (
                <ul className="space-y-3">
                  {q.data.pending.map((g) => (
                    <ReviewItem key={g.id} guide={g} />
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-ink-soft">Nothing to review.</p>
              )}
            </section>
          </>
        ) : null}
      </main>
    </>
  );
}

export default function AdminGuidesPage() {
  return (
    <RequireAuth>
      <AdminGuides />
    </RequireAuth>
  );
}
