"use client";

import { useSyncExternalStore } from "react";

/** Whether the page is in its night colours now: pinned to night in the menu, or following a device that is dark. */
export function isNight(): boolean {
  if (typeof document === "undefined") return false;
  const pinned = document.documentElement.dataset.theme;
  if (pinned === "dark" || pinned === "light") return pinned === "dark";
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function subscribe(changed: () => void) {
  const watch = new MutationObserver(changed);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  const device = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  device?.addEventListener("change", changed);
  return () => {
    watch.disconnect();
    device?.removeEventListener("change", changed);
  };
}

/**
 * The same, kept current as the theme is switched in the menu or the device goes dark. CSS follows the theme by
 * itself; this is for what is drawn outside CSS, the maps above all, which were a bright white panel at night.
 */
export const useNight = (): boolean => useSyncExternalStore(subscribe, isNight, () => false);
