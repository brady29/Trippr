"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { BoardHeader } from "@/components/shell";

type Section = { id: string; title: string; minutes?: string; body: ReactNode };

const K = ({ children }: { children: ReactNode }) => <span className="rounded bg-paper-2 px-1.5 py-0.5 text-[13px] font-medium text-ink">{children}</span>;

/** The first ten minutes with Gadaboo, in the order a new group does them. */
const SECTIONS: Section[] = [
  {
    id: "get-in",
    title: "Get in",
    body: (
      <>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <b>New here</b>: on the welcome page, press <K>Create a free account</K>. Been here before? <K>Sign in</K> is just under it.
          </li>
          <li>
            <b>Just looking</b>: <K>Look around a sample trip first</K> opens a made-up sample trip, read-only, with no account. When you&apos;re ready, press{" "}
            <K>Make my own account</K> on <K>My trips</K>.
          </li>
          <li>
            <b>Joining a friend&apos;s trip</b>: open the invite link they sent you, make an account or sign in on the same page, then press{" "}
            <K>Join as…</K>. You land on their trip. A link to one of the trip&apos;s pages isn&apos;t enough on its own: ask for the invite link.
          </li>
        </ul>
        <p>Every trip you&apos;re on, yours or a friend&apos;s, is then on <K>My trips</K>.</p>
      </>
    ),
  },
  {
    id: "start",
    title: "Start a trip",
    body: (
      <>
        <p>
          On <K>My trips</K>, press <K>Plan a new trip</K> and I&apos;ll ask about the trip in five steps:
        </p>
        <ol className="list-decimal space-y-1 pl-5">
          <li>
            <b>The trip</b>: a name, the start date, the latest you can be home, and where you fly from (for flight estimates).
          </li>
          <li>
            <b>Where</b>: cities you have in mind, or just a country and I&apos;ll choose the cities. Add what you&apos;re into, the pace, and any
            must-dos on fixed dates (a festival, a match, a wedding).
          </li>
          <li>
            <b>Group and budget</b>: slide to the group size; give a budget per person or for the group, or say it&apos;s flexible or you&apos;re
            not sure yet.
          </li>
          <li>
            <b>Comfort</b>: flight cabin, where you sleep, what you eat and what you do. The box underneath shows what a day costs at those
            levels.
          </li>
          <li>
            <b>Review</b>: check it, then <K>Create trip and set it up</K>.
          </li>
        </ol>
        <p>Only the first step is required: press <K>Skip to review</K> whenever you&apos;ve said enough.</p>
      </>
    ),
  },
  {
    id: "setup",
    title: "Let Gadaboo set it up",
    body: (
      <>
        <p>With <K>Let Gadaboo set it up</K> ticked, I read your answers and, in about a minute, put together:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>a route with nights in each city, fitted to your dates, with every must-do on its day;</li>
          <li>neighbourhoods to stay in, chosen for what you&apos;re into;</li>
          <li>ideas in each city for the group to vote on;</li>
          <li>flight estimates there, between cities and home, in your cabin;</li>
          <li>a budget check, and tips when something doesn&apos;t fit.</li>
        </ul>
        <p>
          It&apos;s all a first draft for you to change. <K>Plan again</K> on the setup page drafts a fresh plan on a new route and keeps the old one.
          You&apos;ll always find the plan on the trip&apos;s home page under <K>Set up by</K>.
        </p>
      </>
    ),
  },
  {
    id: "invite",
    title: "Invite the group",
    body: (
      <>
        <p>
          On the trip&apos;s <K>Home</K>, <K>Invite friends</K> makes a link. <b>Editors</b> can change routes and add things; <b>viewers</b> can vote and
          comment. Send the link in your group chat. Everyone sees changes live, and the dot at the bottom of the menu shows who else is looking.
        </p>
      </>
    ),
  },
  {
    id: "route",
    title: "Shape the route",
    body: (
      <>
        <p>
          Open <K>Route</K>. Each stop is a card: drag to reorder, change nights and how you travel. The strip at the top shows the whole trip; drag the
          line between two stops to move a night from one to the other.
        </p>
        <p>
          <b>Checks</b> appear on the card they&apos;re about (visa days, an event you&apos;d miss, a booking off its dates, a ticket left over from an
          older order of stops, getting home late), most with a one-click fix. <K>Add stop</K> suggests where a city fits and what it does to your
          bookings.
        </p>
        <p>
          Want to try another version? <K>New route</K> on the trip home, or duplicate one, then <K>Compare routes</K> side by side.
        </p>
      </>
    ),
  },
  {
    id: "decide",
    title: "Decide what to do together",
    body: (
      <>
        <p>
          <K>Gadaboo Taste</K> is a feed of ideas from the whole trip (pick a city at the top to see only its ideas): scroll through them and vote each one up or down with the arrows on the left, or press the star for <K>Must do</K>. Votes and short comments work everywhere an idea
          appears. <K>Explore</K> → <K>Activities</K> lists every idea with filters (<K>On the route</K> keeps it to the cities you&apos;re going to); tick
          one to plan it on a stop.
        </p>
        <p>
          Seen something on TikTok or Instagram? Share it to the trip&apos;s <K>Inbox</K> (send a Reel to Gadaboo&apos;s Instagram account, forward an email,
          upload a photo, or add the Telegram bot to the group chat) and it becomes an idea in the right city.
        </p>
      </>
    ),
  },
  {
    id: "money",
    title: "Know what it costs",
    body: (
      <>
        <p>
          The <K>What the trip will cost</K> panel on the route estimates the whole trip per person and for the group. Move the sliders (flights, stays,
          food, activities) to see the difference; the owner&apos;s choice is saved for everyone. Set a budget per person and I&apos;ll tell you when you&apos;re
          over and what would bring it back down.
        </p>
        <p>
          Once you&apos;re spending, <K>Bookings</K> → <K>Expenses</K> tracks who paid what in any currency and the fewest payments to settle up.
        </p>
      </>
    ),
  },
  {
    id: "book",
    title: "Book it",
    body: (
      <>
        <p>
          <K>Bookings</K> → <K>To book</K> lists what&apos;s still to book, riskiest first, with search links already filled in with your cities, dates and group
          size. Once you&apos;ve booked, forward the confirmation to the Inbox, or press <K>Did you book it?</K>. Booked tickets and hotels hold their
          dates: if you change nights around them, I&apos;ll suggest a trade that keeps every booking.
        </p>
      </>
    ),
  },
  {
    id: "go",
    title: "On the trip",
    body: (
      <>
        <p>
          On the trip home, <K>More for this trip</K> has <K>To-dos</K> (passports, passes, who still has to do what), the <K>Itinerary</K> (day by day,
          with a calendar feed and a printable copy) and <K>Today</K> (tonight&apos;s hotel, today&apos;s tickets and plans). <K>Save for offline</K>, also
          on the trip home, keeps the itinerary, bookings and expenses on your phone. In <K>Gadaboo agent</K> you can ask me anything about it, and I
          search the web and Google Flights and can suggest changes for you to approve. <K>Day by day</K> on the route opens the same itinerary.
        </p>
        <p>
          When it&apos;s over, an owner can <K>Archive this trip</K> on the trip home. It moves to <K>Archived</K> on My trips with everything kept, and
          can be brought back.
        </p>
      </>
    ),
  },
];

