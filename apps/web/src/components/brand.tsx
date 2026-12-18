/** Gadaboo's mark: an orange tab with a flight arc from one stop to the next, as on the app icon. */
export function BrandMark({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={`shrink-0 ${className}`} aria-hidden>
      <rect width="32" height="32" rx="8" fill="var(--color-accent)" />
      <path d="M8 23C11 12 19 9 24 9" fill="none" stroke="var(--color-on-accent)" strokeWidth="2.4" strokeLinecap="round" strokeDasharray="0.1 4.2" />
      <circle cx="8" cy="23" r="3" fill="var(--color-on-accent)" />
      <circle cx="24" cy="9" r="3" fill="none" stroke="var(--color-on-accent)" strokeWidth="2.2" />
    </svg>
  );
}

/** Gadaboo's name set in the title face: the logo on every bar. Folded, just its first letter. */
export function Wordmark({ short = false, className = "" }: { short?: boolean; className?: string }) {
  return <span className={`wordmark ${className}`}>{short ? "G" : "Gadaboo"}</span>;
}
