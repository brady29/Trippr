import type { CityGuide } from "@gadaboo/contracts";

const WORDS: Record<CityGuide, { label: string; title: string }> = {
  full: { label: "Full guide", title: "Curated places, areas to stay and prices" },
  basic: { label: "Basic", title: "Ideas from Wikidata only, no curated places or areas yet" },
};

/** "Full guide" or "Basic": how much Gadaboo knows about a city, so people know what to expect. */
export function CityGuideBadge({ guide, className = "" }: { guide?: CityGuide | null; className?: string }) {
  if (!guide) return null;
  const w = WORDS[guide];
  return (
    <span
      className={`shrink-0 rounded-full px-1.5 py-px text-[10px] font-medium ${guide === "full" ? "bg-ok/10 text-ok" : "bg-paper-2 text-ink-faint"} ${className}`}
      title={w.title}
      data-testid="city-guide"
      data-guide={guide}
    >
      {w.label}
    </span>
  );
}
