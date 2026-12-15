import { hasRole, todoBody, todoCheckBody, todoPatchBody, type TodosView, type TodoView } from "@gadaboo/contracts";
import { suggestedTodos } from "@gadaboo/rules";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import type { AuthUser } from "../auth";
import { namesFor } from "../demo";
import { badRequest, forbidden, notFound } from "../errors";
import { newId, nowIso } from "../ids";
import { buildRouteView } from "../services/route-view";

const idParams = z.object({ id: z.string().min(1) });

/**
 * Trip to-dos. Every member can see them and tick their own part of an
 * each-person to-do (their passport, their insurance); editors add, change,
 * assign, delete and tick group to-dos.
 */
export function todoRoutes(app: FastifyInstance, ctx: AppContext) {
  const { repos, guards } = ctx;

  async function guardTodo(user: AuthUser, id: string) {
    const found = await repos.todos.get(id, user.id);
    if (!found || !found.role) throw notFound("To-do");
    return found as typeof found & { role: NonNullable<typeof found.role> };
  }

  /** The current route's facts the suggestions depend on. */
  async function suggestionsFor(tripId: string, existing: TodoView[]): Promise<TodosView["suggestions"]> {
    const routeId = await repos.calendar.currentRouteId(tripId);
    const stored = routeId ? await repos.routes.load(routeId) : null;
    if (!stored) return [];
    const view = buildRouteView(stored, "owner");
    const titles = new Set(existing.map((t) => t.title.toLowerCase()));
    return suggestedTodos({
      countries: [...new Set(view.stops.map((s) => s.country.iso))],
      startDate: view.trip.startDate,
      returnDate: view.checks.returnDate,
      hasFlights: view.stops.some((s) => s.arriveMode === "flight"),
      japanRail: view.stops.filter((s) => s.country.iso === "JP" && (s.arriveMode === "hsr" || s.arriveMode === "train")).length >= 2,
    })
      .filter((s) => !titles.has(s.title.toLowerCase()))
      .map(({ title, scope, due, notes }) => ({ title, scope, due, ...(notes ? { notes } : {}) }));
  }

  async function view(tripId: string, canEdit: boolean): Promise<TodosView> {
    const [members, todos] = await Promise.all([repos.trips.members(tripId), repos.todos.list(tripId)]);
    return {
      tripId,
      members: members.map((m) => ({ id: m.id, name: m.name })),
      todos: todos.sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.createdAt.localeCompare(b.createdAt)),
      canEdit,
      suggestions: canEdit ? await suggestionsFor(tripId, todos) : [],
    };
  }

  app.get("/trips/:id/todos", async (req): Promise<TodosView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const { role } = await guards.trip(user, id, "viewer");
    const todos = await view(id, hasRole(role, "editor") && !user.isDemo);
    return { ...todos, members: namesFor(user, todos.members) };
  });

  app.post("/trips/:id/todos", async (req, reply): Promise<TodoView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "editor");
    const body = ctx.parse(todoBody, req.body);
    if (body.assignee) {
      if (body.scope === "each") throw badRequest("An each-person to-do is for everyone; it can't be assigned");
      const members = await repos.trips.members(id);
      if (!members.some((m) => m.id === body.assignee)) throw badRequest("Assign it to someone on the trip");
    }
    const created = await repos.todos.create(id, {
      id: newId("td"),
      title: body.title,
      notes: body.notes ?? null,
      scope: body.scope,
      due: body.due ?? null,
      assignee: body.assignee ?? null,
      done: false,
      doneBy: "[]",
      doneAt: null,
      completedBy: null,
      createdBy: user.id,
      createdAt: nowIso(),
    });
    if (!created) throw notFound("Trip");
    ctx.notify(id, { kind: "todos" }, user.id);
    reply.status(201);
    return created;
  });

  app.patch("/todos/:id", async (req): Promise<TodoView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const found = await guardTodo(user, id);
    if (!hasRole(found.role, "editor")) throw forbidden("This needs the editor role on the trip");
    const body = ctx.parse(todoPatchBody, req.body);
    const scope = body.scope ?? found.todo.scope;
    // Becoming an each-person to-do drops the old assignee; asking for both at once is refused.
    if (body.assignee && scope === "each") throw badRequest("An each-person to-do is for everyone; it can't be assigned");
    const assignee = scope === "each" ? null : body.assignee === undefined ? found.todo.assignee : body.assignee;
    if (body.assignee) {
      const members = await repos.trips.members(found.tripId);
      if (!members.some((m) => m.id === body.assignee)) throw badRequest("Assign it to someone on the trip");
    }
    const updated = await repos.todos.update(id, {
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
      ...(body.due !== undefined ? { due: body.due ?? null } : {}),
      scope,
      assignee: scope === "each" ? null : (assignee ?? null),
    });
    ctx.notify(found.tripId, { kind: "todos" }, user.id);
    return updated!;
  });

  /** Tick or untick. Group to-dos: editors (or whoever it's assigned to). Each-person to-dos: the caller's own part. */
  app.post("/todos/:id/check", async (req): Promise<TodoView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const found = await guardTodo(user, id);
    if (user.isDemo) throw forbidden("The demo can't tick to-dos");
    const { done } = ctx.parse(todoCheckBody, req.body);
    const t = found.todo;
    let updated: TodoView | null;
    if (t.scope === "each") {
      const doneBy = new Set(t.doneBy);
      if (done) doneBy.add(user.id);
      else doneBy.delete(user.id);
      updated = await repos.todos.update(id, { doneBy: JSON.stringify([...doneBy]) });
    } else {
      if (!hasRole(found.role, "editor") && t.assignee !== user.id) throw forbidden("Only editors, or whoever it's assigned to, can tick this");
      updated = await repos.todos.update(id, { done, doneAt: done ? nowIso() : null, completedBy: done ? user.id : null });
    }
    ctx.notify(found.tripId, { kind: "todos" }, user.id);
    return updated!;
  });

  app.delete("/todos/:id", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const found = await guardTodo(user, id);
    if (!hasRole(found.role, "editor")) throw forbidden("This needs the editor role on the trip");
    await repos.todos.remove(id);
    ctx.notify(found.tripId, { kind: "todos" }, user.id);
    reply.status(204);
  });
}
