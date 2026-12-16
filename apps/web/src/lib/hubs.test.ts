import { createLegBody } from "@gadaboo/contracts";
import { quoteLeg, ticketTotal } from "@gadaboo/rules";
import { describe, expect, it } from "vitest";
import { returnHomeLegBody } from "./hubs";

const tokyo = { lat: 35.68, lon: 139.69, code: "TYO", countryIso: "JP", airport: true };
const toronto = { lat: 43.65, lon: -79.38, code: "YTO", countryIso: "CA", airport: true };
const NRT = { kind: "airport" as const, id: "NRT" };
const YYZ = { kind: "airport" as const, id: "YYZ" };

describe("Return home", () => {
  const option = quoteLeg(tokyo, toronto, { travellers: 2, cabin: 1, evidence: {} }).best;

  it("adds an idea ticket with the option's mode and ride time but no price", () => {
    expect(option.mode).toBe("flight");
    expect(option.perPersonCad).toBeGreaterThan(0);
    const body = returnHomeLegBody(option, NRT, YYZ);
    expect(body).toEqual({ mode: "flight", from: NRT, to: YYZ, durationMin: expect.any(Number), status: "idea" });
    expect(body).not.toHaveProperty("priceCad");
    // Air time only: the flight's taxiing is added back when it is estimated.
    expect(body.durationMin).toBe(option.rideMinutes - 25);
    expect(createLegBody.safeParse({ ...body, version: 0 }).success).toBe(true);
  });

  it("never turns the modelled price into Known money", () => {
    const body = returnHomeLegBody(option, NRT, YYZ);
    // A Leg price with no priceSource is a ticket someone entered; this Leg must not be one.
    expect(ticketTotal([{ mode: body.mode, status: body.status, priceCad: body.priceCad, priceSource: null }])).toBeNull();
    const home = quoteLeg(tokyo, toronto, { travellers: 2, cabin: 1, evidence: { legs: [{ ...body, priceSource: null }], mode: "flight" } }).as("flight");
    expect(home.cost.known).toBe(false);
  });

  it("maps road and rail options onto ticket modes", () => {
    expect(returnHomeLegBody({ mode: "bus", rideMinutes: 240 }, { kind: "station", id: "a" }, { kind: "station", id: "b" })).toMatchObject({ mode: "road", durationMin: 240 });
    expect(returnHomeLegBody({ mode: "hsr", rideMinutes: 130 }, { kind: "station", id: "a" }, { kind: "station", id: "b" })).toMatchObject({ mode: "hsr", durationMin: 130 });
  });
});
