/**
 * Talking to a platform's embedded player from the page around it, with
 * window messages (no script from the platform is loaded). Used to start a
 * clip that didn't start by itself, and to know whether it is playing.
 */
export type ClipProvider = "youtube" | "tiktok" | "instagram";

/**
 * What the player last said about itself. "starting" is buffering: on its way
 * to playing. "waiting" covers loaded, cued, paused and ended: it will not
 * play until something starts it.
 */
export type ClipState = "playing" | "starting" | "waiting";

/**
 * The embed address the card loads. YouTube only reports its state to a page
 * whose origin it was told, so that is added here, in the browser.
 */
export function playerSrc(provider: ClipProvider, embedUrl: string, pageOrigin: string): string {
  if (provider !== "youtube" || /[?&]origin=/.test(embedUrl)) return embedUrl;
  return `${embedUrl}${embedUrl.includes("?") ? "&" : "?"}origin=${encodeURIComponent(pageOrigin)}`;
}

/** Sent once the player has loaded, so it starts reporting its state. */
export function listenMessages(provider: ClipProvider): unknown[] {
  return provider === "youtube" ? [JSON.stringify({ event: "listening", id: "gadaboo", channel: "widget" })] : [];
}

/**
 * Ask the player to play. Muted by default: the only way a browser lets a clip start without a tap. A clip resumed
 * after a pause keeps whatever sound it had, so that asks without muting.
 */
export function playMessages(provider: ClipProvider, muted = true): unknown[] {
  if (provider === "youtube") {
    const play = JSON.stringify({ event: "command", func: "playVideo", args: [] });
    return muted ? [JSON.stringify({ event: "command", func: "mute", args: [] }), play] : [play];
  }
  if (provider === "tiktok") {
    const play = { type: "play", "x-tiktok-player": true };
    return muted ? [{ type: "mute", "x-tiktok-player": true }, play] : [play];
  }
  return [];
}

export function pauseMessages(provider: ClipProvider): unknown[] {
  if (provider === "youtube") return [JSON.stringify({ event: "command", func: "pauseVideo", args: [] })];
  if (provider === "tiktok") return [{ type: "pause", "x-tiktok-player": true }];
  return [];
}

export function soundMessage(provider: ClipProvider, on: boolean): unknown | null {
  if (provider === "youtube") return JSON.stringify({ event: "command", func: on ? "unMute" : "mute", args: [] });
  if (provider === "tiktok") return { type: on ? "unMute" : "mute", "x-tiktok-player": true };
  return null;
}

const fromCode = (code: unknown): ClipState | null => (typeof code === "number" ? (code === 1 ? "playing" : code === 3 ? "starting" : "waiting") : null);

/**
 * What a message from the player says about playback, or null when it says
 * nothing about it (or isn't from a player at all). Both platforms use 1 for
 * playing and 3 for buffering.
 */
export function readClipState(provider: ClipProvider, data: unknown): ClipState | null {
  if (provider === "youtube") {
    let msg: unknown = data;
    if (typeof data === "string") {
      try {
        msg = JSON.parse(data);
      } catch {
        return null;
      }
    }
    if (!msg || typeof msg !== "object") return null;
    const { event, info } = msg as { event?: unknown; info?: unknown };
    if (event === "onStateChange") return fromCode(info);
    if (event === "onReady") return "waiting";
    if ((event === "infoDelivery" || event === "initialDelivery") && info && typeof info === "object") {
      return fromCode((info as { playerState?: unknown }).playerState);
    }
    return null;
  }
  if (provider === "tiktok") {
    if (!data || typeof data !== "object" || (data as Record<string, unknown>)["x-tiktok-player"] !== true) return null;
    const { type, value } = data as { type?: unknown; value?: unknown };
    if (type === "onStateChange") return fromCode(value);
    if (type === "onPlayerReady") return "waiting";
    return null;
  }
  return null;
}