const WORDS: [string, string][] = [
  ["Route", "One version of the trip: stops in order with nights. A trip can have several; one is current."],
  ["Stop", "A city on the route, with its nights, how you get there, where you stay and what you plan."],
  ["Must-do", "Something on a fixed date that the route is built around."],
  ["Home by", "The latest the group can be home. Routes that end later get a check."],
  ["Idea", "A place or activity anyone can vote on. Planned ideas show on the itinerary."],
  ["Check", "A problem I've spotted (visa days, a missed event, a booking off its dates), with ways to fix it."],
];

export default function GuidePage() {
  return (
    <>
      <BoardHeader eyebrow="Help" title="Quick guide" width="max-w-3xl" />
      <main className="mx-auto max-w-3xl space-y-6 px-4 py-6 sm:px-6">
        <section className="rounded-2xl border border-line bg-card p-4 sm:p-5">
          <p className="text-[15px] leading-relaxed">
            I&apos;m Gadaboo, a planner for group trips. You answer a few questions, I draft a route, and your group shapes it together: voting on
            ideas, moving nights around, booking, and keeping track of the money. This page takes about three minutes to read.
          </p>
          <nav aria-label="On this page" className="mt-3 flex flex-wrap gap-1.5">
            {SECTIONS.map((s, i) => (
              <a key={s.id} href={`#${s.id}`} className="rounded-full border border-line px-2.5 py-1 text-xs hover:border-ink-faint">
                {i + 1}. {s.title}
              </a>
            ))}
          </nav>
        </section>

        <ol className="space-y-4">
          {SECTIONS.map((s, i) => (
            <li key={s.id} id={s.id} className="scroll-mt-4 rounded-2xl border border-line bg-card p-4 sm:p-5">
              <h2 className="flex items-center gap-2.5 text-base font-semibold">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-board font-mono text-xs text-amber">{i + 1}</span>
                {s.title}
              </h2>
              <div className="mt-2 space-y-2 text-sm leading-relaxed text-ink-soft [&_b]:text-ink">{s.body}</div>
            </li>
          ))}
        </ol>

        <section className="rounded-2xl border border-line bg-card p-4 sm:p-5" aria-labelledby="words">
          <h2 id="words" className="text-base font-semibold">
            Words you&apos;ll see
          </h2>
          <dl className="mt-2 divide-y divide-line text-sm">
            {WORDS.map(([w, d]) => (
              <div key={w} className="grid gap-1 py-2 sm:grid-cols-[8rem_1fr]">
                <dt className="font-medium">{w}</dt>
                <dd className="text-ink-soft">{d}</dd>
              </div>
            ))}
          </dl>
        </section>

        <p className="text-center text-sm">
          <Link href="/" className="inline-flex h-10 items-center rounded-lg border border-accent bg-accent px-3.5 font-medium text-on-accent hover:bg-accent-hover">
            Go to my trips
          </Link>
        </p>
      </main>
    </>
  );
}
