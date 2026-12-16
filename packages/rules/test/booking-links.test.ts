import { describe, expect, it } from "vitest";
import {
  activityLinks,
  BOOKING_HOSTS,
  goLinkId,
  homeFlightLinks,
  hotelLinks,
  isBookingUrl,
  readGoLinkId,
  stayLinks,
  travelLinks,
  withAffiliate,
  type BookingProvider,
} from "../src/booking-links";

const YTO = { code: "YTO", name: "Toronto", countryIso: "CA" };
const TYO = { code: "TYO", name: "Tokyo", countryIso: "JP" };
const OSA = { code: "OSA", name: "Osaka", countryIso: "JP" };
const BJS = { code: "BJS", name: "Beijing", countryIso: "CN" };
const SIA = { code: "SIA", name: "Xi'an", countryIso: "CN" };
const HAN = { code: "HAN", name: "Hanoi", countryIso: "VN" };
const SGN = { code: "SGN", name: "Ho Chi Minh City", countryIso: "VN" };

describe("booking links", () => {
  it("fills Trip.com and Google Flights with cities, date and group size", () => {
    const [trip, google] = travelLinks("flight", YTO, TYO, "2027-05-09", 5);
    expect(trip!.url).toBe(
      "https://www.trip.com/flights/showfarefirst?dcity=yto&acity=tyo&ddate=2027-05-09&triptype=ow&class=y&quantity=5&locale=en-US&curr=CAD",
    );
    expect(decodeURIComponent(google!.url)).toContain("Flights from Toronto to Tokyo on 2027-05-09 one way 5 adults");
  });

  it("leaves the date out when there isn't one", () => {
    expect(travelLinks("flight", YTO, TYO, null, 1)[0]!.url).not.toContain("ddate");
  });

  it("sends trains to the right booking site for each country", () => {
    expect(travelLinks("hsr", BJS, SIA, "2027-05-19", 5).map((l) => l.provider)).toEqual(["tripcom-trains", "12go"]);
    expect(travelLinks("hsr", TYO, OSA, "2027-05-12", 5).map((l) => l.provider)).toEqual(["smartex", "12go"]);
    const [twelve] = travelLinks("train", HAN, SGN, "2027-06-05", 5);
    expect(twelve!.url).toBe("https://12go.asia/en/travel/hanoi/ho-chi-minh-city?date=2027-06-05&people=5");
    expect(travelLinks("road", BJS, SIA, null, 2).find((l) => l.provider === "12go")!.url).toContain("/beijing/xian");
    expect(travelLinks("car", HAN, SGN, null, 2)).toEqual([]);
  });

  it("searches hotels for the stop's dates with a room per two people", () => {
    const [booking] = hotelLinks(TYO, "2027-05-10", "2027-05-14", 5);
    expect(booking!.url).toBe(
      "https://www.booking.com/searchresults.html?ss=Tokyo&checkin=2027-05-10&checkout=2027-05-14&group_adults=5&no_rooms=3&selected_currency=CAD",
    );
    expect(hotelLinks(TYO, null, null, 5, 2)[0]!.url).toContain("no_rooms=2");
  });

  it("adds Agoda and Trip.com where the site's number for the city is known", () => {
    const links = hotelLinks(TYO, "2027-05-10", "2027-05-14", 6);
    expect(links.map((l) => [l.provider, l.label])).toEqual([
      ["booking", "Booking.com"],
      ["agoda", "Agoda"],
      ["tripcom-hotels", "Trip.com"],
    ]);
    // Agoda: its number for Tokyo, the first night and the number of nights.
    expect(links[1]!.url).toBe("https://www.agoda.com/search?city=5085&checkIn=2027-05-10&los=4&rooms=3&adults=6&currency=CAD");
    // Trip.com: its number for Tokyo, and dates with slashes.
    expect(links[2]!.url).toBe("https://www.trip.com/hotels/list?city=228&cityName=Tokyo&checkin=2027%2F05%2F10&checkout=2027%2F05%2F14&adult=6&crn=3&curr=CAD&locale=en-US");
    // Without dates the searches still open on the city.
    const undated = hotelLinks(TYO, null, null, 2);
    expect(undated[1]!.url).toBe("https://www.agoda.com/search?city=5085&rooms=1&adults=2&currency=CAD");
    expect(undated[2]!.url).toBe("https://www.trip.com/hotels/list?city=228&cityName=Tokyo&adult=2&crn=1&curr=CAD&locale=en-US");
  });

  it("links only the sites that have a number for the city", () => {
    // Kyoto is on Agoda's list but not among the cities Trip.com's pages name.
    expect(hotelLinks({ code: "UKY", name: "Kyoto", countryIso: "JP" }, "2027-05-10", "2027-05-12", 2).map((l) => l.provider)).toEqual(["booking", "agoda"]);
    // A town neither site was matched for, and a city from the world list, get Booking.com alone.
    expect(hotelLinks({ code: "USU", name: "Coron", countryIso: "PH" }, null, null, 2).map((l) => l.provider)).toEqual(["booking"]);
    expect(hotelLinks({ code: "lisbon-pt", name: "Lisbon", countryIso: "PT" }, null, null, 2).map((l) => l.provider)).toEqual(["booking", "hostelworld"]);
    for (const l of hotelLinks(TYO, "2027-05-10", "2027-05-14", 6)) expect(l.url).not.toMatch(/aid=|cid=|affiliate|utm_|ref=|Allianceid|SID=/i);
  });

  it("searches activities by name and city", () => {
    expect(activityLinks(TYO, "Shibuya Sky")[0]!.url).toBe("https://www.klook.com/en-CA/search/result/?query=Shibuya%20Sky%20Tokyo");
  });

  it("searches Airbnb and hotels for an area with the stop's dates and group size", () => {
    const [airbnb, hotels] = stayLinks({ area: "Shibuya", city: TYO }, "2027-05-10", "2027-05-14", 5);
    expect(airbnb).toMatchObject({ provider: "airbnb", label: "Search Airbnb" });
    expect(airbnb!.url).toBe("https://www.airbnb.com/s/Shibuya--Tokyo/homes?checkin=2027-05-10&checkout=2027-05-14&adults=5&currency=CAD");
    expect(hotels).toMatchObject({ provider: "booking", label: "Search hotels" });
    expect(decodeURIComponent(hotels!.url)).toContain("ss=Shibuya, Tokyo&checkin=2027-05-10&checkout=2027-05-14&group_adults=5&no_rooms=3");
  });

  it("falls back to the city, leaves dates out when unknown, and escapes names", () => {
    const [airbnb, hotels] = stayLinks({ city: SIA }, null, null, 1);
    expect(airbnb!.url).toBe("https://www.airbnb.com/s/Xi'an/homes?adults=1&currency=CAD");
    expect(hotels!.url).not.toContain("checkin");
    const [odd] = stayLinks({ area: "Dongcheng hutongs & Gulou / Bell", city: BJS }, "2027-05-10", "2027-05-12", 2);
    expect(odd!.url).not.toMatch(/[ &]hutongs/);
    expect(odd!.url.startsWith("https://www.airbnb.com/s/Dongcheng%20hutongs%20%26%20Gulou%20%2F%20Bell--Beijing/homes?")).toBe(true);
  });

  it("carries no affiliate or tracking parameters and never points at a listing", () => {
    for (const l of stayLinks({ area: "Shibuya", city: TYO }, "2027-05-10", "2027-05-14", 2)) {
      expect(l.url).not.toMatch(/aid=|affiliate|utm_|ref=|rooms\//i);
    }
  });
});

describe("flights home", () => {
  it("offers Trip.com only when both ends have a city code", () => {
    expect(homeFlightLinks(TYO, YTO, "2027-06-19", 2).map((l) => l.provider)).toEqual(["tripcom", "google-flights"]);
    const named = homeFlightLinks(TYO, "Toronto", "2027-06-19", 2);
    expect(named.map((l) => l.provider)).toEqual(["google-flights"]);
    expect(decodeURIComponent(named[0]!.url)).toContain("Flights from Tokyo to Toronto on 2027-06-19");
    expect(homeFlightLinks("Toronto", TYO, "2027-05-10", 1).map((l) => l.provider)).toEqual(["google-flights"]);
  });
});

const PAR = { code: "PAR", name: "Paris", countryIso: "FR" };
const LYO = { code: "LYO", name: "Lyon", countryIso: "FR" };
const LON = { code: "LON", name: "London", countryIso: "GB" };
const EDN = { code: "EDN", name: "Edinburgh", countryIso: "GB" };
const PRG = { code: "PRG", name: "Prague", countryIso: "CZ" };
const VIE = { code: "VIE", name: "Vienna", countryIso: "AT" };
const NYC = { code: "NYC", name: "New York City", countryIso: "US" };
const WAS = { code: "WAS", name: "Washington", countryIso: "US" };
const YMQ = { code: "YMQ", name: "Montréal", countryIso: "CA" };

describe("Europe and North America", () => {
  it("sends European trains to Trainline and Omio, and buses to Omio", () => {
    const rail = travelLinks("train", PAR, LYO, "2027-05-10", 2);
    expect(rail.map((l) => l.provider)).toEqual(["trainline", "omio"]);
    expect(rail[0]!.url).toBe("https://www.thetrainline.com/en/train-times/paris-to-lyon");
    expect(travelLinks("hsr", PAR, LON, null, 2).map((l) => l.provider)).toEqual(["trainline", "omio"]);
    // Trainline doesn't sell Vienna, Omio does; a bus goes to Omio only.
    expect(travelLinks("train", PRG, VIE, null, 2).map((l) => l.provider)).toEqual(["trainline", "omio"]);
    expect(travelLinks("bus", PRG, VIE, null, 2).map((l) => l.provider)).toEqual(["omio"]);
    expect(travelLinks("bus", PRG, VIE, null, 2)[0]!.hint).toBe("Search Prague to Vienna on Omio.");
    expect(travelLinks("car", PAR, LYO, null, 2)).toEqual([]);
  });

  it("sends North American trains to Amtrak and VIA Rail", () => {
    expect(travelLinks("train", NYC, WAS, null, 2).map((l) => l.provider)).toEqual(["amtrak"]);
    expect(travelLinks("train", YTO, YMQ, null, 2).map((l) => l.provider)).toEqual(["viarail"]);
    expect(travelLinks("train", NYC, YMQ, null, 2).map((l) => l.provider)).toEqual(["amtrak"]);
    expect(travelLinks("bus", NYC, WAS, null, 2)).toEqual([]);
  });

  it("adds Hostelworld for stays in Europe and North America, not in Asia", () => {
    expect(hotelLinks(PAR, null, null, 2).map((l) => l.provider)).toEqual(["booking", "hostelworld"]);
    expect(hotelLinks(PAR, null, null, 2)[1]!.url).toBe("https://www.hostelworld.com/hostels/europe/france/paris/");
    expect(hotelLinks(EDN, null, null, 2)[1]!.url).toBe("https://www.hostelworld.com/hostels/europe/scotland/edinburgh/");
    expect(hotelLinks(LON, null, null, 2)[1]!.url).toBe("https://www.hostelworld.com/hostels/europe/england/london/");
    expect(hotelLinks(NYC, null, null, 2)[1]!.url).toBe("https://www.hostelworld.com/hostels/north-america/usa/new-york/");
    expect(hotelLinks(TYO, null, null, 2).map((l) => l.provider)).not.toContain("hostelworld");
    // "Search hotels" on a stay card is still Booking.com.
    expect(stayLinks({ city: PAR }, null, null, 2).map((l) => l.provider)).toEqual(["airbnb", "booking"]);
  });

  it("only ever links to each provider's own hosts", () => {
    const all = [
      ...travelLinks("train", PAR, LYO, "2027-05-10", 2),
      ...travelLinks("train", NYC, WAS, null, 2),
      ...travelLinks("train", YTO, YMQ, null, 2),
      ...travelLinks("hsr", BJS, SIA, "2027-05-19", 2),
      ...travelLinks("hsr", TYO, OSA, null, 2),
      ...travelLinks("flight", YTO, TYO, null, 2),
      ...hotelLinks(TYO, "2027-05-10", "2027-05-14", 2),
      ...hotelLinks(PAR, null, null, 2),
      ...stayLinks({ area: "Shibuya", city: TYO }, null, null, 2),
      ...activityLinks(TYO),
      ...travelLinks("train", { code: "SEL", name: "Seoul", countryIso: "KR" }, { code: "PUS", name: "Busan", countryIso: "KR" }, null, 2),
    ];
    for (const l of all) expect(isBookingUrl(l.provider, l.url)).toBe(true);
  });
});

describe("affiliate parameters", () => {
  const booking = hotelLinks(TYO, "2027-05-10", "2027-05-14", 2)[0]!;

  it("leaves every link exactly as it is with no config", () => {
    expect(withAffiliate("booking", booking.url, null)).toBe(booking.url);
    expect(withAffiliate("booking", booking.url, {})).toBe(booking.url);
    expect(withAffiliate("booking", booking.url, { klook: { aid: "1" } })).toBe(booking.url);
  });

  it("adds the site's parameters, shared by one site's providers", () => {
    expect(withAffiliate("booking", booking.url, { booking: { aid: "123 4" } })).toBe(`${booking.url}&aid=123%204`);
    const affiliates = { tripcom: { Allianceid: "7", SID: "8" } };
    expect(withAffiliate("tripcom-hotels", "https://www.trip.com/hotels/list?city=228", affiliates)).toBe("https://www.trip.com/hotels/list?city=228&Allianceid=7&SID=8");
    expect(withAffiliate("tripcom-trains", "https://www.trip.com/trains/china/", affiliates)).toBe("https://www.trip.com/trains/china/?Allianceid=7&SID=8");
    // A parameter of the same name is replaced, not doubled; a fragment stays last.
    expect(withAffiliate("klook", "https://www.klook.com/x?aid=old&q=1#top", { klook: { aid: "new" } })).toBe("https://www.klook.com/x?q=1&aid=new#top");
  });

  it("keeps odd query strings whole instead of failing", () => {
    // A malformed escape in a name is kept as written, not thrown on.
    expect(withAffiliate("klook", "https://www.klook.com/x?%E0=1&q=2", { klook: { aid: "7" } })).toBe("https://www.klook.com/x?%E0=1&q=2&aid=7");
    // A second "?" inside the query stays part of it.
    expect(withAffiliate("klook", "https://www.klook.com/x?q=a?b&r=1", { klook: { aid: "7" } })).toBe("https://www.klook.com/x?q=a?b&r=1&aid=7");
  });
});

describe("/go/ link ids", () => {
  const url = "https://www.booking.com/searchresults.html?ss=Paris&group_adults=2";

  it("round-trips the provider, link and trip", () => {
    const id = goLinkId({ provider: "booking", url, tripId: "asia-2027" });
    expect(id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(readGoLinkId(id)).toEqual({ provider: "booking", url, tripId: "asia-2027", kind: "stay" });
    expect(readGoLinkId(goLinkId({ provider: "trainline", url: "https://www.thetrainline.com/en/train-times/paris-to-lyon" }))).toMatchObject({ tripId: null, kind: "transport" });
    // An odd trip id is left out rather than carried.
    expect(readGoLinkId(goLinkId({ provider: "booking", url, tripId: "a/b?c" }))!.tripId).toBeNull();
    // Every length of payload decodes (base64 padding cases).
    for (const extra of ["", "a", "ab", "abc"]) expect(readGoLinkId(goLinkId({ provider: "booking", url: `${url}${extra}` }))?.url).toBe(`${url}${extra}`);
  });

  const forged = (body: unknown) => {
    // Base64url written out here, so the test doesn't trust the encoder it checks.
    const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const bits = [...JSON.stringify(body)].map((c) => c.charCodeAt(0).toString(2).padStart(8, "0")).join("");
    return (bits.match(/.{1,6}/g) ?? []).map((b) => abc[parseInt(b.padEnd(6, "0"), 2)]).join("");
  };

  it("refuses links to anywhere but the provider's own site", () => {
    expect(readGoLinkId(forged({ p: "booking", u: url }))).not.toBeNull();
    const bad = [
      { p: "booking", u: "https://evil.example/" },
      { p: "booking", u: "https://www.booking.com.evil.example/" },
      { p: "booking", u: "https://www.booking.com@evil.example/" },
      { p: "booking", u: "https://www.booking.com:8443/" },
      { p: "booking", u: "http://www.booking.com/" },
      { p: "booking", u: "//evil.example/" },
      { p: "booking", u: "javascript:alert(1)" },
      { p: "booking", u: "https://www.booking.com//evil.example/" },
      { p: "booking", u: "https://www.booking.com\\@evil.example/" },
      { p: "booking", u: "https://www.agoda.com/search" },
      { p: "nope", u: url },
      { p: "booking", u: url, t: "../../x" },
      { p: "booking" },
    ];
    for (const body of bad) expect(readGoLinkId(forged(body)), JSON.stringify(body)).toBeNull();
    for (const junk of ["", "!!!", "a", forged("just a string"), forged([1, 2]), "x".repeat(5000)]) expect(readGoLinkId(junk)).toBeNull();
  });

  it("knows a host for every provider", () => {
    for (const [provider, hosts] of Object.entries(BOOKING_HOSTS)) {
      expect(hosts.length).toBeGreaterThan(0);
      expect(isBookingUrl(provider as BookingProvider, `https://${hosts[0]}/`)).toBe(true);
    }
  });
});
