"use client";

import type { GuideView } from "@gadaboo/contracts";
import { shortDate } from "@gadaboo/rules";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { useConfirm } from "@/components/confirm";
import { GuideEditor, PublishingNote } from "@/components/guide-editor";
import { GuideText, PlaceCards, WikivoyageSections } from "@/components/guide-text";
import { guideStatusText } from "@/components/guides";
import { BoardHeader, RequireAuth } from "@/components/shell";
import { Button, ErrorNote, Input, Label, Spinner, Tag } from "@/components/ui";
import { useGuide, useGuideActions, useRouteCities } from "@/lib/guides";

function ReportGuide({ guide }: { guide: GuideView }) {
  const { report } = useGuideActions();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  if (report.isSuccess) return <p className="text-xs text-ink-soft">Reported. Thanks for telling us.</p>;
  if (!open) {
    return (
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)} data-testid="report-guide">
        Report
      </Button>
    );
  }
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim()) report.mutate({ id: guide.id, reason: reason.trim() });
      }}
    >
      <div className="min-w-0 flex-1">
        <Label htmlFor="report-reason">What&apos;s wrong with it?</Label>
        <Input id="report-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="Copied from somewhere, rude, an advert..." />
      </div>
      <Button type="submit" size="sm" variant="danger" disabled={!reason.trim() || report.isPending}>
        Send report
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
        Cancel
      </Button>
    </form>
  );
}

function Guide({ tripId, guideId }: { tripId: string; guideId: string }) {
  const q = useGuide(guideId);
  const router = useRouter();
  const confirm = useConfirm();
  const cities = useRouteCities(tripId);
  const { patch, remove } = useGuideActions();
  const [editing, setEditing] = useState(false);
  if (q.isPending) return <Spinner />;
  if (q.error) {
    return (
      <main className="mx-auto max-w-3xl space-y-3 px-4 py-8 sm:px-6">
        <ErrorNote error={q.error} />
        <Link href={`/trips/${tripId}/guides`} className="text-sm text-sky hover:underline">
          Back to the guides
        </Link>
      </main>
    );
  }
  const g = q.data;
  const status = guideStatusText(g);
  const outInPublic = g.status === "published" && g.visibility === "public" && g.review === "approved";
  return (
    <>
      <BoardHeader
        eyebrow={`Guide · ${g.cityName}`}
        title={g.title}
        doc={[g.title, "Guide"]}
        width="max-w-3xl"
        badges={status ? <Tag tone="board">{status}</Tag> : null}
        actions={
          <>
            {g.canEdit && !editing ? (
              <Button size="sm" variant="board" onClick={() => setEditing(true)}>
                Edit
              </Button>
            ) : null}
            {g.canDelete ? (
              <Button
                size="sm"
                variant="board"
                onClick={async () => {
                  if (await confirm({ title: `Delete "${g.title}"?`, confirmLabel: "Delete", danger: true })) {
                    remove.mutate(g.id, { onSuccess: () => router.replace(`/trips/${tripId}/guides`) });
                  }
                }}
              >
                Delete
              </Button>
            ) : null}
          </>
        }
      />
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-5 sm:px-6">
        <Link href={`/trips/${tripId}/guides?city=${encodeURIComponent(g.cityCode)}`} className="text-sm text-sky hover:underline">
          Guides to {g.cityName}
        </Link>
        {editing ? (
          <section className="ticket p-4 sm:p-5">
            <GuideEditor
              tripId={tripId}
              cities={cities}
              initial={g}
              pending={patch.isPending}
              onSave={(draft) => patch.mutate({ id: g.id, body: draft }, { onSuccess: () => setEditing(false) })}
              onCancel={() => setEditing(false)}
            />
          </section>
        ) : (
          <article className="ticket space-y-4 p-4 sm:p-5" data-testid="guide">
            <p className="text-xs text-ink-soft">
              By {g.author.me ? "you" : g.author.name}
              {g.tripDates ? ` · trip ${shortDate(g.tripDates.start)} to ${shortDate(g.tripDates.end)}` : ""}
            </p>
            {g.author.me && g.visibility === "public" && g.status === "published" && g.review === "pending" ? (
              <p className="rounded-lg bg-mark/20 px-3 py-2 text-xs">Waiting for Gadaboo to review it. Until then only people on this trip can read it.</p>
            ) : null}
            {g.reviewNote && g.review === "rejected" ? (
              <p className="rounded-lg bg-err/10 px-3 py-2 text-xs">Not approved for everyone: {g.reviewNote}. Edit it and publish again to ask for another review.</p>
            ) : null}
            <GuideText markdown={g.bodyMd} places={g.places} />
            <PlaceCards places={g.places} />
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
              {g.author.me && g.status === "draft" ? (
                <div className="space-y-1">
                  <Button size="sm" variant="primary" disabled={patch.isPending} onClick={() => patch.mutate({ id: g.id, body: { status: "published" } })}>
                    Publish {g.visibility === "public" ? "for anyone" : "for the trip"}
                  </Button>
                  {g.visibility === "public" ? <PublishingNote /> : null}
                </div>
              ) : (
                <span />
              )}
              {outInPublic && !g.author.me ? <ReportGuide guide={g} /> : null}
            </div>
          </article>
        )}
        <WikivoyageSections cityCode={g.cityCode} compact />
      </main>
    </>
  );
}

export default function GuidePage() {
  const { tripId, guideId } = useParams<{ tripId: string; guideId: string }>();
  return (
    <RequireAuth>
      <Guide tripId={tripId} guideId={guideId} />
    </RequireAuth>
  );
}
