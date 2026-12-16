"use client";

import type { City } from "@gadaboo/contracts";
import { useId, useState } from "react";
import { useCitySearch } from "@/lib/queries";
import { Input, Label } from "./ui";
import { CityGuideBadge } from "./city-guide";

/**
 * A city search that fills in a code. Enter picks the first match. With `clearOnPick` the box empties after a
 * pick, for adding several cities one after another.
 */
export function CityField({
  id,
  label,
  value,
  onChange,
  placeholder,
  clearOnPick = false,
  hint,
}: {
  id: string;
  label: string;
  value: City | null;
  onChange: (c: City | null) => void;
  placeholder: string;
  clearOnPick?: boolean;
  hint?: string;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const search = useCitySearch(q.trim());
  const matches = q.trim() ? (search.data ?? []) : [];
  const shown = open && !value && matches.length > 0;
  const pick = (c: City) => {
    onChange(c);
    setOpen(false);
    setActive(0);
    if (clearOnPick) setQ("");
  };
  return (
    <div className="relative">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        role="combobox"
        aria-expanded={shown}
        aria-controls={shown ? listId : undefined}
        aria-activedescendant={shown ? `${listId}-${Math.min(active, matches.length - 1)}` : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        value={value ? `${value.name} (${value.code})` : q}
        placeholder={placeholder}
        onChange={(e) => {
          if (value) onChange(null);
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (!matches.length) return;
            e.preventDefault();
            setOpen(true);
            setActive((i) => (e.key === "ArrowDown" ? Math.min(matches.length - 1, i + 1) : Math.max(0, i - 1)));
          } else if (e.key === "Enter" && shown) {
            e.preventDefault();
            pick(matches[Math.min(active, matches.length - 1)]!);
          } else if (e.key === "Escape") setOpen(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      {hint ? <p className="mt-1 text-xs text-ink-faint">{hint}</p> : null}
      {open && !value && q.trim() && search.data && !search.data.length ? (
        <p className="absolute z-20 mt-1 w-full rounded-lg border border-line bg-card px-3 py-2 text-sm text-ink-soft shadow-lg">No city called &ldquo;{q.trim()}&rdquo; yet.</p>
      ) : null}
      {shown ? (
        <ul role="listbox" id={listId} className="absolute z-20 mt-1 max-h-60 w-full overflow-auto rounded-lg border border-line bg-card py-1 shadow-lg">
          {matches.map((c, i) => (
            <li key={c.code}>
              <button
                type="button"
                role="option"
                id={`${listId}-${i}`}
                aria-selected={i === active}
                tabIndex={-1}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-paper ${i === active ? "bg-paper" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(c)}
              >
                <span className="w-10 font-mono text-xs font-semibold">{c.code}</span>
                <span className="flex-1">{c.name}</span>
                <CityGuideBadge guide={c.guide} />
                <span className="text-xs text-ink-faint">{c.countryName}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
