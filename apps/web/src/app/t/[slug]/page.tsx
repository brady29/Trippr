import type { Metadata } from "next";
import { SharedTripPage, sharedTripMetadata } from "@/components/shared-trip-page";

/**
 * A shared trip (docs/mindtrip-features-spec.md, feature 13): a read-only page anyone can open without signing in,
 * drawn on the server so link previews work. Built only from the API's public share view.
 */

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return sharedTripMetadata((await params).slug);
}

export default async function SharedTrip({ params }: Props) {
  return <SharedTripPage slug={(await params).slug} />;
}
