import type {
  ExpenseBody,
  ExpensePatchBody,
  ExpenseView,
  FxRatesView,
  LedgerPerson,
  LedgerView,
  SettlementBody,
} from "@trippr/contracts";
import { formatMoney } from "@trippr/rules";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { ledgerCsv } from "../services/ledger";
import { unchecked } from "./body";

const idParams = z.object({ id: z.string().min(1) });
const guestParams = z.object({ id: z.string().min(1), guestId: z.string().min(1) });

/** Shared expenses over HTTP. The rules live in the trip operations. */
export function expenseRoutes(app: FastifyInstance, ctx: AppContext) {
  const { expenses } = ctx.ops;

  /** The rates the expense form starts from: the Bank of Canada's latest, or the built-in table. */
  app.get("/fx", async (req): Promise<FxRatesView> => {
    ctx.user(req);
    return ctx.fx.current();
  });

  app.get("/trips/:id/expenses", async (req): Promise<LedgerView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return expenses.ledger(user, id);
  });

  app.get("/trips/:id/expenses.csv", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const view = await expenses.ledger(user, id);
    reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="trippr-expenses-${id}.csv"`);
    return ledgerCsv(view, (amount, currency) => formatMoney(amount, currency, { code: false }).replace(/,/g, ""));
  });

  app.post("/trips/:id/expenses", { config: { demoMessage: "The demo can't record expenses" } }, async (req, reply): Promise<ExpenseView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const { expense, created } = await expenses.create(user, id, unchecked<ExpenseBody>(req));
    // A device resending an expense it queued offline gets the saved one back, which isn't a new one.
    if (created) reply.status(201);
    return expense;
  });

  app.patch("/expenses/:id", async (req): Promise<ExpenseView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return expenses.patch(user, id, unchecked<ExpensePatchBody>(req));
  });

  app.delete("/expenses/:id", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await expenses.remove(user, id);
    reply.status(204);
  });

  /** Record a payment back between two people (from "Settle up", or by hand). */
  app.post("/trips/:id/settlements", { config: { demoMessage: "The demo can't record payments" } }, async (req, reply): Promise<ExpenseView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const settlement = await expenses.settle(user, id, unchecked<SettlementBody>(req));
    reply.status(201);
    return settlement;
  });

  /** Change the ledger currency; only before anything is recorded, since every share is stored in it. */
  app.put("/trips/:id/ledger", async (req): Promise<LedgerView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return expenses.setCurrency(user, id, unchecked<{ currency: string }>(req));
  });

  /** Add a traveller who hasn't joined Trippr yet, so expenses can include them now. */
  app.post("/trips/:id/ledger/guests", async (req, reply): Promise<LedgerPerson> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const guest = await expenses.addGuest(user, id, unchecked<{ name: string }>(req));
    reply.status(201);
    return guest;
  });

  app.delete("/trips/:id/ledger/guests/:guestId", async (req, reply) => {
    const user = ctx.user(req);
    const { id, guestId } = ctx.parse(guestParams, req.params);
    await expenses.removeGuest(user, id, guestId);
    reply.status(204);
  });

  /** A guest joined: move everything they paid and owe onto their account, and drop the guest. */
  app.post("/trips/:id/ledger/merge", async (req): Promise<LedgerView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return expenses.mergeGuest(user, id, unchecked<{ guestId: string; userId: string }>(req));
  });
}
