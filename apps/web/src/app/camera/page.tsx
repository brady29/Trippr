"use client";

import { CAMERA_UPLOAD, acceptAttribute, type CameraIdentification, type CameraItem, type CameraMode, type CameraResult, type CameraTranslation, type LibraryActivity } from "@gadaboo/contracts";
import { buildItinerary, cameraDefaultMode } from "@gadaboo/rules";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { AlertIcon, CameraIcon } from "@/components/icons";
import { BoardHeader, RequireAuth } from "@/components/shell";
import { useToast } from "@/components/toast";
import { Button, ErrorNote, Select, Spinner } from "@/components/ui";
import { api, upload } from "@/lib/api";
import { appendNote, browserLanguages, cameraForm, cameraHref, dishLine, photoProblem, placeHint } from "@/lib/camera";
import { prepareUploads } from "@/lib/image-resize";
import { currentPosition, isNative, takePhoto, tap } from "@/lib/native";
import { useRoute, useRouteEdit, useTrip, useTrips } from "@/lib/queries";
import { todayPlan } from "@/lib/today";
import { refreshAfter } from "@/lib/query-keys";

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const MODES: { id: CameraMode; label: string; hint: string }[] = [
  { id: "translate", label: "Translate", hint: "A menu, a sign or a label" },
  { id: "whats_this", label: "What's this", hint: "A building, a dish or a view" },
];

