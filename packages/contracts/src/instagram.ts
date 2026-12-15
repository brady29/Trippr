/**
 * The Instagram bot: a member messages Gadaboo's Instagram account once with
 * their link code, then every Reel or post they send it lands in the trip's
 * Inbox, caption included. Instagram has no bots in group chats, so each
 * person links their own account.
 */
export interface InstagramAccountLink {
  /** The Instagram-scoped id Meta gives the person for Gadaboo's account. */
  igsid: string;
  username: string | null;
  name: string | null;
  linkedAt: string;
  /** The Gadaboo member it was linked as. */
  linkedBy: string | null;
}

export interface InstagramStatus {
  /** False until the Instagram account's token and app secret are set on this server. */
  enabled: boolean;
  /** Gadaboo's Instagram account, without the @. */
  username: string | null;
  /** The current member's link code for this trip (editors and owners only). */
  code: string | null;
  /** Opens a direct message with Gadaboo's account in Instagram. */
  dmLink: string | null;
  accounts: InstagramAccountLink[];
}
