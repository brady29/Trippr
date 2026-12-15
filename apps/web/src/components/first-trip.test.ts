import { PLACEHOLDER_NAME } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { greetingName } from "./first-trip";

describe("greeting a new account", () => {
  it("uses the first name, and none for a placeholder", () => {
    expect(greetingName("Ada Lovelace")).toBe("Ada");
    expect(greetingName("  Sam ")).toBe("Sam");
    expect(greetingName(PLACEHOLDER_NAME)).toBeNull();
    expect(greetingName("")).toBeNull();
    expect(greetingName(undefined)).toBeNull();
  });
});
