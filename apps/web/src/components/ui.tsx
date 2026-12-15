"use client";

import type { CheckLevel } from "@trippr/rules";
import Link from "next/link";
import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { AlertIcon, CheckIcon, InfoIcon } from "./icons";

type ButtonLook = {
  /** `board` is for buttons that sit on the dark departure board. */
  variant?: "primary" | "secondary" | "ghost" | "danger" | "board";
  size?: "sm" | "md";
};
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & ButtonLook;

// Neon Transit buttons: the primary is the one lit fill and glows in its own rose; the rest are outlined
// panels whose edge lights cyan on hover. Every one steps on hover and presses on click.
const BUTTON_VARIANTS = {
  primary: "btn-neon bg-accent text-on-accent hover:bg-accent-hover border border-accent hover:border-accent-hover",
  secondary: "bg-card text-ink border border-line hover:border-glow hover:text-ink hover:shadow-[0_0_16px_-8px_var(--color-glow)]",
  ghost: "text-ink-soft hover:text-ink hover:bg-paper-2 border border-transparent",
  danger: "bg-card text-err border border-line hover:border-err hover:shadow-[0_0_16px_-8px_var(--color-err)]",
  board: "bg-board-2 text-amber-soft border border-board-3 hover:text-amber hover:border-amber/50 hover:shadow-[0_0_16px_-8px_var(--color-amber)]",
};
const BUTTON_SIZES = { sm: "h-8 px-2.5 text-xs gap-1.5", md: "h-10 px-3.5 text-sm gap-2" };

/** The look of a button, for anything that should match one (a link that goes somewhere, say). */
export const buttonClass = ({ variant = "secondary", size = "md" }: ButtonLook = {}, className = "") =>
  `inline-flex shrink-0 items-center justify-center rounded-md font-display font-semibold tracking-[0.02em] transition-[color,background-color,border-color,box-shadow,transform,translate] duration-150 not-disabled:active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZES[size]} ${className}`;

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", className = "", type = "button", ...props },
  ref,
) {
  return <button ref={ref} type={type} className={buttonClass({ variant, size }, className)} {...props} />;
});

/**
 * A link that looks like a button, for going to another page. One element, so it takes one Tab stop and reads as
 * a link (a button inside a link takes two, and is invalid HTML).
 */
export function ButtonLink({
  href,
  variant,
  size,
  className = "",
  children,
  ...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & ButtonLook & { href: string }) {
  return (
    <Link href={href} className={buttonClass({ variant, size }, className)} {...rest}>
      {children}
    </Link>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className = "", ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      className={`h-10 w-full min-w-0 rounded-md border border-line bg-card px-3 text-sm text-ink placeholder:text-ink-faint focus:border-glow focus:shadow-[0_0_0_1px_var(--color-glow),0_0_16px_-6px_var(--color-glow)] focus:outline-none ${className}`}
      {...props}
    />
  );
});

export function Select({ className = "", ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={`h-10 min-w-0 rounded-md border border-line bg-card px-2.5 text-sm text-ink focus:border-glow focus:shadow-[0_0_0_1px_var(--color-glow),0_0_16px_-6px_var(--color-glow)] focus:outline-none ${className}`}
      {...props}
    />
  );
}

export function Label({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="mb-1 block font-display text-xs font-semibold uppercase tracking-[0.12em] text-ink-soft">
      {children}
    </label>
  );
}

export function Tag({ children, tone = "plain" }: { children: ReactNode; tone?: "plain" | "amber" | "dark" | "board" }) {
  const tones = {
    plain: "bg-paper-2 text-ink-soft",
    amber: "bg-mark/25 text-ink",
    dark: "bg-board text-amber shadow-[inset_0_0_0_1px_rgb(122_247_255/0.25)]",
    /** For use on the dark departure board. */
    board: "border border-amber/40 text-amber",
  };
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
}

