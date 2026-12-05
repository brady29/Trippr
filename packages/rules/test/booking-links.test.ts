import { describe, expect, it } from "vitest";
import { activityLinks, homeFlightLinks, hotelLinks, stayLinks, travelLinks } from "../src/booking-links";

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
    expect(hotelLinks({ code: "lisbon-pt", name: "Lisbon", countryIso: "PT" }, null, null, 2).map((l) => l.provider)).toEqual(["booking"]);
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
