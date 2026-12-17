"use client";

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { useToast } from "./toast";
import { Button, Panel } from "./ui";

interface AiAppToken {
  token: string;
  url: string;
  expiresAt: string;
}

/**
 * Connect an AI app (Claude, ChatGPT, an IDE) to your trips over MCP. The token is shown once; it reads what you can
 * read and suggests changes as cards you apply here, and "Disconnect every AI app" ends every token at once.
 */
export function AiApps() {
  const toast = useToast();
  const [app, setApp] = useState("");
  const [made, setMade] = useState<AiAppToken | null>(null);
  const fail = (e: unknown) => toast(e instanceof Error ? e.message : "That didn't work", "error");
  const create = useMutation({
    mutationFn: () => api<AiAppToken>("/me/ai-apps", { method: "POST", body: app.trim() ? { app: app.trim() } : {} }),
    onSuccess: setMade,
    onError: fail,
  });
  const revoke = useMutation({
    mutationFn: () => api<void>("/me/ai-apps", { method: "DELETE" }),
    onSuccess: () => {
      setMade(null);
      toast("Every AI app is disconnected", "ok");
    },
    onError: fail,
  });
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast("Copied", "ok"), fail);
  const config = made ? JSON.stringify({ mcpServers: { gadaboo: { type: "http", url: made.url, headers: { Authorization: `Bearer ${made.token}` } } } }, null, 2) : "";

  return (
    <Panel title="AI apps">
      <div className="space-y-3 text-sm" data-testid="ai-apps">
        <p className="text-ink-soft">
          Use your trips from Claude, ChatGPT or your editor over MCP. An AI app reads what you can read, and the changes it suggests wait as cards
          in the trip&apos;s agent for you to apply. It never changes the plan by itself.
        </p>
        {made ? (
          <div className="space-y-2">
            <p>
              Copy this now: it isn&apos;t shown again. It works until {made.expiresAt.slice(0, 10)}.
            </p>
            <pre className="max-h-48 overflow-auto rounded-lg border border-line bg-paper p-3 text-xs" data-testid="ai-app-config">
              {config}
            </pre>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="primary" onClick={() => copy(config)}>
                Copy the settings
              </Button>
              <Button size="sm" onClick={() => copy(made.token)}>
                Copy the token only
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setMade(null)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
          >
            <label className="flex flex-col gap-1">
              <span className="text-xs text-ink-faint">Which app (shown on its suggestions)</span>
              <input
                value={app}
                onChange={(e) => setApp(e.target.value)}
                maxLength={40}
                placeholder="Claude"
                className="rounded-lg border border-line bg-paper px-3 py-1.5"
              />
            </label>
            <Button type="submit" size="sm" variant="primary" disabled={create.isPending}>
              Connect an AI app
            </Button>
          </form>
        )}
        <Button size="sm" variant="ghost" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
          Disconnect every AI app
        </Button>
      </div>
    </Panel>
  );
}