function Flags({ item }: { item: CameraItem }) {
  if (!item.flags.length) return null;
  return (
    <ul className="mt-1.5 space-y-1" data-testid="camera-flags">
      {item.flags.map((f) => (
        <li key={f.text} className={`text-xs ${f.kind === "allergy" ? "text-err" : "text-warn"}`}>
          <span className="inline-flex items-center gap-1 font-semibold">
            {f.kind === "allergy" ? <AlertIcon className="h-3.5 w-3.5" /> : null}
            {f.text}
          </span>
          {f.warning ? <span className="block text-ink-soft">{f.warning}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function Translation({ result, onAdd, added, canAdd, stopName }: { result: CameraTranslation; onAdd: (item: CameraItem) => void; added: Set<string>; canAdd: boolean; stopName: string | null }) {
  return (
    <section className="ticket p-4 sm:p-5" aria-label="Translation" data-testid="camera-translation">
      <h2 className="text-sm font-semibold">From {result.language}</h2>
      {result.checkedDiet ? null : (
        <p className="mt-1 text-xs text-ink-soft">
          No diet or allergy flags: add what you don&apos;t eat to your taste on <Link href="/me" className="text-sky hover:underline">your page</Link> to get them.
        </p>
      )}
      {result.items.length ? (
        <ol className="mt-3 divide-y divide-line">
          {result.items.map((item, i) => (
            <li key={`${i}-${item.original}`} className="flex gap-3 py-2.5" data-testid="camera-item">
              <div className="min-w-0 flex-1 text-sm">
                <div className="font-semibold">{item.translated}</div>
                <div className="text-xs text-ink-faint">{item.original}</div>
                {item.note ? <div className="mt-0.5 text-xs text-ink-soft">{item.note}</div> : null}
                <Flags item={item} />
              </div>
              {item.dish && canAdd ? (
                <Button size="sm" variant="ghost" onClick={() => onAdd(item)} disabled={added.has(dishLine(item))} title={stopName ? `Add to the notes for ${stopName}` : undefined}>
                  {added.has(dishLine(item)) ? "Added" : "Add to trip"}
                </Button>
              ) : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-2 text-sm text-ink-soft">I couldn&apos;t find any text in that photo. Try again closer up.</p>
      )}
    </section>
  );
}

function Identification({ result, onAdd, adding, added, canAdd }: { result: CameraIdentification; onAdd: (pin: boolean) => void; adding: boolean; added: boolean; canAdd: boolean }) {
  const [pin, setPin] = useState(false);
  return (
    <section className="ticket space-y-2 p-4 sm:p-5" aria-label="What this is" data-testid="camera-identification">
      <h2 className="text-base font-semibold">{result.name ?? "Not sure"}</h2>
      {result.summary ? <p className="text-sm">{result.summary}</p> : null}
      {result.source ? (
        <a href={result.source.url} target="_blank" rel="noopener noreferrer" className="text-xs text-sky hover:underline" data-testid="camera-source">
          Source: {result.source.title ?? result.source.url}
        </a>
      ) : null}
      {result.name && canAdd ? (
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button size="sm" variant="primary" onClick={() => onAdd(pin)} disabled={adding || added}>
            {added ? "Added as an idea" : adding ? "Adding…" : "Add as idea"}
          </Button>
          <label className="flex items-center gap-1.5 text-xs text-ink-soft">
            <input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} disabled={adding || added} />
            Pin it where I am
          </label>
        </div>
      ) : null}
    </section>
  );
}

function Camera() {
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const qc = useQueryClient();
  const trips = useTrips();
  const tripId = params.get("trip") ?? "";
  const trip = useTrip(tripId);
  const current = trip.data?.routes.find((r) => r.isCurrent) ?? trip.data?.routes[0];
  const route = useRoute(current?.id ?? "");
  const edit = useRouteEdit(current?.id ?? "");
  const plan = useMemo(() => (route.data ? todayPlan(route.data, buildItinerary(route.data.stops), localToday()) : null), [route.data]);
  const stop = plan?.tonight?.stop ?? null;
  const canEdit = route.data?.role === "owner" || route.data?.role === "editor";
  const languages = useMemo(() => browserLanguages(), []);
  const [chosen, setChosen] = useState<CameraMode | null>(null);
  const mode = chosen ?? cameraDefaultMode(stop?.city.countryIso, languages);

  const fileInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [addedDishes, setAddedDishes] = useState<Set<string>>(new Set());
  const [ideaAdded, setIdeaAdded] = useState(false);
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  const read = useMutation({
    mutationFn: async ({ file, as }: { file: File; as: CameraMode }) => {
      const [ready] = await prepareUploads([file]);
      const problem = photoProblem(ready ?? null);
      if (problem) throw new Error(problem);
      return upload<CameraResult>("/camera", cameraForm(ready!, { mode: as, to: languages[0], place: placeHint(stop?.city) }));
    },
    onSuccess: () => void tap(),
  });

  const pick = (file: File | null | undefined) => {
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    setPreview(URL.createObjectURL(file));
    setAddedDishes(new Set());
    setIdeaAdded(false);
    read.mutate({ file, as: mode });
  };

  const shoot = async () => {
    if (isNative()) {
      const photo = await takePhoto();
      if (photo) pick(photo);
      return;
    }
    fileInput.current?.click();
  };

  const addDish = async (item: CameraItem) => {
    if (!stop) return;
    const line = dishLine(item);
    const notes = appendNote(stop.notes, line);
    if (notes === null) return toast(`The notes for ${stop.city.name} are full. Make room on the route first.`, "error");
    try {
      await edit.mutateAsync({ kind: "patchStop", stopId: stop.id, body: { notes } });
      setAddedDishes((s) => new Set(s).add(line));
      toast(`Added to the notes for ${stop.city.name}`, "ok");
    } catch {
      // useRouteEdit has said what went wrong.
    }
  };

  const addIdea = useMutation({
    mutationFn: async ({ result, pin }: { result: CameraIdentification; pin: boolean }) => {
      if (!stop || !result.name) throw new Error("There's no stop today to add it to.");
      // Ask for the location first: the permission prompt belongs to this press.
      const where = pin ? await currentPosition() : null;
      const idea = await api<LibraryActivity>("/activities", {
        method: "POST",
        body: { tripId, cityCode: stop.city.code, title: result.name.slice(0, 120), tags: result.kind === "dish" ? ["food"] : [], ...(result.source ? { url: result.source.url } : {}) },
      });
      if (where) await api(`/activities/${idea.id}/place`, { method: "PATCH", body: where });
      return { pinned: Boolean(where), wanted: pin };
    },
    onSuccess: ({ pinned, wanted }) => {
      setIdeaAdded(true);
      refreshAfter(qc, { kind: "idea", tripId });
      toast(wanted && !pinned ? "Added as an idea. I couldn't tell where you are, so it has no pin yet." : `Added as an idea in ${stop?.city.name ?? "the trip"}`, "ok");
    },
    onError: (e) => toast(e instanceof Error ? e.message : "I couldn't add that", "error"),
  });

  const activeTrips = (trips.data ?? []).filter((t) => !t.archivedAt);
  const result = read.data;

  return (
    <>
      <BoardHeader title="Camera" doc={["Camera", trip.data?.trip.name]} width="max-w-3xl" />
      <main className="mx-auto max-w-3xl space-y-4 px-4 py-5 sm:px-6" data-testid="camera">
        <div className="flex flex-wrap items-end gap-3">
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-paper-2 p-1" role="group" aria-label="What to do with the photo">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={mode === m.id}
                onClick={() => setChosen(m.id)}
                className={`rounded-lg px-3 py-1.5 text-left text-sm ${mode === m.id ? "bg-card font-semibold shadow-sm" : "text-ink-soft hover:text-ink"}`}
                data-testid={`camera-mode-${m.id}`}
              >
                {m.label}
                <span className="block text-[11px] font-normal text-ink-faint">{m.hint}</span>
              </button>
            ))}
          </div>
          {activeTrips.length ? (
            <label className="grid gap-1 text-xs text-ink-soft">
              Trip
              <Select value={tripId} onChange={(e) => router.replace(cameraHref(e.target.value || null))} aria-label="Trip">
                <option value="">No trip</option>
                {activeTrips.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </label>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" onClick={() => void shoot()} disabled={read.isPending} data-testid="camera-shoot">
            <CameraIcon className="h-4 w-4" />
            {read.isPending ? "Reading…" : preview ? "Take another" : "Take a photo"}
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            tabIndex={-1}
            aria-label="Photo"
            data-testid="camera-input"
            onChange={(e) => pick(e.target.files?.[0])}
          />
          <span className="text-xs text-ink-faint">
            {stop ? `Today: ${stop.city.name}. ` : ""}Photos aren&apos;t kept. Up to {CAMERA_UPLOAD.maxBytes / (1024 * 1024)} MB.
          </span>
          {/* For a photo already on the phone: the same input without the camera. */}
          <label className="cursor-pointer text-xs text-sky hover:underline">
            Choose a photo
            <input type="file" accept={acceptAttribute(CAMERA_UPLOAD.accept)} className="sr-only" onChange={(e) => pick(e.target.files?.[0])} />
          </label>
        </div>

        {preview ? (
          <img src={preview} alt="Your photo" className="max-h-80 w-full rounded-xl border border-line object-contain" />
        ) : null}
        {read.isPending ? <Spinner label="Reading the photo" /> : null}
        {read.error ? <ErrorNote error={read.error} /> : null}
        {result?.mode === "translate" ? (
          <Translation result={result} onAdd={(i) => void addDish(i)} added={addedDishes} canAdd={Boolean(stop && canEdit)} stopName={stop?.city.name ?? null} />
        ) : null}
        {result?.mode === "whats_this" ? (
          <Identification result={result} onAdd={(pin) => addIdea.mutate({ result, pin })} adding={addIdea.isPending} added={ideaAdded} canAdd={Boolean(stop && canEdit)} />
        ) : null}
      </main>
    </>
  );
}

export default function CameraPage() {
  return (
    <RequireAuth>
      <Suspense fallback={<Spinner />}>
        <Camera />
      </Suspense>
    </RequireAuth>
  );
}
