"use client";

import type { TodoBody, TodoPatchBody, TodosView, TodoView } from "@gadaboo/contracts";
import { dueState, isComplete, shortDate, sortTodos } from "@gadaboo/rules";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useState } from "react";
import { BoardHeader, BoardStat, RequireAuth } from "@/components/shell";
import { useToast } from "@/components/toast";
import { Button, ErrorNote, Input, Label, Select, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useTrip } from "@/lib/queries";

const DUE_STYLE: Record<ReturnType<typeof dueState>, string> = {
  overdue: "bg-err/15 text-err",
  today: "bg-warn/15 text-warn",
  soon: "bg-mark/25 text-ink",
  later: "bg-paper-2 text-ink-soft",
  none: "",
};
const localToday = () => new Date().toISOString().slice(0, 10);
const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

function useTodos(tripId: string) {
  const { status, me: who } = useAuth();
  const ready = status === "signedIn";
  const me = who?.id;
  const qc = useQueryClient();
  const toast = useToast();
  const key = ["todos", tripId];
  const query = useQuery({ queryKey: key, queryFn: () => api<TodosView>(`/trips/${tripId}/todos`), enabled: ready });
  const done = () => qc.invalidateQueries({ queryKey: key });
  const onError = (e: unknown) => toast(errorText(e), "error");
  return {
    query,
    add: useMutation({ mutationFn: (body: TodoBody) => api<TodoView>(`/trips/${tripId}/todos`, { method: "POST", body }), onSettled: done, onError }),
    patch: useMutation({ mutationFn: ({ id, body }: { id: string; body: TodoPatchBody }) => api<TodoView>(`/todos/${id}`, { method: "PATCH", body }), onSettled: done, onError }),
    // Ticks show straight away; the answer (or a refetch after an error) settles it.
    check: useMutation({
      mutationFn: ({ id, done: d }: { id: string; done: boolean }) => api<TodoView>(`/todos/${id}/check`, { method: "POST", body: { done: d } }),
      onMutate: async ({ id, done: d }) => {
        await qc.cancelQueries({ queryKey: key });
        qc.setQueryData<TodosView>(key, (old) =>
          old && me
            ? {
                ...old,
                todos: old.todos.map((t) =>
                  t.id !== id
                    ? t
                    : t.scope === "each"
                      ? { ...t, doneBy: d ? [...new Set([...t.doneBy, me])] : t.doneBy.filter((x) => x !== me) }
                      : { ...t, done: d, completedBy: d ? me : null },
                ),
              }
            : old,
        );
      },
      onSettled: done,
      onError,
    }),
    remove: useMutation({ mutationFn: (id: string) => api<void>(`/todos/${id}`, { method: "DELETE" }), onSettled: done, onError }),
  };
}

function TodoRow({ t, view, me, ops }: { t: TodoView; view: TodosView; me: string | undefined; ops: ReturnType<typeof useTodos> }) {
  const members = view.members.map((m) => m.id);
  const complete = isComplete(t, members);
  const name = (id: string | null) => view.members.find((m) => m.id === id)?.name ?? "someone";
  const mineDone = me ? t.doneBy.includes(me) : false;
  const canTick = t.scope === "each" ? Boolean(me) : view.canEdit || t.assignee === me;
  // Held locally from the click until the saved answer arrives, so the box never springs back.
  const [pending, setPending] = useState<boolean | null>(null);
  const saved = t.scope === "each" ? mineDone : t.done;
  const checked = pending ?? saved;
  const due = dueState(t.due, localToday());
  return (
    <li className="flex items-start gap-3 py-2.5" data-testid="todo" data-complete={complete}>
      <input
        type="checkbox"
        className="mt-1 h-4 w-4"
        checked={checked}
        disabled={!canTick || pending !== null}
        onChange={(e) => {
          const next = e.target.checked;
          setPending(next);
          ops.check.mutate({ id: t.id, done: next }, { onSettled: () => setPending(null) });
        }}
        aria-label={t.scope === "each" ? `I've done it: ${t.title}` : `Done: ${t.title}`}
      />
      <div className="min-w-0 flex-1">
        <div className={`text-sm ${complete ? "text-ink-faint line-through" : "font-medium"}`}>{t.title}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-soft">
          {t.due ? <span className={`rounded-full px-2 py-0.5 ${DUE_STYLE[due]}`}>{due === "overdue" ? "Overdue · " : due === "today" ? "Today · " : ""}{shortDate(t.due)}</span> : null}
          {t.scope === "each" ? (
            <span data-testid="todo-progress">
              Everyone · {t.doneBy.length} of {members.length} done
              {t.doneBy.length && t.doneBy.length < members.length ? ` · waiting on ${view.members.filter((m) => !t.doneBy.includes(m.id)).map((m) => m.name).join(", ")}` : ""}
            </span>
          ) : t.assignee ? (
            <span>{t.assignee === me ? "Yours" : name(t.assignee)}</span>
          ) : (
            <span>Anyone</span>
          )}
          {t.scope === "group" && t.done && t.completedBy ? <span>Done by {name(t.completedBy)}</span> : null}
        </div>
        {t.notes ? <p className="mt-1 text-xs text-ink-soft">{t.notes}</p> : null}
      </div>
      {view.canEdit ? (
        <div className="flex shrink-0 items-center gap-1">
          {t.scope === "group" ? (
            <Select
              aria-label={`Who does it: ${t.title}`}
              className="h-8 text-xs"
              value={t.assignee ?? ""}
              onChange={(e) => ops.patch.mutate({ id: t.id, body: { assignee: e.target.value || null } })}
            >
              <option value="">Anyone</option>
              {view.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => ops.remove.mutate(t.id)} aria-label={`Delete ${t.title}`}>
            ✕
          </Button>
        </div>
      ) : null}
    </li>
  );
}

function AddTodo({ ops }: { ops: ReturnType<typeof useTodos> }) {
  const [title, setTitle] = useState("");
  const [scope, setScope] = useState<"group" | "each">("group");
  const [due, setDue] = useState("");
  return (
    // Each box says what it is: the date was a bare "yyyy-mm-dd" on a row of its own, with nothing to say it is
    // the day the to-do is due, or that it can be left empty.
    <form
      className="grid gap-x-2 gap-y-3 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto] sm:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) return;
        ops.add.mutate({ title: title.trim(), scope, ...(due ? { due } : {}) }, { onSuccess: () => (setTitle(""), setDue("")) });
      }}
      data-testid="add-todo"
    >
      <div className="min-w-0">
        <Label htmlFor="todo-title">New to-do</Label>
        <Input id="todo-title" placeholder="Something to sort before we go" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
      </div>
      <div>
        <Label htmlFor="todo-who">Who does it</Label>
        <Select id="todo-who" value={scope} onChange={(e) => setScope(e.target.value as "group" | "each")} className="w-full">
          <option value="group">Once for the group</option>
          <option value="each">Everyone does their own</option>
        </Select>
      </div>
      <div>
        <Label htmlFor="todo-due">Due (optional)</Label>
        <Input id="todo-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
      </div>
      <Button type="submit" variant="primary" disabled={!title.trim() || ops.add.isPending}>
        Add
      </Button>
    </form>
  );
}

