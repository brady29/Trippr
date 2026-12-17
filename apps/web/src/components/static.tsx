import type { ReactNode } from "react";

/**
 * Pieces with no state or handlers, usable from Server Components without sending any JavaScript (ui.tsx, a client
 * module, re-exports them for client components).
 */

export function Tag({ children, tone = "plain" }: { children: ReactNode; tone?: "plain" | "amber" | "dark" | "board" }) {
  const tones = {
    plain: "bg-paper-2 text-ink-soft",
    amber: "bg-mark/25 text-ink",
    dark: "bg-board text-amber",
    /** For use on the dark departure board. */
    board: "border border-amber/40 text-amber",
  };
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${tones[tone]}`}>{children}</span>;
}

export function Panel({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-card p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="hud-eyebrow text-xs font-semibold uppercase tracking-[0.14em] text-ink-soft">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
