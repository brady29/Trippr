import type { ApiError as ApiErrorBody, ErrorCode } from "@gadaboo/contracts";

export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | "network",
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export const isConflict = (e: unknown) => e instanceof ApiError && e.code === "version_conflict";

/** Sent on window when the API answers `sign_up_needed` (a guest tried something that needs an account). */
export const SIGN_UP_NEEDED_EVENT = "gadaboo:sign-up-needed";
export const isSignUpNeeded = (e: unknown) => e instanceof ApiError && e.code === "sign_up_needed";

type TokenGetter = () => Promise<string | null>;
let tokenGetter: TokenGetter = async () => null;

/** The auth provider registers how to get the current token (local or Clerk). */
export function setTokenGetter(getter: TokenGetter) {
  tokenGetter = getter;
}

/**
 * One request to the API as the current user, answered with the raw response. Anything but a 2xx is thrown as an
 * ApiError read from the error body. Every request goes through here: api(), upload(), download() and the event
 * streams (event-stream.ts), so they all carry the same sign-in and fail the same way.
 */
export async function request(path: string, init: RequestInit = {}, explicitToken?: string): Promise<Response> {
  const token = explicitToken ?? (await tokenGetter());
  const headers = new Headers(init.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (init.body !== undefined && !(typeof FormData !== "undefined" && init.body instanceof FormData)) headers.set("content-type", "application/json");
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers });
  } catch {
    throw new ApiError(0, "network", "I can't reach the server. Check your connection and try again.");
  }
  if (!res.ok) {
    // Not every refusal is the API's own (a proxy's page, an empty body): then only the status is known.
    let body: Partial<ApiErrorBody> | undefined;
    try {
      body = (await res.json()) as Partial<ApiErrorBody>;
    } catch {
      body = undefined;
    }
    const error = new ApiError(res.status, body?.error?.code ?? "internal", body?.error?.message ?? `Request failed (${res.status})`, body?.error?.details);
    // A guest tried something that needs an account: the app shell opens the sign-up sheet.
    if (error.code === "sign_up_needed" && typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SIGN_UP_NEEDED_EVENT, { detail: error.message }));
    throw error;
  }
  return res;
}

export async function api<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal; token?: string } = {}): Promise<T> {
  const res = await request(
    path,
    {
      method: options.method ?? "GET",
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    },
    options.token,
  );
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** POSTs files (and text fields) as multipart/form-data; the browser sets the boundary. */
export async function upload<T>(path: string, form: FormData, options: { signal?: AbortSignal } = {}): Promise<T> {
  const res = await request(path, { method: "POST", body: form, ...(options.signal ? { signal: options.signal } : {}) });
  return (await res.json()) as T;
}

/** Fetch an authenticated file (export) and hand it to the browser as a download. */
export async function download(path: string, fallbackName: string) {
  const res = await request(path);
  const disposition = res.headers.get("content-disposition") ?? "";
  const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Safe localStorage access: private windows and blocked storage must not break the app. */
export const storage = {
  get(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null) {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  },
};