function Todos({ tripId }: { tripId: string }) {
  const { me } = useAuth();
  const trip = useTrip(tripId);
  const ops = useTodos(tripId);
  const view = ops.query.data;
  const members = view?.members.map((m) => m.id) ?? [];
  const todos = view ? sortTodos(view.todos, members) : [];
  const open = todos.filter((t) => !isComplete(t, members));
  const mine = me ? open.filter((t) => (t.scope === "each" ? !t.doneBy.includes(me.id) : t.assignee === me.id)) : [];
  return (
    <>
      <BoardHeader
        eyebrow={`${trip.data?.trip.name ?? "Trip"} · before we go`}
        title="To-dos"
        doc={["To-dos", trip.data?.trip.name]}
        width="max-w-3xl"
        meta={
          view ? (
            <>
              <BoardStat label="Open" value={open.length} />
              <BoardStat label="Yours" value={mine.length} />
            </>
          ) : null
        }
      />
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-5 sm:px-6">
        {ops.query.isPending ? <Spinner /> : null}
        {ops.query.error ? <ErrorNote error={ops.query.error} /> : null}
        {view ? (
          <>
            {view.canEdit ? (
              <section className="ticket p-4 sm:p-5" aria-label="Add a to-do">
                <AddTodo ops={ops} />
              </section>
            ) : null}
            <section className="ticket p-4 sm:p-5" aria-label="The list">
              {todos.length ? (
                <ul className="divide-y divide-line">
                  {todos.map((t) => (
                    <TodoRow key={t.id} t={t} view={view} me={me?.id} ops={ops} />
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-ink-soft">Nothing on the list yet.{view.canEdit ? " Add one, or start from the suggestions below." : ""}</p>
              )}
              <p className="mt-3 text-xs text-ink-faint">I&apos;ll put each due date in the daily reminders three days before, the day before and on the day.</p>
            </section>
            {view.suggestions.length ? (
              <section className="ticket p-4 sm:p-5" aria-label="Suggestions" data-testid="todo-suggestions">
                <h2 className="mb-2 text-sm font-semibold">Suggested for this route</h2>
                <ul className="space-y-2">
                  {view.suggestions.map((s) => (
                    <li key={s.title} className="flex items-start gap-3 text-sm">
                      <div className="flex-1">
                        <div>{s.title}</div>
                        <div className="text-xs text-ink-soft">
                          {s.scope === "each" ? "Everyone" : "Once for the group"} · by {shortDate(s.due)}
                          {s.notes ? ` · ${s.notes}` : ""}
                        </div>
                      </div>
                      <Button size="sm" onClick={() => ops.add.mutate({ title: s.title, scope: s.scope, due: s.due, ...(s.notes ? { notes: s.notes } : {}) })} aria-label={`Add ${s.title}`}>
                        Add
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        ) : null}
      </main>
    </>
  );
}

export default function TodosPage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <Todos tripId={tripId} />
    </RequireAuth>
  );
}
