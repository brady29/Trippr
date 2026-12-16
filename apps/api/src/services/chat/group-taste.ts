/**
 * Everyone's taste for @gadaboo in trip chat (features 6 and 7): a few plain lines saying what each member likes
 * ("Sam: street food, night markets. Alex: views, short walks."), so the agent's picks balance the group and say
 * whose taste each one serves. An empty string means nothing is known, and the agent leaves the taste part out.
 *
 * The taste quiz (feature 6) supplies the real helper; until then this knows nothing. Swap `groupTaste` for the
 * quiz's helper where the chat routes are built (routes/chat.ts passes it to the agent).
 */
export type GroupTaste = (tripId: string) => Promise<string>;

export const groupTaste: GroupTaste = async () => "";
