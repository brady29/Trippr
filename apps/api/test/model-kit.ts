import type { RoundRequest } from "../src/ai";
import type { ScriptStep } from "../src/ai/scripted";
import type { LookupResult } from "../src/services/inbox/lookup";

/** The text of the member's input in a round request (the prompt the feature wrote). */
export const memberText = (request: RoundRequest) =>
  request.transcript
    .flatMap((t) => (t.role === "member" ? t.parts : []))
    .filter((p): p is string => typeof p === "string")
    .join("\n");

/** The idea or hotel a link lookup request asks about. */
export const lookupTitle = (request: RoundRequest) => /^What to find: the (?:place|hotel) "(.*)"$/m.exec(memberText(request))?.[1] ?? "";

/**
 * A scripted "lookup" responder that answers by title, as the model would after its grounding: the answer as JSON,
 * every seen URL as a page it read, and the Maps places. No entry: an empty answer. An Error: the provider fails.
 */
export function lookupResponder(answers: Map<string, LookupResult | null | Error>) {
  return (request: RoundRequest): ScriptStep => {
    const found = answers.get(lookupTitle(request));
    if (found instanceof Error) return { fail: "unavailable", message: found.message };
    if (!found) return { text: "" };
    const { seenUrls, mapsPlaces, ...answer } = found;
    return { answer, sources: seenUrls.map((url) => ({ kind: "page" as const, url })), places: mapsPlaces ?? [] };
  };
}
