import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** What the mocked auth provider says; each test sets it. */
const auth = vi.hoisted(() => ({
  value: {
    status: "signedOut" as "loading" | "signedIn" | "signedOut",
    config: { devLogin: true, demo: true, external: false } as { devLogin: boolean; demo: boolean; external: boolean } | undefined,
    clerkEnabled: false,
    canCreateAccount: true,
    signInDev: async () => {},
    signInDemo: async () => {},
  },
}));
const nav = vi.hoisted(() => ({ path: "/", push: vi.fn() }));

vi.mock("@/lib/auth", () => ({ useAuth: () => auth.value }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.path, useRouter: () => ({ push: nav.push }) }));
vi.mock("@/lib/clerk", () => ({
  ClerkSignIn: ({ children }: { children: ReactNode }) => children,
  ClerkSignUp: ({ children }: { children: ReactNode }) => children,
}));
// The home page's globe needs a canvas; here it only matters that the welcome wraps the account card.
vi.mock("./welcome", () => ({ Welcome: ({ children }: { children: ReactNode }) => <div data-testid="home-welcome">{children}</div> }));

const { RequireAuth } = await import("./shell");

beforeEach(() => {
  auth.value = { ...auth.value, status: "signedOut", config: { devLogin: true, demo: true, external: false }, clerkEnabled: false, canCreateAccount: true };
  nav.path = "/";
  nav.push.mockReset();
});
afterEach(cleanup);

const page = (props: { compact?: boolean; lead?: ReactNode } = {}) =>
  render(
    <RequireAuth {...props}>
      <p>The page</p>
    </RequireAuth>,
  );

describe("RequireAuth, signed out", () => {
  it("shows the home page's whole welcome, with the account card, on the home page", async () => {
    page();
    // The welcome's code loads on its own, only where it is drawn.
    expect(await screen.findByTestId("home-welcome")).toBeTruthy();
    expect(screen.getByTestId("join-card")).toBeTruthy();
    expect(screen.queryByTestId("join-gate")).toBeNull();
    expect(screen.queryByText("The page")).toBeNull();
  });

  it("says where a link into a trip goes, instead of the home page's pitch", async () => {
    nav.path = "/trips/asia-2027/map";
    page();
    expect(await screen.findByTestId("join-gate")).toBeTruthy();
    expect(screen.queryByTestId("home-welcome")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sign in to see this trip's map.");
    // Someone new to the trip is told, before they make an account, that they'll need its invite too.
    expect(screen.getByTestId("join-gate-pitch").textContent).toMatch(/once you're on the trip/);
    expect(screen.getByTestId("join-gate-invite-tip")).toBeTruthy();
  });

  it("takes the demo account from a trip link to My trips, where its sample trip is", async () => {
    nav.path = "/trips/someone-elses-trip/map";
    const signInDemo = vi.fn(async () => {});
    auth.value = { ...auth.value, signInDemo };
    page();
    fireEvent.click(screen.getByRole("button", { name: "Look around a sample trip first" }));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/"));
    expect(signInDemo).toHaveBeenCalledOnce();
  });

  it("leaves the demo account where it is on the home page", async () => {
    const signInDemo = vi.fn(async () => {});
    auth.value = { ...auth.value, signInDemo };
    page();
    fireEvent.click(screen.getByRole("button", { name: "Look around a sample trip first" }));
    await waitFor(() => expect(signInDemo).toHaveBeenCalledOnce());
    expect(nav.push).not.toHaveBeenCalled();
  });

  it("shows just the account card, with its lead and no demo, on a page that says what it is", () => {
    nav.path = "/invite/abc";
    page({ compact: true, lead: "Join Japan in the spring" });
    expect(screen.getByTestId("join-card")).toBeTruthy();
    expect(screen.queryByTestId("join-gate")).toBeNull();
    expect(screen.getByText("Join Japan in the spring")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Look around a sample trip first" })).toBeNull();
  });

  it("leads with creating an account when Clerk is set up", () => {
    auth.value = { ...auth.value, clerkEnabled: true, canCreateAccount: true, config: { devLogin: false, demo: false, external: true } };
    page();
    expect(screen.getByRole("button", { name: "Create a free account" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("promises no account where only the demo is offered", async () => {
    auth.value = { ...auth.value, canCreateAccount: false, config: { devLogin: false, demo: true, external: false } };
    nav.path = "/trips/asia-2027/swipe";
    page();
    await screen.findByTestId("join-gate");
    expect(screen.getByTestId("join-gate-pitch").textContent).not.toMatch(/create a free account/i);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/^This link opens/);
    expect(screen.queryByTestId("join-gate-invite-tip")).toBeNull();
  });

  it("drops the invite's sign-up lead, and says signing in isn't set up, where the card has nothing to offer", () => {
    auth.value = { ...auth.value, canCreateAccount: false, config: { devLogin: false, demo: true, external: false } };
    nav.path = "/invite/abc";
    page({ compact: true, lead: "Create a free account to join" });
    expect(screen.queryByText("Create a free account to join")).toBeNull();
    expect(screen.getByText("Signing in isn't set up here yet.")).toBeTruthy();
  });
});

describe("RequireAuth, before the account is checked", () => {
  it("draws the home page's welcome, which the stylesheet hides where this device may be signed in", async () => {
    auth.value = { ...auth.value, status: "loading" };
    const { container } = page();
    expect(await screen.findByTestId("home-welcome")).toBeTruthy();
    expect(container.querySelector(".auth-guess [data-testid='home-welcome']")).toBeTruthy();
    expect(container.querySelector(".auth-maybe-only")).toBeTruthy();
    expect(screen.queryByText("The page")).toBeNull();
  });

  it("shows only a spinner on any other page", () => {
    auth.value = { ...auth.value, status: "loading" };
    nav.path = "/trips/asia-2027/map";
    page();
    expect(screen.queryByTestId("home-welcome")).toBeNull();
    expect(screen.queryByTestId("join-gate")).toBeNull();
    expect(screen.queryByText("The page")).toBeNull();
  });
});

describe("RequireAuth, sent back from /sample", () => {
  it("opens the read-only demo when there is no shared sample trip", async () => {
    const signInDemo = vi.fn(async () => {});
    auth.value = { ...auth.value, signInDemo };
    window.history.replaceState(null, "", "/?sample=demo");
    page();
    await waitFor(() => expect(signInDemo).toHaveBeenCalledOnce());
    expect(window.location.search).toBe("");
  });
});

describe("RequireAuth, signed in", () => {
  it("shows the page", () => {
    auth.value = { ...auth.value, status: "signedIn" };
    nav.path = "/trips/asia-2027/map";
    page();
    expect(screen.getByText("The page")).toBeTruthy();
    expect(screen.queryByTestId("join-card")).toBeNull();
  });
});
