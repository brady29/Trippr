import type { Cover } from "@gadaboo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The API and sign-in are faked; everything else is the real component.
const api = vi.fn();
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<object>()), api: (...args: unknown[]) => api(...args) }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ status: "signedIn", me: { id: "ana", name: "Ana" }, offline: false }) }));

const { IdeaPhoto, Photo } = await import("./photo");

const credit = { author: "Kakidai", licence: "CC BY-SA 4.0", licenceUrl: null, sourceUrl: "https://commons.wikimedia.org/wiki/File:Example.jpg", source: "Wikimedia Commons" };
const cover: Cover = { file: "Example.jpg", url: null, width: 4000, height: 3000, credit };

function wrap(children: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => api.mockReset());
afterEach(cleanup);

describe("Photo", () => {
  it("draws a lazy, async image at three widths in a box of fixed shape, hidden until it loads", () => {
    const { container } = render(<Photo cover={cover} aspect="4/3" alt="Example" sizes="50vw" />);
    const img = screen.getByAltText("Example");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("decoding")).toBe("async");
    expect(img.getAttribute("srcset")).toContain("1280px-Example.jpg 1280w");
    expect(img.getAttribute("sizes")).toBe("50vw");
    expect(img.hasAttribute("data-shown")).toBe(false);
    expect(container.querySelector('[data-testid="photo"]')!.className).toContain("aspect-[4/3]");
    fireEvent.load(img);
    expect(img.hasAttribute("data-shown")).toBe(true);
  });

  it("shows who took it and the licence behind the i button", () => {
    render(<Photo cover={cover} />);
    expect(screen.queryByTestId("media-credit")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Photo credit" }));
    expect(screen.getByTestId("media-credit").textContent).toBe("Photo: Kakidai · CC BY-SA 4.0 · Wikimedia Commons");
  });

  it("keeps the navy placeholder when there is no photo, or it fails to load", () => {
    render(<Photo cover={null} />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("button", { name: "Photo credit" })).toBeNull();
    cleanup();
    render(<Photo cover={cover} alt="Broken" />);
    fireEvent.error(screen.getByAltText("Broken"));
    expect(screen.queryByAltText("Broken")).toBeNull();
  });
});

describe("IdeaPhoto", () => {
  it("uses the idea's own cover without asking for media", () => {
    render(wrap(<IdeaPhoto tripId="t1" activity={{ id: "a1", cover }} alt="Own" />));
    expect(screen.getByAltText("Own")).toBeTruthy();
    expect(api).not.toHaveBeenCalled();
  });

  it("looks a photo up for an idea without one, batched with the others in view", async () => {
    api.mockResolvedValue({ items: { a2: [{ kind: "image", url: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Example.jpg/960px-Example.jpg", width: 960, height: 640, credit }], a3: [] } });
    render(
      wrap(
        <>
          <IdeaPhoto tripId="t1" activity={{ id: "a2" }} alt="Found" />
          <IdeaPhoto tripId="t1" activity={{ id: "a3" }} alt="Missing" />
        </>,
      ),
    );
    await waitFor(() => expect(screen.getByAltText("Found").getAttribute("srcset")).toContain("640px-Example.jpg 640w"));
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0]![0]).toBe("/trips/t1/media?ids=a2,a3");
    expect(screen.queryByAltText("Missing")).toBeNull();
  });
});
