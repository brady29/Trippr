/** Sends one email. Postmark in production; tests pass a fake. */
export interface Mailer {
  send(message: { to: string; subject: string; text: string; html: string }): Promise<void>;
}

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The digest's plain text as simple HTML: the first line as a heading, bullets as a list, a trailing URL as a link. */
export function digestHtml(text: string): string {
  const lines = text.split("\n");
  const [title, ...rest] = lines;
  const out: string[] = [`<h2 style="font-family:system-ui,sans-serif">${escape(title ?? "")}</h2>`, "<ul style=\"font-family:system-ui,sans-serif\">"];
  let open = false;
  for (const line of rest) {
    if (line.startsWith("• ")) {
      if (open) out.push("</li>");
      out.push(`<li><strong>${escape(line.slice(2))}</strong>`);
      open = true;
    } else if (line.startsWith("  ") && open) {
      out.push(`<br>${escape(line.trim())}`);
    } else if (/^https?:\/\//.test(line)) {
      if (open) out.push("</li>");
      open = false;
      out.push(`</ul><p style="font-family:system-ui,sans-serif"><a href="${escape(line)}">Open the trip in Gadaboo</a></p><ul>`);
    }
  }
  if (open) out.push("</li>");
  out.push("</ul>");
  return out.join("");
}

export function createPostmarkMailer(options: { token: string; from: string; base?: string; fetch?: typeof fetch }): Mailer {
  const doFetch = options.fetch ?? fetch;
  const base = (options.base ?? "https://api.postmarkapp.com").replace(/\/$/, "");
  return {
    async send({ to, subject, text, html }) {
      const res = await doFetch(`${base}/email`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json", "x-postmark-server-token": options.token },
        body: JSON.stringify({ From: options.from, To: to, Subject: subject, TextBody: text, HtmlBody: html, MessageStream: "outbound" }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Postmark answered ${res.status}`);
    },
  };
}
