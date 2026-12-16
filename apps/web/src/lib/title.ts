"use client";

import { useEffect } from "react";

/**
 * The words in the browser tab: "Main route · Sample trip · Gadaboo". Every screen is drawn in the browser, so the
 * server can only ever say "Gadaboo"; without this, each tab, bookmark and history entry reads the same, and a
 * screen reader announces nothing new when the page changes.
 */
export function pageTitle(...parts: (string | null | undefined | false)[]): string {
  const said = parts.filter((p): p is string => Boolean(p && p.trim()));
  return [...said, "Gadaboo"].join(" · ");
}

export function usePageTitle(...parts: (string | null | undefined | false)[]) {
  const title = pageTitle(...parts);
  useEffect(() => {
    const apply = () => {
      if (document.title !== title) document.title = title;
    };
    apply();
    // Belt and braces: if anything rewrites the <title> (a re-render of the page's head), put ours back for as
    // long as this screen is the one showing.
    const element = document.querySelector("title");
    if (!element) return;
    const watch = new MutationObserver(apply);
    watch.observe(element, { childList: true, characterData: true, subtree: true });
    return () => watch.disconnect();
  }, [title]);
}
