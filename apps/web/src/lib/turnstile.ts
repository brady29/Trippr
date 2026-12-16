/**
 * Cloudflare Turnstile for "Plan a trip" (spec feature 2): proves a person is starting a guest session. It runs
 * without a click for almost everyone; when Cloudflare wants a click, the widget shows at the bottom of the page.
 */

interface TurnstileApi {
  render(el: HTMLElement, options: Record<string, unknown>): string;
  remove(id: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<TurnstileApi> | null = null;

function load(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile didn't load")));
    script.onerror = () => {
      loading = null;
      reject(new Error("The check couldn't load. Check your connection and try again."));
    };
    document.head.append(script);
  });
  return loading;
}

/** A one-use Turnstile token for this site key. */
export async function turnstileToken(siteKey: string): Promise<string> {
  const turnstile = await load();
  const box = document.createElement("div");
  box.className = "fixed bottom-4 left-1/2 z-[90] -translate-x-1/2";
  document.body.append(box);
  let id = "";
  try {
    return await new Promise<string>((resolve, reject) => {
      id = turnstile.render(box, {
        sitekey: siteKey,
        appearance: "interaction-only",
        callback: (token: string) => resolve(token),
        "error-callback": () => reject(new Error("We couldn't check that you're a person. Try again.")),
        "timeout-callback": () => reject(new Error("The check timed out. Try again.")),
      });
    });
  } finally {
    if (id) turnstile.remove(id);
    box.remove();
  }
}
