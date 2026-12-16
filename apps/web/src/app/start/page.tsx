"use client";

import Link from "next/link";
import { SeedStartForm } from "@/components/seed-start";
import { BoardHeader } from "@/components/shell";

/**
 * Start a trip from a link or a screenshot (spec feature 5). Open to everyone: someone signed out starts as a guest
 * when they press Start planning, then the new-trip wizard opens with what Gadaboo read.
 */
export default function StartPage() {
  return (
    <>
      <BoardHeader eyebrow="New trip" title="Start from a link or a screenshot" doc="Start from a link" width="max-w-2xl" />
      <main className="mx-auto max-w-2xl space-y-4 px-4 py-6 sm:px-6">
        <section className="ticket space-y-3 p-4 sm:p-5">
          <p className="text-sm text-ink-soft">Saw a place on TikTok or Instagram? Paste the link, or add a screenshot of the post or a PDF itinerary. Gadaboo finds the cities and places and sets up a trip around them.</p>
          <SeedStartForm onCancel={() => history.back()} />
        </section>
        <p className="text-center text-sm text-ink-soft">
          Or{" "}
          <Link href="/" className="font-medium underline-offset-2 hover:underline">
            plan a trip from scratch
          </Link>
          .
        </p>
      </main>
    </>
  );
}
