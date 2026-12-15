/**
 * The Telegram Bot API calls Gadaboo makes. The token is only ever in the
 * request URL to Telegram; it is never logged.
 */
export interface TelegramApi {
  sendMessage(chatId: string, text: string, options?: { replyTo?: number }): Promise<void>;
  setWebhook(url: string, secret: string): Promise<void>;
  /** A photo or file someone sent, as bytes (for receipts). Optional so test fakes can leave it out. */
  downloadFile?(fileId: string): Promise<Buffer>;
}

/** Largest photo Gadaboo downloads to read (Telegram's own limit for bots is 20 MB). */
export const MAX_PHOTO_BYTES = 5_000_000;

export function createTelegramApi(token: string, base = "https://api.telegram.org", fetchImpl: typeof fetch = fetch): TelegramApi {
  async function call(method: string, body: Record<string, unknown>) {
    const res = await fetchImpl(`${base.replace(/\/$/, "")}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; description?: string; result?: unknown } | null;
    if (!res.ok || !json?.ok) throw new Error(`Telegram ${method} failed: ${json?.description ?? res.status}`);
    return json.result;
  }
  return {
    sendMessage: async (chatId, text, options = {}) => {
      await call("sendMessage", {
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
        ...(options.replyTo ? { reply_parameters: { message_id: options.replyTo, allow_sending_without_reply: true } } : {}),
      });
    },
    setWebhook: async (url, secret) => {
      await call("setWebhook", { url, secret_token: secret, allowed_updates: ["message"], drop_pending_updates: false });
    },
    async downloadFile(fileId) {
      const file = (await call("getFile", { file_id: fileId })) as { file_path?: string; file_size?: number } | undefined;
      if (!file?.file_path) throw new Error("Telegram getFile returned no path");
      if ((file.file_size ?? 0) > MAX_PHOTO_BYTES) throw new Error("The photo is too large");
      const res = await fetchImpl(`${base.replace(/\/$/, "")}/file/bot${token}/${file.file_path}`, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`Telegram file download failed: ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > MAX_PHOTO_BYTES) throw new Error("The photo is too large");
      return bytes;
    },
  };
}
