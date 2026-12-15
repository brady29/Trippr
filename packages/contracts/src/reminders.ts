import type { Reminder } from "@gadaboo/rules";
import { z } from "zod";

export const reminderSettingsBody = z
  .object({
    /** The trip's linked Telegram chats get the digest (editors). */
    telegram: z.boolean().optional(),
    /** I get the digest by email. */
    email: z.boolean().optional(),
  })
  .refine((b) => b.telegram !== undefined || b.email !== undefined, { message: "Change at least one setting" });
export type ReminderSettingsBody = z.infer<typeof reminderSettingsBody>;

export interface RemindersView {
  today: string;
  /** What today's digest holds; `sent` ones already went out. */
  reminders: (Reminder & { sent: boolean })[];
  telegram: { available: boolean; chats: number; enabled: boolean; canChange: boolean };
  email: { available: boolean; enabled: boolean; address: string | null };
}
