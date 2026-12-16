# Hotel prices: provider spike and decision

Spike for Feature 12 (price tracking) and step 2 of Feature 3 (book inside the app) of the [fifteen features spec](mindtrip-features-spec.md). Researched 15 Dec 2026 from a few web searches over each provider's public documentation, plus what was already known from the [flight spike](flight-prices-provider-spike.md). No account was created, no key was used and nothing was scraped.

This spike is lighter than the flight one: only a few pages were read. Every claim marked **(verify)** comes from memory, a search summary or a third-party article and must be checked against the provider's own terms before anything is built on it.

## What the feature needs

- A price for one hotel (or a stay's area), one check-in and check-out, and the group size, in CAD or a currency we can convert.
- Cheap enough to ask once a day for every shortlisted or chosen stay on every trip's current route: a few dozen hotels today, a few hundred later.
- Terms that allow keeping one price a day to draw a 30-day chart, and showing it to the trip's members.
- The same provider able to book later (Feature 3, step 2), with payment in its own hosted checkout. We never take card details.
- Coverage in China and Southeast Asia, where the current trips go. China is the hard part: most Western wholesalers have thin inventory there, and the hotels people actually book are on Trip.com, Fliggy and Meituan.
- Open to a small personal project, not a registered travel agency with traffic minimums.

## Options compared

| | LiteAPI (Nuitée) | Booking.com Demand API | Expedia Rapid | Hotelbeds APItude | Amadeus Self-Service (Hotel Search) |
|---|---|---|---|---|---|
| Open to a new small project | **Yes.** Free sign-up, sandbox key from the dashboard. Production needs a card on file and a funded wallet | **No.** Managed Affiliate Partners only, with a signed contract and an account manager who turns on Partner Centre | **No** in practice. Expedia partner approval first, then a site review against launch requirements | Evaluation access after sign-up, then a commercial agreement for live (verify) | **No.** The Self-Service portal and its keys were switched off on 17 July 2026 (see the flight spike) |
| Rates by hotel and date | Yes: full rates search, plus a "cached public price" endpoint for one hotel | Yes, once a partner | Yes, live shopping | Yes | n/a |
| Storing a daily price | A cached-price endpoint suggests storing is expected; the terms on keeping and showing rates were not read (verify) | Partner terms; not read (verify) | Launch requirements restrict how rates and brand are shown; storing not checked (verify) | Not checked (verify) | n/a |
| Booking later | Yes: prebook and book in the same API. We would be the seller unless we use its hosted checkout or payment SDK (verify which is merchant of record) | Search access doesn't include booking; booking needs separate approval | Yes, it is built for booking, B2C or B2B | Yes, but as a wholesaler: we would be the travel agent and merchant of record (verify) | n/a |
| Pricing | Searching and booking said to be free within a reasonable look-to-book ratio; some price-index endpoints about $0.05 a call (a third-party article, verify). We earn a margin we set per request, paid weekly after check-out | Commission to us as an affiliate | Commission or net rates by agreement | Net rates; look-to-book limits on evaluation (verify) | n/a |
| China and Southeast Asia | It aggregates several suppliers, so coverage is broad in Southeast Asia; mainland China depth unknown (verify) | Strong in Southeast Asia, weaker in mainland China than Trip.com | Good in Southeast Asia, thin in mainland China (verify) | Strong in Southeast Asia resorts, weaker in mainland China cities (verify) | n/a |
| Fit | The only one we can start on today | Right brand, wrong door: needs a partnership we don't have | Needs approval and a site review first | Built for agencies, not a trip planner | Gone |

Not compared in depth: **Trip.com** (best mainland China coverage, but its affiliate programme gives links, not a rates API to a project this size, verify), **Agoda** (affiliate links and a content API; rates API for partners only, verify) and **Google Hotels** (no public rates API; the Hotel Prices API is for hotels and OTAs that supply prices, not for reading them).

Sources: [LiteAPI revenue and commission](https://docs.liteapi.travel/docs/revenue-management-and-commission), [LiteAPI FAQ](https://docs.liteapi.travel/docs/faq), [LiteAPI cached public price](https://docs.liteapi.travel/reference/getpublicprice), [a 2026 comparison of hotel search APIs](https://parallel.ai/articles/hotel-search-api), [Booking.com Demand API prerequisites](https://developers.booking.com/demand/docs/getting-started/prerequisites), [Expedia Rapid getting started](https://developers.expediagroup.com/docs/products/rapid/setup/getting-started) and [B2C launch requirements](https://developers.expediagroup.com/rapid/setup/launch-requirements/b2c-standalone), and the flight spike's sources for Amadeus. Nothing was found on Hotelbeds' current onboarding in this pass.

## Decision

**No provider yet. Ship the fallback now, and try LiteAPI next.**

- None of the five fits all of the needs today. Booking.com and Expedia are the best known but need a partnership and a review we can't get as a small project. Amadeus is gone. Hotelbeds is built for travel agents.
- **LiteAPI is the one to try first**: it is the only one open to sign up today, it has a cached price for one hotel (the daily snapshot we need) and it books in the same API, so Feature 3 step 2 could use it too. Before building on it, a person must read its terms on storing and showing rates, check who is merchant of record with its hosted payment, and test its rates for the trip's real hotels in Chengdu, Xi'an, Kyoto and Hanoi against Trip.com. If mainland China comes back thin, it is still worth it for Japan, Korea and Southeast Asia, with China left on the typical price.
- Until then a stay watch follows the area's **typical price**: the median asking price a night from Inside Airbnb, which the stay bundle already carries. It is labelled "typical price" everywhere, never a quote.

## What is built

- `HOTEL_PRICES_PROVIDER` (default `none`). With `none`, stay prices come from the typical price source in `apps/api/src/services/hotels/provider.ts`. A provider slots in there as another `StayPriceSource` (`quote({areaId, cityCode, checkIn, checkOut, guests})` giving CAD a night, `kind: "quote"`), and the setting gains its name.
- `PUT /areas/:id/watch` and `DELETE /areas/:id/watch` (any trip member) store `(:User)-[:WATCHES {threshold, targetCad, since, baselineCad}]->(:Area)`, the same as a flight watch on a leg. The starting price is the typical price when the watch starts.
- After a load that brings stay data (`node dist/load-bundle.js`, monthly), each area watch is checked: a typical price that fell past the member's threshold or under their target sends a `price_drop` notice, for example "The typical price in Shinjuku is $170 a night, down $30 since you started watching. Book or keep waiting." It links to the stop's Where to stay drawer. The same low is not sent twice.
- The stay card says "Typical price" and explains it, and has the Watch toggle.

The typical price moves only when Inside Airbnb publishes a new snapshot (about quarterly per city), so these notices will be rare. That is honest: it is a guide to whether an area got cheaper, not a deal alert.

## With a provider, later

- Shortlisted and chosen stays get a daily price for the stop's dates and group size, kept as one node per hotel and day like `FlightPrice`, and a 30-day chart on the stay card (reuse `components/price-chart.tsx`).
- The stay watch moves from the area to the hotel, or keeps the area and uses the cheapest chosen hotel in it. Either way the notice path, dedupe and wording stay as built.
- A daily job beside `trippr-flight-snapshots`, with a request budget, like the flight job.

## Needs a person

1. Create a LiteAPI account and read its terms on storing, showing and charting rates, and on who is merchant of record with its payment SDK.
2. With the sandbox key, price ten real stays from the trip (two each in Chengdu, Xi'an, Kyoto, Seoul and Hanoi) and compare with Trip.com and Booking.com the same day. Write the result here.
3. If both are good, build the adapter behind `HOTEL_PRICES_PROVIDER=liteapi` with the key in Secret Manager. If not, keep the typical price and look again when Booking.com or Expedia partnerships are within reach (Feature 3's affiliate links may get us an account manager).