const LEVEL_STYLE: Record<CheckLevel, { cls: string; label: string }> = {
  ok: { cls: "text-ok bg-ok/10", label: "All checks pass" },
  info: { cls: "text-info bg-info/10", label: "Info" },
  warn: { cls: "text-warn bg-warn/10", label: "Needs a look" },
  error: { cls: "text-err bg-err/10", label: "Problem" },
};

export function LevelIcon({ level, className = "" }: { level: CheckLevel; className?: string }) {
  const Icon = level === "ok" ? CheckIcon : level === "info" ? InfoIcon : AlertIcon;
  return <Icon className={`${LEVEL_STYLE[level].cls.split(" ")[0]} ${className}`} />;
}

export function ChecksBadge({ level }: { level: CheckLevel }) {
  const style = LEVEL_STYLE[level];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${style.cls}`}>
      <LevelIcon level={level} className="h-3.5 w-3.5" />
      {style.label}
    </span>
  );
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" className="flex items-center gap-2 text-sm text-ink-soft">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-line border-t-glow" />
      {label}
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  // A trip that isn't there (or isn't yours) is a dead end without a way back.
  const missing = error instanceof Error && "status" in error && (error as { status: number }).status === 404;
  return (
    <div role="alert" className="rounded-lg border border-err/30 bg-err/5 px-4 py-3 text-sm text-err">
      {error instanceof Error ? error.message : "Something went wrong"}
      {missing ? (
        <>
          {" "}
          <a href="/" className="font-medium text-ink underline underline-offset-2">
            Back to my trips
          </a>
        </>
      ) : null}
    </div>
  );
}

export interface MenuAction {
  label: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

/** A "⋯" button (or a labelled one) that opens a short list of actions under it. */
export function ActionMenu({
  label,
  actions,
  text,
  onBoard = false,
}: {
  label: string;
  actions: MenuAction[];
  /** Show a labelled button instead of "⋯". */
  text?: string;
  /** The button sits on the dark departure board. */
  onBoard?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const items = () => [...(wrap.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    const trigger = () => wrap.current?.querySelector<HTMLButtonElement>("[aria-haspopup]");
    // Opened from the keyboard or not, the first action takes focus so arrows and Enter work straight away.
    items()[0]?.focus();
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger()?.focus();
        return;
      }
      if (e.key === "Tab") return setOpen(false);
      const list = items();
      if (!list.length || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const at = list.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : e.key === "ArrowDown" ? (at + 1) % list.length : (at - 1 + list.length) % list.length;
      list[next]?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  if (actions.length === 0) return null;
  return (
    <div ref={wrap} className="relative">
      {text ? (
        <Button size="sm" variant={onBoard ? "board" : "secondary"} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {text}
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden>
            <path d="m6 9 6 6 6-6" />
          </svg>
        </Button>
      ) : (
        <button
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="tap grid h-9 w-9 place-items-center rounded-lg text-ink-soft hover:bg-paper-2 hover:text-ink"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <circle cx="5" cy="12" r="1.8" />
            <circle cx="12" cy="12" r="1.8" />
            <circle cx="19" cy="12" r="1.8" />
          </svg>
        </button>
      )}
      {open ? (
        <div role="menu" aria-label={label} className="grow-in absolute right-0 top-full z-30 mt-1 w-48 rounded-lg border border-line bg-card p-1 shadow-[0_18px_40px_-16px_rgb(0_0_0/0.7),0_0_0_1px_color-mix(in_srgb,var(--color-glow)_18%,transparent)]">
          {actions.map((a) => (
            <button
              key={a.label}
              role="menuitem"
              disabled={a.disabled}
              onClick={() => {
                setOpen(false);
                a.onSelect();
              }}
              className={`block w-full rounded-lg px-3 py-2.5 text-left text-sm disabled:opacity-50 sm:py-2 ${a.danger ? "text-err hover:bg-err/10 focus-visible:bg-err/10" : "hover:bg-paper-2 focus-visible:bg-paper-2"}`}
            >
              {a.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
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
