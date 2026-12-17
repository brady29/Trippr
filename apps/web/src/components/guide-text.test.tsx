import type { GuidePlace } from "@gadaboo/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ useAuth: () => ({ status: "signedIn", me: { id: "ana", name: "Ana" }, offline: false }) }));
const { GuideText, PlaceCards, WikivoyageText } = await import("./guide-text");

afterEach(cleanup);

describe("GuideText", () => {
  it("shows HTML as text and never makes unsafe links", () => {
    const { container } = render(
      <GuideText markdown={'## Hi <img src=x onerror="alert(1)">\n\n<script>alert(1)</script> [bad](javascript:alert`1`) [good](https://example.com) **bold**'} />,
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(/<script>alert\(1\)<\/script>/)).toBeTruthy();
    const links = [...container.querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://example.com"]);
    expect(links[0]!.getAttribute("rel")).toContain("noopener");
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(container.querySelector("h2")?.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it("shows mentions by the idea's name and the places as cards with photos", () => {
    const place: GuidePlace = {
      id: "a1",
      title: "Giant Panda Base",
      cityCode: "CTU",
      tags: ["nature"],
      summary: null,
      summaryLabel: null,
      photo: { kind: "image", url: "https://upload.wikimedia.org/p.jpg", width: 960, height: 640, credit: { author: "Kakidai", licence: "CC BY-SA 4.0", licenceUrl: null, sourceUrl: "https://commons.wikimedia.org/x", source: "Wikimedia Commons" } },
    };
    render(
      <>
        <GuideText markdown="Go to [@Pandas](idea:a1) early." places={[place]} />
        <PlaceCards places={[place]} />
      </>,
    );
    expect(screen.getByTestId("guide-mention").textContent).toBe("Giant Panda Base");
    expect(screen.getByTestId("guide-places").querySelector("img")?.getAttribute("src")).toBe("https://upload.wikimedia.org/p.jpg");
  });
});

describe("WikivoyageText", () => {
  it("credits Wikivoyage with the link and licence, and points to the rest", () => {
    render(
      <WikivoyageText
        city={{
          cityCode: "TYO",
          article: "Tokyo",
          url: "https://en.wikivoyage.org/wiki/Tokyo",
          licence: "CC BY-SA 4.0",
          licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
          revision: null,
          sections: [{ key: "see", title: "See", truncated: true, blocks: [{ kind: "item", name: "Senso-ji", text: "Old temple." }] }],
        }}
      />,
    );
    expect(screen.getByText("From Wikivoyage travellers")).toBeTruthy();
    expect(screen.getByText("Senso-ji")).toBeTruthy();
    expect(screen.getByText("Tokyo article on Wikivoyage").getAttribute("href")).toBe("https://en.wikivoyage.org/wiki/Tokyo");
    expect(screen.getByText("CC BY-SA 4.0").getAttribute("href")).toBe("https://creativecommons.org/licenses/by-sa/4.0/");
    expect(screen.getByText("Read the rest on Wikivoyage")).toBeTruthy();
  });
});
