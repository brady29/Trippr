import type { StopActivity } from "@gadaboo/contracts";

export interface LikedIdea {
  id: string;
  title: string;
  /** Yes votes minus no votes; always above zero here. */
  score: number;
  yes: number;
  no: number;
}

/**
 * The ideas the group said yes to in a stop's city that aren't planned there yet, best liked first: what Gadaboo
 * Taste suggests for the stop. An idea counts when more people said yes than no. One on a fixed date (a match, a
 * festival) is left out when the stop isn't there on that date.
 */
export function likedIdeas(activities: readonly StopActivity[], stop: { arrive: string; depart: string }, max = 3): { top: LikedIdea[]; more: number } {
  const fits = (a: StopActivity) => {
    const when = a.when;
    if (!when) return true;
    if ("on" in when) return when.on >= stop.arrive && when.on <= stop.depart;
    if ("from" in when) return when.from <= stop.depart && when.to >= stop.arrive;
    return true;
  };
  const liked = activities
    .filter((a) => !a.planned && a.votes > 0 && fits(a))
    .map((a) => ({ id: a.id, title: a.title, score: a.votes, yes: a.ups ?? Math.max(0, a.votes), no: a.downs ?? 0 }))
    .sort((a, b) => b.score - a.score || b.yes - a.yes || a.title.localeCompare(b.title));
  return { top: liked.slice(0, max), more: Math.max(0, liked.length - max) };
}
