import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SharedTripPage, sharedTripMetadata } from "@/components/shared-trip-page";
import { fetchDemoShareSlug } from "@/lib/share-server";

/**
 * The sample trip, for someone new: the demo's listed share, drawn on the server so the trip is on screen in one
 * round trip, with no sign-in and no app code to load first. Where there is no demo share (sharing off), the welcome
 * page signs in to the read-only demo instead.
 */

export async function generateMetadata(): Promise<Metadata> {
  const slug = await fetchDemoShareSlug();
  return slug ? sharedTripMetadata(slug) : {};
}

export default async function SampleTrip() {
  const slug = await fetchDemoShareSlug();
  if (!slug) redirect("/?sample=demo");
  return <SharedTripPage slug={slug} sample />;
}
