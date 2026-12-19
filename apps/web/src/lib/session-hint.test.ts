// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { AUTH_BOOT_SCRIPT, clerkSessionHint } from "./session-hint";

describe("clerkSessionHint", () => {
  it("is false with no Clerk cookies, or Clerk's signed-out marker", () => {
    expect(clerkSessionHint("")).toBe(false);
    expect(clerkSessionHint("theme=dark")).toBe(false);
    expect(clerkSessionHint("__client_uat=0")).toBe(false);
    expect(clerkSessionHint("a=1; __client_uat=0; __client_uat_Xy12=0")).toBe(false);
    expect(clerkSessionHint("__clerk_db_jwt=abc; __client_uat_Xy12=0")).toBe(false);
  });

  it("is true once Clerk has a client or a session token", () => {
    expect(clerkSessionHint("__client_uat=1797631930")).toBe(true);
    expect(clerkSessionHint("a=1; __client_uat_Xy12=1797631930")).toBe(true);
    expect(clerkSessionHint("__session=eyJ")).toBe(true);
    expect(clerkSessionHint("x=1; __session_Xy12=eyJ")).toBe(true);
  });
});

describe("AUTH_BOOT_SCRIPT", () => {
  const run = (cookie: string, token: string | null) => {
    delete document.documentElement.dataset.auth;
    localStorage.clear();
    if (token) localStorage.setItem("trippr.token", token);
    const doc = { cookie, documentElement: document.documentElement };
    new Function("document", "localStorage", AUTH_BOOT_SCRIPT)(doc, localStorage);
    return document.documentElement.dataset.auth;
  };

  it("marks the page when someone may be signed in", () => {
    expect(run("", null)).toBeUndefined();
    expect(run("__client_uat=0", null)).toBeUndefined();
    expect(run("", "tok")).toBe("maybe");
    expect(run("__client_uat=1797631930", null)).toBe("maybe");
  });
});
