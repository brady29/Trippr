"use client";

import type { City } from "@trippr/contracts";
import { useState } from "react";
import { useCitySearch } from "@/lib/queries";
import { Input, Label } from "./ui";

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
  const search = useCitySearch(q.trim());
  const matches = q.trim() ? (search.data ?? []) : [];
  const pick = (c: City) => {
    onChange(c);
    setOpen(false);
    if (clearOnPick) setQ("");
  };
  return (
    <div className="relative">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        autoComplete="off"
        value={value ? `${value.name} (${value.code})` : q}
        placeholder={placeholder}
        onChange={(e) => {
          if (value) onChange(null);
          setQ(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && open && !value && matches[0]) {
            e.preventDefault();
            pick(matches[0]);
          } else if (e.key === "Escape") setOpen(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      {hint ? <p className="mt-1 text-xs text-ink-faint">{hint}</p> : null}
      {open && !value && q.trim() && search.data && !search.data.length ? (
        <p className="absolute z-20 mt-1 w-full rounded-lg border border-line bg-card px-3 py-2 text-sm text-ink-soft shadow-lg">No city called &ldquo;{q.trim()}&rdquo; yet.</p>
      ) : null}
      {open && !value && matches.length ? (
        <ul role="listbox" className="absolute z-20 mt-1 max-h-60 w-full overflow-auto rounded-lg border border-line bg-card py-1 shadow-lg">
          {matches.map((c) => (
            <li key={c.code}>
              <button
                type="button"
                role="option"
                aria-selected={false}
                className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-paper"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(c)}
              >
                <span className="w-10 font-mono text-xs font-semibold">{c.code}</span>
                <span className="flex-1">{c.name}</span>
                <span className="text-xs text-ink-faint">{c.countryName}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
