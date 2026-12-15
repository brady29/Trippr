import { hasRole, reminderSettingsBody, type RemindersView } from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { forbidden } from "../errors";
import { tripReminders } from "../services/reminders/service";

const idParams = z.object({ id: z.string().min(1) });
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Where the daily digest goes and what today's would say. The Telegram
 * switch is the trip's (editors); email is each member's own choice.
 */
export function reminderRoutes(app: FastifyInstance, ctx: AppContext) {
  const { repos, guards, config } = ctx;
  const emailAvailable = Boolean(config.POSTMARK_SERVER_TOKEN && config.REMINDERS_FROM_EMAIL);
  const botOn = Boolean(config.TELEGRAM_BOT_TOKEN && config.TELEGRAM_WEBHOOK_SECRET);

  async function view(tripId: string, userId: string, role: Parameters<typeof hasRole>[0]): Promise<RemindersView> {
    const found = await tripReminders({ repos, flights: ctx.flights, telegram: null, mailer: null, publicWebUrl: config.PUBLIC_WEB_URL }, tripId, today());
    const me = found?.settings.members.find((m) => m.id === userId);
    const chats = botOn ? await repos.telegram.list(tripId) : [];
    return {
      today: today(),
      reminders: (found?.reminders ?? []).map((r) => ({ ...r, sent: found!.sentKeys.has(r.key) })),
      telegram: { available: botOn, chats: chats.length, enabled: found?.settings.telegram ?? true, canChange: hasRole(role, "editor") },
      email: { available: emailAvailable, enabled: me?.digestEmail ?? false, address: me?.email ?? null },
    };
  }

  app.get("/trips/:id/reminders", async (req): Promise<RemindersView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const { role } = await guards.trip(user, id, "viewer");
    return view(id, user.id, role);
  });

  app.put("/trips/:id/reminders", async (req): Promise<RemindersView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const { role } = await guards.trip(user, id, "viewer");
    const body = ctx.parse(reminderSettingsBody, req.body);
    if (body.telegram !== undefined) {
      if (!hasRole(role, "editor")) throw forbidden("Only editors can change the group chat's reminders");
      await repos.reminders.setTelegram(id, body.telegram);
    }
    if (body.email !== undefined) await repos.reminders.setEmail(id, user.id, body.email);
    return view(id, user.id, role);
  });
}
