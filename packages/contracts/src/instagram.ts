/**
 * The Instagram bot: a member messages Trippr's Instagram account once with
 * their link code, then every Reel or post they send it lands in the trip's
 * Inbox, caption included. Instagram has no bots in group chats, so each
 * person links their own account.
 */
export interface InstagramAccountLink {
  /** The Instagram-scoped id Meta gives the person for Trippr's account. */
  igsid: string;
  username: string | null;
  name: string | null;
  linkedAt: string;
  /** The Trippr member it was linked as. */
  linkedBy: string | null;
}

export interface InstagramStatus {
  /** False until the Instagram account's token and app secret are set on this server. */
  enabled: boolean;
  /** Trippr's Instagram account, without the @. */
  username: string | null;
  /** The current member's link code for this trip (editors and owners only). */
  code: string | null;
  /** Opens a direct message with Trippr's account in Instagram. */
  dmLink: string | null;
  accounts: InstagramAccountLink[];
}
