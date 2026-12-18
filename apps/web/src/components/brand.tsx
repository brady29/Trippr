/** Gadaboo's name set in the title face: the logo on every bar. Folded, just its first letter. */
export function Wordmark({ short = false, className = "" }: { short?: boolean; className?: string }) {
  return <span className={`wordmark ${className}`}>{short ? "G" : "Gadaboo"}</span>;
}
