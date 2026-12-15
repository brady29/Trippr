import type { TodosView, TodoView } from "@gadaboo/contracts";
import { addDays } from "@gadaboo/rules";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRepositories } from "../src/repositories";
import { createFlightPrices } from "../src/services/flights/service";
import { runReminders } from "../src/services/reminders/service";
import type { TelegramApi } from "../src/services/telegram/api";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let editor: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;

beforeAll(async () => {
  h = await startHarness();
  owner = await signIn(h.app, "Todo Owner");
  editor = await signIn(h.app, "Todo Editor");
  viewer = await signIn(h.app, "Todo Viewer");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  for (const [who, role] of [
    [editor, "editor"],
    [viewer, "viewer"],
  ] as const) {
    const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role });
    await who.api.post(`/invites/${invite.body.token}/accept`);
  }
});

afterAll(async () => {
  await h?.close();
});

describe("trip to-dos", () => {
  let insurance: TodoView;
  let pass: TodoView;

  it("starts empty with suggestions for this route", async () => {
    const view = (await owner.api.get<TodosView>(`/trips/${TRIP}/todos`)).body;
    expect(view.todos).toEqual([]);
    expect(view.canEdit).toBe(true);
    expect(view.members.map((m) => m.name)).toEqual(expect.arrayContaining(["Todo Owner", "Todo Editor", "Todo Viewer"]));
    // The seeded route goes through China.
    expect(view.suggestions.map((s) => s.title)).toEqual(expect.arrayContaining(["Travel insurance", "A VPN that works in mainland China"]));
    expect((await viewer.api.get<TodosView>(`/trips/${TRIP}/todos`)).body.suggestions).toEqual([]);
  });

  it("adds group and each-person to-dos, and a suggestion leaves the list once added", async () => {
    const a = await owner.api.post<TodoView>(`/trips/${TRIP}/todos`, { title: "Travel insurance", scope: "each", due: "2027-04-10" });
    expect(a.status).toBe(201);
    insurance = a.body;
    const b = await owner.api.post<TodoView>(`/trips/${TRIP}/todos`, { title: "Book the JR Pass", scope: "group", assignee: editor.id, due: "2027-04-01" });
    expect(b.status).toBe(201);
    pass = b.body;
    expect((await owner.api.post(`/trips/${TRIP}/todos`, { title: "x", scope: "each", assignee: editor.id })).status).toBe(400);
    expect((await owner.api.post(`/trips/${TRIP}/todos`, { title: "x", assignee: "stranger" })).status).toBe(400);
    const view = (await owner.api.get<TodosView>(`/trips/${TRIP}/todos`)).body;
    expect(view.todos.map((t) => t.title)).toEqual(["Book the JR Pass", "Travel insurance"]);
    expect(view.suggestions.map((s) => s.title)).not.toContain("Travel insurance");
  });

  it("lets everyone tick their own part of an each-person to-do, even viewers", async () => {
    const res = await viewer.api.post<TodoView>(`/todos/${insurance.id}/check`, { done: true });
    expect(res.status).toBe(200);
    expect(res.body.doneBy).toEqual([viewer.id]);
    await owner.api.post(`/todos/${insurance.id}/check`, { done: true });
    const un = await viewer.api.post<TodoView>(`/todos/${insurance.id}/check`, { done: false });
    expect(un.body.doneBy).toEqual([owner.id]);
  });

  it("lets editors or the assignee tick a group to-do, and only editors change or delete", async () => {
    expect((await viewer.api.post(`/todos/${pass.id}/check`, { done: true })).status).toBe(403);
    const done = await editor.api.post<TodoView>(`/todos/${pass.id}/check`, { done: true });
    expect(done.body).toMatchObject({ done: true, completedBy: editor.id });
    expect((await viewer.api.patch(`/todos/${pass.id}`, { title: "x" })).status).toBe(403);
    const renamed = await owner.api.patch<TodoView>(`/todos/${pass.id}`, { title: "Buy the JR Pass", due: null });
    expect(renamed.body).toMatchObject({ title: "Buy the JR Pass", due: null, assignee: editor.id });
    expect((await viewer.api.del(`/todos/${pass.id}`)).status).toBe(403);
    // Becoming an each-person to-do drops the assignee.
    const each = await owner.api.patch<TodoView>(`/todos/${pass.id}`, { scope: "each" });
    expect(each.status).toBe(200);
    expect(each.body).toMatchObject({ scope: "each", assignee: null });
    const stranger = await signIn(h.app, "Todo Stranger");
    expect((await stranger.api.get(`/trips/${TRIP}/todos`)).status).toBe(404);
    expect((await stranger.api.post(`/todos/${pass.id}/check`, { done: true })).status).toBe(404);
    expect((await client(h.app).get(`/trips/${TRIP}/todos`)).status).toBe(401);
    expect((await owner.api.del(`/todos/${pass.id}`)).status).toBe(204);
  });

  it("reminds the group who still has to do a to-do as it comes due", async () => {
    const sent: string[] = [];
    const repos = createRepositories(h.db);
    await repos.telegram.link("-2002", TRIP, owner.id, "Todo chat", "group");
    const telegram = { sendMessage: async (_chat: string, text: string) => void sent.push(text) } as unknown as TelegramApi;
    await runReminders(
      { repos, flights: createFlightPrices({ config: h.config, repos }), telegram, mailer: null, publicWebUrl: "https://gadaboo.example" },
      { today: addDays("2027-04-10", -1), log: { info: () => {}, warn: () => {} } },
    );
    const text = sent.at(-1)!;
    expect(text).toContain("Due tomorrow: Travel insurance");
    expect(text).toMatch(/Still to do: .*Todo Editor/);
    expect(text).not.toMatch(/Still to do: .*Todo Owner/);
  });
});
