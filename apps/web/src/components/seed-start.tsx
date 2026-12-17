"use client";

import { acceptAttribute, MB, type SeedResult } from "@gadaboo/contracts";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import { readSeed, saveSeed, seedBodyFor, type SeedSource } from "@/lib/seed";
import { useStartGuest } from "./guest";
import { Button, ButtonLink } from "./ui";

/** What /seed reads: one photo or PDF of up to 10 MB. */
const SEED_FILE = { accept: ["jpeg", "png", "webp", "heic", "pdf"] as const, maxBytes: 10 * MB };

/**
 * Start a trip from a link or a screenshot (spec feature 5): a TikTok, an Instagram post, a screenshot of a list or a
 * PDF itinerary. Gadaboo reads it, then the new-trip wizard opens with the cities and places filled in. Someone who
 * isn't signed in starts as a guest first.
 */

/** On the landing page, next to "Plan a trip". */
export function StartFromLinkButton({ className = "" }: { className?: string }) {
  const { config } = useAuth();
  if (!config?.guests || config.seed === false) return null;
  return (
    <ButtonLink href="/start" className={`w-full ${className}`} data-testid="start-from-link">
      Start from a link or a screenshot
    </ButtonLink>
  );
}

/** A seed with something to start from goes to the wizard; one without says why and stays here. */
export const seedUsable = (seed: SeedResult) => seed.cities.length > 0 || seed.places.length > 0;

export function SeedStartForm({ initial, onCancel, onRead }: { initial?: SeedSource; onCancel?: () => void; onRead?: () => void }) {
  const router = useRouter();
  const { status, me } = useAuth();
  const guest = useStartGuest();
  const [text, setText] = useState(() => [initial?.url, initial?.text].filter(Boolean).join("\n"));
  const [file, setFile] = useState<File | null>(initial?.file ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const empty = !file && !seedBodyFor({ text });

  async function go() {
    setError(null);
    setNote(null);
    if (file && file.size > SEED_FILE.maxBytes) return setError(`${file.name} is too big. Files can be up to 10 MB.`);
    if (me?.isDemo) return setError("The demo is read-only. Sign out from the menu and sign in to start a trip.");
    setBusy(true);
    try {
      if (status !== "signedIn") {
        if (!guest.ready) throw new Error("Sign in first to start a trip.");
        await guest.start();
      }
      const seed = await readSeed({ text, file });
      if (!seedUsable(seed)) {
        setNote(seed.message ?? "No places or cities found in that.");
        return;
      }
      saveSeed(seed);
      onRead?.();
      router.push("/?seed=1");
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-3"
      aria-label="Start from a link or a screenshot"
      onSubmit={(e) => {
        e.preventDefault();
        if (!empty && !busy) void go();
      }}
    >
      <label htmlFor="seed-text" className="block text-xs font-medium uppercase tracking-wide text-ink-soft">
        A link, or the caption
      </label>
      <textarea
        id="seed-text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        maxLength={4000}
        placeholder="Paste a TikTok, Instagram or YouTube link, a blog post, or a list like “10 things to eat in Seoul”."
        className="w-full rounded-xl border border-line bg-card px-3 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-ink-soft focus:outline-none"
        data-testid="seed-text"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" onClick={() => picker.current?.click()} disabled={busy} data-testid="seed-file-button">
          {file ? "Choose another" : "Add a screenshot or PDF"}
        </Button>
        {file ? (
          <span className="inline-flex min-w-0 items-center gap-1 text-sm">
            <span className="truncate" data-testid="seed-file-name">
              {file.name}
            </span>
            <button type="button" className="grid h-6 w-6 place-items-center rounded-full text-ink-soft hover:bg-paper-2 hover:text-ink" aria-label={`Remove ${file.name}`} onClick={() => setFile(null)}>
              ×
            </button>
          </span>
        ) : null}
        <input
          ref={picker}
          type="file"
          accept={acceptAttribute(SEED_FILE.accept)}
          className="sr-only"
          tabIndex={-1}
          aria-label="Choose a screenshot or PDF"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setNote(null);
            e.target.value = "";
          }}
        />
      </div>
      {note ? (
        <p role="status" className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-sm" data-testid="seed-note">
          {note}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-err">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={busy || empty || status === "loading"} data-testid="seed-submit">
          {busy ? "Reading it…" : "Start planning"}
        </Button>
        {onCancel ? (
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-ink-faint">
        Gadaboo picks out the cities and places, then you check the trip before it&apos;s planned. Up to 10 places become ideas.
        {status !== "signedIn" ? " No account needed." : ""}
      </p>
    </form>
  );
}
