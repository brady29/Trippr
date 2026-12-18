import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PassportCover, PassportPage, passportLook, wrapName } from "./passport";

afterEach(cleanup);

describe("passportLook", () => {
  it("draws a country's own cover: its colour, its name and its word for passport", () => {
    expect(passportLook("CA")).toMatchObject({ title: ["CANADA"], word: ["PASSPORT", "PASSEPORT"] });
    expect(passportLook("jp").title).toEqual(["日本国", "JAPAN"]);
    expect(passportLook("FR").cover).toBe(passportLook("DE").cover);
    expect(passportLook("CA").cover).not.toBe(passportLook("FR").cover);
  });

  it("gives any other country a plain cover with its name on it", () => {
    expect(passportLook("KE", "Kenya")).toMatchObject({ title: ["KENYA"], word: ["PASSPORT"] });
    expect(passportLook("RO", "Romania").cover).toBe(passportLook("FR").cover);
    expect(passportLook(null)).toMatchObject({ title: [], word: ["PASSPORT"] });
  });

  it("breaks a long name into lines", () => {
    expect(wrapName("Democratic Republic of the Congo")).toEqual(["DEMOCRATIC", "REPUBLIC OF THE", "CONGO"]);
    expect(wrapName("Peru")).toEqual(["PERU"]);
  });
});

describe("the passport", () => {
  it("names the country on the cover and on the visa page", () => {
    render(
      <>
        <PassportCover iso="CA" countryName="Canada" />
        <PassportPage iso="CA" countryName="Canada">
          <span>stamp</span>
        </PassportPage>
      </>,
    );
    const cover = screen.getByRole("img", { name: "Canada passport" });
    expect(cover.textContent).toContain("PASSEPORT");
    expect(screen.getByText("Canada")).toBeTruthy();
    expect(screen.getByText("stamp")).toBeTruthy();
  });

  it("is a plain passport until there is a country", () => {
    render(<PassportCover />);
    expect(screen.getByRole("img", { name: "A passport" }).textContent).toBe("PASSPORT");
  });
});
