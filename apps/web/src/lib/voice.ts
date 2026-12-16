/**
 * Voice and photo input (feature 15): the parts of the mic button and the message forms that don't need a browser.
 */

/** Held this long or more, letting go sends the clip; a shorter press is a tap that starts recording. */
export const HOLD_MS = 400;

/** What letting go of the mic button does after holding it for `heldMs`. */
export function releaseAction(heldMs: number): "send" | "keep" {
  return heldMs >= HOLD_MS ? "send" : "keep";
}

/** The agent question as a form: the words, and a photo or a voice clip. */
export function questionForm(message: string, attachment: { photo?: File | null; clip?: { blob: Blob; name: string } | null }): FormData {
  const form = new FormData();
  if (message.trim()) form.set("message", message.trim());
  if (attachment.clip) form.set("audio", attachment.clip.blob, attachment.clip.name);
  else if (attachment.photo) form.set("photo", attachment.photo, attachment.photo.name);
  return form;
}
