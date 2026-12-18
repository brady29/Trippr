"use client";

import { normalUsername, usernameProblem, type Me, type UsernameCheck } from "@gadaboo/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { InboxIcon } from "./icons";
import { useEffect, useState } from "react";
import { useToast } from "@/components/toast";
import { Button, Input, Label } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";

/** The value after the person stops typing for a moment, so the availability check isn't asked on every key. */
function useSettled<T>(value: T, ms = 350): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * Choosing (or changing) a username, which is also the person's email address: name@domain. Says as they type
 * whether it can be had.
 */
export function UsernameForm({ domain, onDone }: { domain: string; onDone?: () => void }) {
  const { me, updateMe } = useAuth();
  const toast = useToast();
  const [draft, setDraft] = useState(me?.username ?? "");
  const name = normalUsername(draft);
  const settled = useSettled(name);
  const local = name ? usernameProblem(name) : null;
  const unchanged = name === (me?.username ?? "");
  const check = useQuery({
    queryKey: ["username", settled],
    queryFn: () => api<UsernameCheck>(`/usernames/${encodeURIComponent(settled)}`),
    enabled: Boolean(settled) && !usernameProblem(settled) && settled !== me?.username,
    staleTime: 10_000,
  });
  const save = useMutation({
    mutationFn: () => api<Me>("/me", { method: "PATCH", body: { username: name } }),
    onSuccess: (user) => {
      updateMe(user);
      toast(`Your address is ${user.inboxAddress ?? `${user.username}@${domain}`}`, "ok");
      onDone?.();
    },
    onError: (e) => toast(e instanceof Error ? e.message : "That didn't work", "error"),
  });
  const taken = check.data && check.data.username === name && !check.data.available ? check.data.problem : null;
  const problem = local ?? taken;
  const ready = Boolean(name) && !problem && !unchanged && (check.data?.username === name ? check.data.available : false);

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate();
      }}
    >
      <Label htmlFor="username">Username</Label>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <Input
            id="username"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="yourname"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={40}
            aria-invalid={Boolean(problem)}
            aria-describedby="username-help"
            data-testid="username-input"
          />
          <span className="shrink-0 font-mono text-sm text-ink-soft">@{domain}</span>
        </div>
        <Button type="submit" variant="primary" disabled={!ready || save.isPending}>
          {save.isPending ? "Saving…" : me?.username ? "Change" : "Get my address"}
        </Button>
      </div>
      <p id="username-help" className={`text-xs ${problem ? "text-err" : "text-ink-soft"}`} aria-live="polite">
        {problem ??
          (unchanged && me?.username
            ? "This is your username now."
            : name && check.data?.username === name && check.data.available
              ? `${name}@${domain} is yours if you want it.`
              : "Letters and numbers, with dots, dashes or underscores between them.")}
      </p>
      {me?.username && !unchanged ? <p className="text-xs text-warn">Changing it retires {me.username}@{domain}: mail sent there after this is lost.</p> : null}
    </form>
  );
}

/** On the trips page: asks someone without a username to choose one, so they get their own address. */
export function UsernamePrompt({ layout = "row" }: { layout?: "row" | "card" }) {
  const { me, config } = useAuth();
  if (!config?.inboxDomain || !me || me.username || me.isDemo) return null;
  if (layout === "card") {
    return (
      <div className="home-card home-card-lift flex flex-col overflow-hidden" data-testid="username-prompt">
        <div className="home-dots relative grid h-36 shrink-0 place-items-center rounded-t-[19px] bg-sky/10 text-sky" aria-hidden>
          <span className="absolute left-4 top-3 font-mono text-[10px] uppercase tracking-[0.25em] text-ink-faint">Set up · email</span>
          <span className="grid h-16 w-16 place-items-center rounded-2xl border border-sky/30 bg-card shadow-[var(--lift)]">
            <InboxIcon width={30} height={30} />
          </span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col border-t-2 border-dashed border-line px-4 pb-4 pt-4">
          <p className="text-lg font-semibold leading-snug">Get your own Gadaboo email address</p>
          <p className="mt-1.5 text-sm text-ink-soft">
            Forward booking emails to <span className="font-mono text-[13px]">
              yourname@<wbr />
              {config.inboxDomain}
            </span> and I&apos;ll file them under the right trip.
          </p>
          <Link href="/inbox" className="mt-auto inline-flex items-center gap-1.5 self-start pt-3 text-sm font-semibold text-sky underline-offset-2 hover:underline">
            Pick a username <span aria-hidden>→</span>
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-card p-4" data-testid="username-prompt">
      <div className="min-w-0 flex-1">
        <p className="font-semibold">Get your own Gadaboo email address</p>
        <p className="text-sm text-ink-soft">
          Pick a username and forward booking emails to <span className="font-mono">yourname@{config.inboxDomain}</span>. I&apos;ll add them to the right trip.
        </p>
      </div>
      <Link href="/inbox" className="text-sm font-semibold text-sky hover:underline">
        Pick a username
      </Link>
    </div>
  );
}
