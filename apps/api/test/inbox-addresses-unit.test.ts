import { usernameProblem } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { aligned, isAutomated, personalRecipient, senderVerified, tripHandle } from "../src/services/inbox/addresses";
import { matchTrip, type TripCandidate } from "../src/services/inbox/match-trip";
import type { ExtractedItem } from "../src/services/inbox/reader";

describe("trip addresses", () => {
  it("names the trip, with a code after it, as a valid username", () => {
    expect(tripHandle("Japan Spring 2027", "k3x9")).toBe("japan-spring-2027-k3x9");
    expect(tripHandle("Sample trip: East Asia", "AB12")).toBe("sample-trip-east-asia-ab12");
    expect(tripHandle("Café crawl ☕ Montréal", "0000")).toBe("cafe-crawl-montreal-0000");
    expect(tripHandle("🌏🌏", "zz99")).toBe("trip-zz99");
  });

  it("keeps long names within a username's length, cut between words", () => {
    const handle = tripHandle("The big family reunion road trip across Canada", "q1w2");
    expect(handle).toBe("the-big-family-reunion-q1w2");
    expect(usernameProblem(handle)).toBeNull();
    expect(usernameProblem(tripHandle("x".repeat(80), "q1w2"))).toBeNull();
  });
});

describe("usernames", () => {
  it("takes names that work as the first half of an email address", () => {
    expect(usernameProblem("Brady")).toBeNull();
    expect(usernameProblem("brady.w")).toBeNull();
    expect(usernameProblem("b_w-29")).toBeNull();
  });

  it("refuses names that don't, or that mean something else", () => {
    expect(usernameProblem("bw")).toMatch(/at least 3/);
    expect(usernameProblem("brady+japan")).toMatch(/letters, numbers/);
    expect(usernameProblem(".brady")).toMatch(/letters, numbers/);
    expect(usernameProblem("brady..w")).toMatch(/letters, numbers/);
    expect(usernameProblem("brady w")).toMatch(/letters, numbers/);
    expect(usernameProblem("Postmaster")).toMatch(/reserved/);
    expect(usernameProblem("x".repeat(31))).toMatch(/at most 30/);
  });
});

describe("personal recipients", () => {
  it("reads the username and the trip tag from an address on the inbox domain", () => {
    expect(personalRecipient(["Brady <Brady@Trips.Example.com>"], "trips.example.com")).toEqual({ username: "brady", tag: null });
    expect(personalRecipient(["someone@else.com", "brady+japan@trips.example.com"], "trips.example.com")).toEqual({ username: "brady", tag: "japan" });
  });

  it("ignores other domains, and everything when there is no inbox domain", () => {
    expect(personalRecipient(["brady@example.com", "abc+tok@inbound.postmarkapp.com"], "trips.example.com")).toBeNull();
    expect(personalRecipient(["brady@trips.example.com"], undefined)).toBeNull();
  });
});

describe("sender verification", () => {
  const spf = (envelope: string) => ({ Name: "Received-SPF", Value: `Pass (sender SPF authorized) identity=mailfrom; client-ip=1.2.3.4; envelope-from="${envelope}"; receiver=x` });

  it("lines up subdomains with their parent, not lookalikes or shared suffixes", () => {
    expect(aligned("mail.airline.com", "airline.com")).toBe(true);
    expect(aligned("airline.com", "airline.com")).toBe(true);
    expect(aligned("evilairline.com", "airline.com")).toBe(false);
    expect(aligned("evil.co.uk", "good.co.uk")).toBe(false);
    expect(aligned("com", "airline.com")).toBe(false);
  });

  it("trusts SPF only for an envelope sender aligned with From", () => {
    expect(senderVerified([spf("bounce@gmail.com")], "me@gmail.com")).toBe(true);
    expect(senderVerified([spf("bounce@attacker.net")], "me@gmail.com")).toBe(false);
    expect(senderVerified([{ Name: "Received-SPF", Value: "Pass (sender SPF authorized)" }], "me@gmail.com")).toBe(false);
  });

  it("trusts DKIM from the author's domain", () => {
    expect(senderVerified([{ Name: "X-Spam-Tests", Value: "DKIM_SIGNED,DKIM_VALID,DKIM_VALID_AU,SPF_PASS" }], "me@gmail.com")).toBe(true);
    expect(senderVerified([{ Name: "X-Spam-Tests", Value: "DKIM_SIGNED,DKIM_VALID,SPF_PASS" }], "me@gmail.com")).toBe(false);
    const results = (v: string) => [{ Name: "Authentication-Results", Value: v }];
    expect(senderVerified(results("mx.example; dkim=pass header.d=gmail.com; spf=fail"), "me@gmail.com")).toBe(true);
    expect(senderVerified(results("mx.example; dkim=pass header.d=attacker.net"), "me@gmail.com")).toBe(false);
    expect(senderVerified(results("mx.example; dmarc=pass header.from=gmail.com"), "me@gmail.com")).toBe(true);
  });

  it("reads only the receiving service's own result, not ones the sender wrote further down", () => {
    const forged = [spf("bounce@attacker.net"), { Name: "Received-SPF", Value: 'Pass envelope-from="me@gmail.com"' }];
    expect(senderVerified(forged, "me@gmail.com")).toBe(false);
  });

  it("knows an out-of-office or a bounce, so it is never answered", () => {
    expect(isAutomated([{ Name: "Auto-Submitted", Value: "auto-replied" }], "me@gmail.com")).toBe(true);
    expect(isAutomated([{ Name: "Auto-Submitted", Value: "no" }], "me@gmail.com")).toBe(false);
    expect(isAutomated([], "MAILER-DAEMON@gmail.com")).toBe(true);
    expect(isAutomated([{ Name: "Precedence", Value: "bulk" }], "news@airline.com")).toBe(true);
  });
});

