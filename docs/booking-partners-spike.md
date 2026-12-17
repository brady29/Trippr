# Booking partners: spike and decision

Spike for step 2 of Feature 3 (book inside the app) of the [fifteen features spec](mindtrip-features-spec.md). Researched 16 Dec 2026 from web searches and the partners' public pages. It builds on the [hotel prices spike](hotel-prices-provider-spike.md), which picked LiteAPI as the hotel provider to try first. No account was created, no key was used and nothing was scraped.

This is a light pass. Several partner pages didn't load for a reader without an account: the Viator API docs site, GetYourGuide's partner and API pages, Klook's affiliate page, GetYourGuide's terms (403) and Tiqets' distributor page (404). Every claim marked **(verify)** comes from a search summary, a third-party article or memory, and must be checked against the partner's own terms before anything is built on it.

## What the feature needs

- A member books an activity from its drawer, or a stop's hotel, and pays **without leaving Gadaboo**: the partner's checkout in a sheet over the app (a frame or the partner's own payment widget). A new tab is the fallback.
- **We never take card details.** The partner (or its payment service) is the merchant of record, or at least holds the card.
- The partner tells us the outcome (a webhook, or something we can poll) so the activity or stay shows as booked with its reference.
- The partner handles changes, cancellations and refunds, so Gadaboo needs no support desk.
- As little personal data held by us as possible.
- Open to a small personal project in Canada: no traffic minimums, no travel agency licence.
- Good coverage in China, Japan, Korea and Southeast Asia, where the current trips go.

## Options compared

| | GetYourGuide | Viator | Klook | Tiqets | LiteAPI (stays) |
|---|---|---|---|---|---|
| Checkout | Affiliate: links and widgets, the person pays on getyourguide.com. The Partner API has a booking tier, "end-to-end booking including payment processing", through a cart; how payment is taken there is unclear (verify) | Basic and Full access: links, pay on viator.com. **Full + Booking: book through the API and take payment in Viator's own payment iframe** on our page, which returns a payment token and handles wallets and 3DS. A second option, a payment API, needs us to be PCI compliant | Affiliate: links and widgets, pay on klook.com. A partner API exists for registered travel agents (verify) | Affiliate: links and widgets, pay on tiqets.com. The Distributor API has the partner sell and issue the tickets, so the partner takes payment (verify) | **Embedded payment SDK**: prebook returns a secret key, the SDK draws the card form into an element on our page and returns to our address, then we book. Also a hosted white-label site |
| Merchant of record | GetYourGuide, for affiliate bookings (verify) | Viator, for affiliate bookings. Merchant-tier partners are the merchant and are invoiced retail minus commission (verify). With the payment iframe, Viator holds the card (verify who is merchant) | Klook, for affiliate bookings (verify) | Tiqets for affiliates; the partner on the Distributor API (verify) | **Nuitée**, when the payment SDK is used. We become the merchant only if we take net rates |
| Cancellations and support | GetYourGuide (verify) | Viator's customer service for affiliates. The API has cancel quote and cancel calls (verify) | Klook. Commission is lost on a cancelled booking (verify) | The partner gives first-line support on the Distributor API (verify) | We must send the guest the confirmation (an invoice PDF call exists). Cancellation and support terms not read (verify) |
| Personal data we would hold | Affiliate: none. API booking: traveller name, email and phone (verify) | The iframe doesn't collect country or postcode, so we must. Booking needs the booker's and lead traveller's name, email and phone (verify) | Affiliate: none (verify) | Customer name and email (verify) | Holder's first and last name and email, and each guest's name and email. No phone in the docs' example |
| Commission | At least 8%, paid monthly (verify) | "Standard commission", typically about 8% (verify). Referrals count for 30 days | About 2 to 8% by category, 30-day cookie, paid about 90 days after the trip (third-party, verify) | Not published (verify) | A margin we set per request (or the account default), paid weekly after check-out |
| Sign-up | Free, with a review of the site. API access on request (verify) | An account gives Basic access at once. Full and Full + Booking need "basic qualifications". No fees | Apply directly or through Travelpayouts or Involve Asia, with a review (verify) | An eligibility review for everyone; booking API access later, based on sales (one page says about 200 orders a month), after a demo and a contract (verify) | Self-serve dashboard with a sandbox key (verify). Production needs a card on file and a funded wallet (hotel spike) |
| Confirmation | No webhook found (verify) | No push webhook documented; poll changed bookings (`/bookings/modified-since`, verify) | None found (verify) | Webhooks listed in the API docs (verify) | Not on the pages read; dashboard webhooks from memory (verify) |
| Asia coverage | Good in Japan and Southeast Asia (verify) | Good in Japan and Southeast Asia, thinner in mainland China (verify) | **Strongest in Asia**, including mainland China, Hong Kong and Taiwan (verify) | Museums and attractions; thin in Asia (verify) | Broad in Southeast Asia; mainland China depth unknown (hotel spike) |

Sources read: [Viator affiliate programme](https://partnerresources.viator.com/travel-commerce/affiliate/), [Viator API payments](https://partnerresources.viator.com/travel-commerce/api-payments/), [LiteAPI user payment](https://docs.nuitee.com/docs/user-payment), [LiteAPI revenue and commission](https://docs.nuitee.com/docs/revenue-management-and-commission). Search results only (verify): [Viator merchant technical guide](https://docs.viator.com/partner-api/merchant/technical), [GetYourGuide partners](https://partner.getyourguide.com/), [a mirror of GetYourGuide's partner API spec](https://context7.com/getyourguide/partner-api-spec), [Tiqets API programme](https://www.tiqets.com/partner-program/api-program), [Tiqets on API Tracker](https://apitracker.io/a/tiqets), [Klook on UpPromote](https://uppromote.com/affiliate-directory/klook/), [Travelpayouts on Klook](https://www.travelpayouts.com/blog/klook-affiliate-program/amp/).

## What this means

- **Only two partners confirm an embedded checkout where they hold the card:** LiteAPI's payment SDK (Nuitée is the merchant) and Viator's payment iframe in its Full + Booking tier. Both are on their own docs pages.
- **GetYourGuide, Klook and Tiqets are link-out for a project our size.** Their booking APIs need approval or sales volume, and seem to make the partner take the payment (verify). They belong in step 1 (affiliate links), where Klook through Travelpayouts already gives the best Asia coverage.
- **Neither of the two has a confirmed push webhook.** Viator is polled; LiteAPI's book call answers with the confirmation straight away. The `BookingProvider` interface built here takes a webhook, so an adapter for either one either turns its answer into the same `BookingEvent` (LiteAPI: after book returns) or runs a small poll job that does (Viator). The settler (`services/booking/service.ts`) doesn't change.
- **Both draw the payment form into a page of ours**, not a page of theirs we can frame. So the adapter serves a small checkout page from the API (as the demo provider does) that loads the partner's script, and the Book sheet frames that page. Its CSP has to allow the partner's script and frame hosts.
- **We would hold more personal data than today**: the lead traveller's name, email and phone pass through our server to the partner. Pass them through and don't store them; keep only the reference, as the demo flow does.

## Decision

**No real provider yet. Ship the interface and the demo now, keep affiliate links as the earning path, and add LiteAPI for stays first, then Viator for activities.**

1. **Now:** `BOOKING_PROVIDER=none` in production. Step 1's affiliate links (with Klook and Trip.com through Travelpayouts) cover Asia and need no agreement beyond the programmes.
2. **Stays: LiteAPI.** It is the only one open to sign up today, Nuitée is the merchant with its payment SDK, and the hotel price spike already wants it for daily prices. Do the hotel spike's checks first (terms on storing rates, real prices in Chengdu, Xi'an, Kyoto, Seoul and Hanoi against Trip.com), then build `liteapi` behind this interface.
3. **Activities: apply for Viator Full + Booking.** Its payment iframe is the cleanest fit for "pay without leaving Gadaboo". Confirm in writing who is the merchant of record with the iframe, and whether a webhook exists. If Viator says no, stay on affiliate links for activities; GetYourGuide's booking tier is the second thing to ask about.
4. **Not now:** Tiqets (sales minimums), Klook's agent API (travel agents only).

## What is built

- `BookingProvider` in `apps/api/src/services/booking/provider.ts`: `offers` (an activity or a stop's hotel, the dates, the group size), `createCheckout` (a hosted or embedded checkout address, and whether it can be framed) and `verifyWebhook` (the signature check hook, which also reads the event).
- `none` (the default) and `demo` (made-up offers, and a checkout page the API serves with Confirm and Cancel and no card fields; Confirm sends a signed webhook to the API itself). `demo` is refused in production.
- `GET /activities/:id/offers`, `GET /stops/:id/stays/:hotelId/offers`, `POST /bookings/checkout`, `GET /trips/:id/booking-records` and `POST /webhooks/booking/:provider`. See [operations](operations.md), section 18.
- The web's Book button and sheet in the activity drawer and on a stop's hotels, with the provider's checkout in a frame (or a new tab), and the line "You pay \<provider\> on their page, not Gadaboo. Gadaboo never sees your card."

## Needs a person

1. Read Viator's partner terms and apply for Full + Booking access. Ask: who is merchant of record with the payment iframe, is there a booking webhook, what personal data must we collect, and what are the cancellation and support rules.
2. Finish the hotel spike's LiteAPI checks, then read its terms on cancellations, support and webhooks.
3. Decide whether Gadaboo will pass travellers' names, emails and phones to a partner, and write that into the privacy page before turning a real provider on.
