"use client";

import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { GuideEditor } from "@/components/guide-editor";
import { BoardHeader, RequireAuth } from "@/components/shell";
import { Spinner } from "@/components/ui";
import { guideHref, useGuideActions, useRouteCities } from "@/lib/guides";
import { useTrip } from "@/lib/queries";

function NewGuide({ tripId }: { tripId: string }) {
  const params = useSearchParams();
  const router = useRouter();
  const trip = useTrip(tripId);
  const cities = useRouteCities(tripId);
  const { create } = useGuideActions();
  const city = params.get("city") ?? "";
  // Wait for the route's cities, so the city picker starts on the right one.
  const ready = trip.data && (cities.length || !trip.data.routes.some((r) => r.isCurrent));
  return (
    <>
      <BoardHeader eyebrow={`${trip.data?.trip.name ?? "Trip"} · guides`} title="New guide" doc={["New guide", trip.data?.trip.name]} width="max-w-3xl" />
      <main className="mx-auto max-w-3xl px-4 py-5 sm:px-6">
        <section className="ticket p-4 sm:p-5">
          {ready ? (
            <GuideEditor
              tripId={tripId}
              cities={cities}
              initial={{ title: "", cityCode: city || cities[0]?.code || "", bodyMd: "", visibility: "trip", status: "draft" }}
              pending={create.isPending}
              onSave={(draft) => create.mutate({ tripId, body: draft }, { onSuccess: (g) => router.replace(guideHref(tripId, g.id)) })}
              onCancel={() => router.back()}
            />
          ) : (
            <Spinner />
          )}
        </section>
      </main>
    </>
  );
}

export default function NewGuidePage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <Suspense fallback={<Spinner />}>
        <NewGuide tripId={tripId} />
      </Suspense>
    </RequireAuth>
  );
}
