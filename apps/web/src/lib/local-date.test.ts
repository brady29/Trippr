import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localToday } from "./local-date";

describe("localToday", () => {
  const tz = process.env.TZ;
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });

  it("gives the local date late in a Vancouver evening, not the UTC one", () => {
    process.env.TZ = "America/Vancouver";
    // 9:30 pm on May 13 in Vancouver (UTC-7) is 4:30 am on May 14 in UTC.
    vi.setSystemTime(new Date("2027-05-14T04:30:00Z"));
    expect(new Date().toISOString().slice(0, 10)).toBe("2027-05-14");
    expect(localToday()).toBe("2027-05-13");
  });

  it("gives the local date early in a Sydney morning, when UTC is still yesterday", () => {
    process.env.TZ = "Australia/Sydney";
    vi.setSystemTime(new Date("2027-05-13T20:30:00Z"));
    expect(localToday()).toBe("2027-05-14");
  });

  it("pads the month and day, and takes a given moment", () => {
    process.env.TZ = "America/Toronto";
    expect(localToday(new Date(2027, 0, 5, 23, 59))).toBe("2027-01-05");
  });
});