describe("matching mail to a trip", () => {
  const japan: TripCandidate = { id: "t-japan", name: "Japan 2027", start: "2027-04-01", end: "2027-04-20", cities: ["TYO", "KYO"] };
  const korea: TripCandidate = { id: "t-korea", name: "Korea 2027", start: "2027-09-01", end: "2027-09-14", cities: ["SEL", "PUS"] };
  const lastYear: TripCandidate = { id: "t-old", name: "Mexico", start: "2026-01-01", end: "2026-01-10", cities: ["MEX"] };
  const today = "2026-12-16";

  const flight = (departAt: string, to = "TYO"): ExtractedItem => ({
    kind: "leg",
    summary: "Flight",
    leg: {
      mode: "flight",
      status: "booked",
      fromCityCode: "YVR",
      toCityCode: to,
      fromName: null,
      toName: null,
      fromAirport: "YVR",
      toAirport: "HND",
      operator: null,
      number: "AC7",
      departAt,
      arriveAt: null,
      pricePerPersonCad: null,
      bookingRef: null,
      seat: null,
    },
    stay: null,
    activity: null,
    expense: null,
  });
  const idea = (cityCode: string | null): ExtractedItem => ({
    kind: "activity",
    summary: "Idea",
    leg: null,
    stay: null,
    expense: null,
    activity: { title: "Idea", cityCode, url: null, tags: [], costCad: null, note: null },
  });

  it("picks the trip the dates fall in, give or take two days", () => {
    expect(matchTrip([japan, korea], [flight("2027-03-30T23:00+09:00")], null, today)).toEqual({ tripId: "t-japan", note: null });
    expect(matchTrip([japan, korea], [flight("2027-09-05T10:00+09:00", "SEL")], null, today).tripId).toBe("t-korea");
  });

  it("asks when the dates are on no trip", () => {
    const match = matchTrip([japan, korea], [flight("2027-06-01T10:00+09:00")], null, today);
    expect(match.tripId).toBeNull();
    expect(match.note).toMatch(/aren't on any of your trips/);
  });

  it("goes by city when there are no dates, and asks when two trips tie", () => {
    expect(matchTrip([japan, korea], [idea("KYO")], null, today).tripId).toBe("t-japan");
    const both = matchTrip([japan, { ...korea, cities: ["TYO"] }], [idea("TYO")], null, today);
    expect(both.tripId).toBeNull();
    expect(both.note).toBe("It could be Japan 2027 or Korea 2027. Pick the trip it's for.");
  });

  it("sends a message with nothing to go on to the one trip that isn't over", () => {
    expect(matchTrip([japan, lastYear], [idea(null)], null, today).tripId).toBe("t-japan");
    expect(matchTrip([japan, korea], [idea(null)], null, today).tripId).toBeNull();
  });

  it("lets a +tag pick the trip", () => {
    expect(matchTrip([japan, korea], [flight("2027-04-02T10:00+09:00")], "korea", today).tripId).toBe("t-korea");
    // A tag that names no trip falls back to matching.
    expect(matchTrip([japan, korea], [flight("2027-04-02T10:00+09:00")], "peru", today).tripId).toBe("t-japan");
  });

  it("says so when there's no trip to add to", () => {
    expect(matchTrip([], [idea("TYO")], null, today).note).toMatch(/aren't on a trip/);
  });
});
