"use client";

import type { CopyShareBody, CopyShareResult, ShareSettingsBody, ShareState, ShareStatus } from "@gadaboo/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";
import { keys } from "./queries";

const shareKey = (routeId: string) => ["route-share", routeId] as const;

/** A route's public link (feature 13): the link, its settings and counts, and whether I can change it. */
export function useRouteShare(routeId: string, enabled = true) {
  const ready = useAuth().status === "signedIn";
  return useQuery({
    queryKey: shareKey(routeId),
    queryFn: () => api<ShareState>(`/routes/${routeId}/share`),
    enabled: ready && enabled && Boolean(routeId),
  });
}

/** Make the public link, or change whether it shows names or is listed in the gallery. */
export function useSaveShare(routeId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ShareSettingsBody) => api<ShareStatus>(`/routes/${routeId}/share`, { method: "POST", body }),
    onSuccess: (share) => qc.setQueryData<ShareState>(shareKey(routeId), (was) => (was ? { ...was, share } : was)),
  });
}

/** Revoke the link: the page then says the trip isn't shared any more. */
export function useRevokeShare(routeId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>(`/routes/${routeId}/share`, { method: "DELETE" }),
    onSuccess: () => qc.setQueryData<ShareState>(shareKey(routeId), (was) => (was ? { ...was, share: null } : was)),
  });
}

/** Copy a shared trip into a new trip of my own. */
export function useCopyShare(slug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CopyShareBody) => api<CopyShareResult>(`/shares/${slug}/copy`, { method: "POST", body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.trips }),
  });
}
