import type { GraphBackup } from "../../db/backup";
import { MODEL_TUNING, type Opinion } from "./model";
import type { ReplayPlace } from "./replay";

/**
 * Real trips for the replay evaluation, from a database export (`pnpm db:export`, or the daily backup in Cloud Storage):
 * each trip's members' votes with the time they were cast, must dos from the swipe log, and the places they voted on. The
 * place vectors come separately (an embeddings run, keyed by the catalogue place id an activity carries).
 */

export interface ExportedTrip {
  tripId: string;
  opinions: Opinion[];
  places: ReplayPlace[];
}

const str = (v: unknown) => (v == null ? null : String(v));
const num = (v: unknown) => (typeof v === "number" ? v : v == null || v === "" ? null : Number(v));

export function tripsFromExport(
  backup: GraphBackup,
  vectorOf: (catalogueId: string) => Float32Array | null,
  photoOf: (activityId: string) => Float32Array | null = () => null,
): ExportedTrip[] {
  const byNode = new Map(backup.nodes.map((n) => [n.id, n]));
  const has = (id: number, label: string) => byNode.get(id)?.labels.includes(label) ?? false;
  const tripOf = new Map<number, string>();
  const cityOf = new Map<number, string>();
  const tagsOf = new Map<number, string[]>();
  for (const r of backup.relationships) {
    if (r.type === "FOR" && has(r.start, "Activity") && has(r.end, "Trip")) tripOf.set(r.start, String(byNode.get(r.end)!.props.id));
    if (r.type === "IN" && has(r.start, "Activity") && has(r.end, "City")) cityOf.set(r.start, String(byNode.get(r.end)!.props.code));
    if (r.type === "TAGGED" && has(r.start, "Activity") && has(r.end, "Tag")) tagsOf.set(r.start, [...(tagsOf.get(r.start) ?? []), String(byNode.get(r.end)!.props.name)]);
  }
  const musts = new Set(
    backup.nodes.filter((n) => n.labels.includes("Swipe") && n.props.dir === "must").map((n) => `${n.props.userId}|${n.props.activityId}`),
  );

  const trips = new Map<string, ExportedTrip>();
  const placeAdded = new Set<string>();
  for (const r of backup.relationships) {
    if (r.type !== "VOTED" || !has(r.start, "User") || !has(r.end, "Activity")) continue;
    const value = Math.sign(num(r.props.value) ?? 0);
    const tripId = tripOf.get(r.end);
    if (!value || !tripId) continue;
    const activity = byNode.get(r.end)!;
    const activityId = String(activity.props.id);
    const userId = String(byNode.get(r.start)!.props.id);
    const trip = trips.get(tripId) ?? { tripId, opinions: [], places: [] };
    trips.set(tripId, trip);
    trip.opinions.push({
      userId,
      placeId: activityId,
      value: value > 0 ? 1 : -1,
      weight: value > 0 && musts.has(`${userId}|${activityId}`) ? MODEL_TUNING.mustWeight : 1,
      at: str(r.props.at),
    });
    if (!placeAdded.has(activityId)) {
      placeAdded.add(activityId);
      const p = activity.props;
      trip.places.push({
        id: activityId,
        city: cityOf.get(r.end) ?? "?",
        category: str(p.category),
        tags: tagsOf.get(r.end) ?? [],
        rank: num(p.rank),
        catalogue: p.catalogue === true,
        planned: false,
        vector: vectorOf(str(p.catalogueId) ?? activityId),
        photo: photoOf(activityId),
      });
    }
  }
  return [...trips.values()].sort((a, b) => b.opinions.length - a.opinions.length || a.tripId.localeCompare(b.tripId));
}
