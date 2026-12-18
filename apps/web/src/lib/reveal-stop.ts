/**
 * Bring one stop's card into view on the route page. In the carousel the card is there but turned away (or not drawn
 * at all), so scrolling to it is not enough: the carousel hears this and turns to that stop first. Anything that
 * jumps to `#stop-<id>` (the map, the line, the globe, the strip) says so here before it scrolls.
 */
export const REVEAL_STOP = "gadaboo:reveal-stop";

export function revealStop(stopId: string) {
  window.dispatchEvent(new CustomEvent<string>(REVEAL_STOP, { detail: stopId }));
}
