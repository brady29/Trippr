"use client";

import type { AssistantProposal, AssistantProposalResult, AssistantThread, ChangeSetUndoResult, ChatMessage, ChatProposalResult } from "@gadaboo/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { api, ApiError } from "./api";
import { proposalChange, withChangeUndone, withProposal } from "./assistant";
import { keys, refreshAfter } from "./query-keys";

/**
 * What a Member can do with the Assistant's Proposals and change sets: apply or dismiss a Proposal, undo a change
 * set. The Assistant panel, trip chat and the History sheet all go through here, so a Stale Proposal, a failed
 * request and what is refreshed afterwards are the same wherever the card is shown. (Live updates skip your own
 * changes, so whoever makes one refreshes what it touched.)
 */

type Cache = Pick<QueryClient, "setQueryData" | "invalidateQueries">;

/**
 * Where a Proposal is shown: in my conversation with the Assistant, or on a card in trip chat. That decides which
 * request applies it and where its new state is kept.
 */
export type ProposalPlace = { in: "assistant"; tripId: string } | { in: "chat"; message: ChatMessage; onMessage: (message: ChatMessage) => void };

/**
 * The Stale Proposal an Apply was turned down with (the Route changed first, or was deleted), or null for any other
 * failure.
 */
export function staleProposal(error: unknown): AssistantProposal | null {
  if (!(error instanceof ApiError) || error.code !== "version_conflict") return null;
  return (error.details as { proposal?: AssistantProposal } | undefined)?.proposal ?? null;
}

const threadIsOutOfDate = (qc: Cache, tripId: string) => void qc.invalidateQueries({ queryKey: keys.assistantThread(tripId) });

/**
 * Applies or dismisses a Proposal and shows its new state where it lives. Answers with the Proposal as it is now:
 * applied, dismissed, failed, or Stale. Stale is an answer, not an error: the card says so and nothing else changed.
 * Any other failure is thrown.
 */
export async function decideProposal(qc: Cache, place: ProposalPlace, proposal: AssistantProposal, action: "apply" | "dismiss"): Promise<AssistantProposal> {
  const tripId = place.in === "chat" ? place.message.tripId : place.tripId;
  const id = encodeURIComponent(proposal.id);
  const inThread = (p: AssistantProposal) => qc.setQueryData<AssistantThread>(keys.assistantThread(tripId), (old) => withProposal(old, p));
  let next: AssistantProposal;
  try {
    if (place.in === "assistant") {
      next = (await api<AssistantProposalResult>(`/trips/${tripId}/assistant/proposals/${id}/${action}`, { method: "POST" })).proposal;
      inThread(next);
    } else {
      const { message } = await api<ChatProposalResult>(`/messages/${place.message.id}/proposals/${id}/${action}`, { method: "POST" });
      place.onMessage(message);
      next = message.proposals.find((p) => p.id === proposal.id) ?? proposal;
    }
  } catch (e) {
    const stale = staleProposal(e);
    if (stale && place.in === "assistant") inThread(stale);
    if (stale && place.in === "chat") place.onMessage({ ...place.message, proposals: place.message.proposals.map((p) => (p.id === stale.id ? stale : p)) });
    // The conversation may hold more than this card got wrong; show what the server has.
    if (place.in === "assistant") threadIsOutOfDate(qc, tripId);
    if (!stale) throw e;
    return stale;
  }
  // Only an applied Proposal wrote to the Trip. Dismissed, Stale and failed ones leave it as it was.
  if (action === "apply" && next.status === "applied") {
    if (place.in === "assistant") {
      refreshAfter(qc, proposalChange(tripId, next));
      // Other open suggestions on that route, or ideas for that city, now show the plan as it is after this one.
      threadIsOutOfDate(qc, tripId);
    } else {
      // Applied from chat it is recorded as a change set. My conversation with the Assistant isn't touched by it.
      refreshAfter(qc, { kind: "changeSet", tripId }, { holds: [keys.assistantThread(tripId)] });
    }
  }
  return next;
}

/**
 * Undoes one change set, marks its card undone in my conversation with the Assistant (when it is there) and
 * refreshes what the change had touched.
 */
export async function undoChangeSet(qc: Cache, tripId: string, changeSetId: string): Promise<ChangeSetUndoResult> {
  let res: ChangeSetUndoResult;
  try {
    res = await api<ChangeSetUndoResult>(`/changesets/${encodeURIComponent(changeSetId)}/undo`, { method: "POST" });
  } catch (e) {
    // Undo is turned down once the route has changed after it: the card on screen is behind.
    threadIsOutOfDate(qc, tripId);
    throw e;
  }
  qc.setQueryData<AssistantThread>(keys.assistantThread(tripId), (old) => withChangeUndone(old, changeSetId, res.changeSet.undoneAt ?? new Date().toISOString()));
  refreshAfter(qc, { kind: "changeSet", tripId });
  return res;
}

/**
 * Busy and error state for a card's buttons. `run` marks which action is under way (so the others wait and the
 * button can say "Applying…"), clears the last error, and keeps a failure to show. It answers whether the action
 * went through.
 */
export function useAction<K extends string = string>() {
  const [busy, setBusy] = useState<K | null>(null);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(async (key: K, action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(key);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setBusy(null);
    }
  }, []);
  return { busy, error, run };
}
