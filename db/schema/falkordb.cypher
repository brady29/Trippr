// Gadaboo schema for FalkorDB. Idempotent: safe to re-run.
// Applied by `pnpm db:migrate` (the default dialect).
//
// FalkorDB has no CREATE CONSTRAINT in Cypher. Uniqueness is the
// GRAPH.CONSTRAINT CREATE command, which needs an exact-match (range) index
// on the property first; the migration runner creates that index and then
// the constraint for each GRAPH.CONSTRAINT line below.

GRAPH.CONSTRAINT CREATE UNIQUE NODE User PROPERTIES 1 id;
GRAPH.CONSTRAINT CREATE UNIQUE NODE Trip PROPERTIES 1 id;
GRAPH.CONSTRAINT CREATE UNIQUE NODE Route PROPERTIES 1 id;
GRAPH.CONSTRAINT CREATE UNIQUE NODE Stop PROPERTIES 1 id;
GRAPH.CONSTRAINT CREATE UNIQUE NODE City PROPERTIES 1 code;
GRAPH.CONSTRAINT CREATE UNIQUE NODE Country PROPERTIES 1 iso;
GRAPH.CONSTRAINT CREATE UNIQUE NODE Activity PROPERTIES 1 id;
GRAPH.CONSTRAINT CREATE UNIQUE NODE Tag PROPERTIES 1 name;
GRAPH.CONSTRAINT CREATE UNIQUE NODE Invite PROPERTIES 1 token;
GRAPH.CONSTRAINT CREATE UNIQUE NODE Comment PROPERTIES 1 id;
CREATE INDEX FOR (n:City) ON (n.name);
CREATE INDEX FOR (n:Activity) ON (n.title);

// Trip Graph Explorer: stations and airports share the Hub label (kind = station | airport).
GRAPH.CONSTRAINT CREATE UNIQUE NODE Hub PROPERTIES 1 hubId;
GRAPH.CONSTRAINT CREATE UNIQUE NODE Area PROPERTIES 1 id;
GRAPH.CONSTRAINT CREATE UNIQUE NODE Hotel PROPERTIES 1 id;
GRAPH.CONSTRAINT CREATE UNIQUE NODE Leg PROPERTIES 1 id;
GRAPH.CONSTRAINT CREATE UNIQUE NODE Migration PROPERTIES 1 id;
CREATE INDEX FOR (n:Area) ON (n.name);

// Trip inbox: confirmations and links sent to the trip address.
GRAPH.CONSTRAINT CREATE UNIQUE NODE InboxItem PROPERTIES 1 id;
CREATE INDEX FOR (n:Trip) ON (n.inboxToken);
// The trip's own address, handle@trips.… (one handle per trip; usernames share the same names).
// Each message sent to it is kept for everyone on the trip to read: (:Trip)-[:HAS_INBOX_MESSAGE]->(:InboxMessage).
GRAPH.CONSTRAINT CREATE UNIQUE NODE Trip PROPERTIES 1 inboxHandle;
GRAPH.CONSTRAINT CREATE UNIQUE NODE InboxMessage PROPERTIES 1 id;

// Geocoder answers, shared across trips.
GRAPH.CONSTRAINT CREATE UNIQUE NODE GeocodeCache PROPERTIES 1 key;

// Calendar feeds: one private link per member per trip, stored only as a token hash.
GRAPH.CONSTRAINT CREATE UNIQUE NODE CalendarFeed PROPERTIES 1 tokenHash;

// Trip assistant: one thread per member per trip ((:User)-[:ASKED]->(:AssistantThread)).
GRAPH.CONSTRAINT CREATE UNIQUE NODE AssistantThread PROPERTIES 1 id;

// Flight prices: one FlightPrice per provider, route, departure date and snapshot day; one run counter per day.
GRAPH.CONSTRAINT CREATE UNIQUE NODE FlightPrice PROPERTIES 1 id;
GRAPH.CONSTRAINT CREATE UNIQUE NODE FlightPriceRun PROPERTIES 1 id;
CREATE INDEX FOR (n:FlightPrice) ON (n.routeKey);

// Activity catalogue (data pipeline): curated places loaded from a bundle, with provenance.
// (:Activity)-[:FROM_SOURCE {sourceId, fetchedAt, licence}]->(:DataSource); one DataLoad per bundle loaded.
GRAPH.CONSTRAINT CREATE UNIQUE NODE DataSource PROPERTIES 1 id;
GRAPH.CONSTRAINT CREATE UNIQUE NODE DataLoad PROPERTIES 1 id;
CREATE INDEX FOR (n:Activity) ON (n.category);

// LLM enrichment (data pipeline): the Activities page filters on these; summary, duration and the rest are plain properties.
CREATE INDEX FOR (n:Activity) ON (n.bestTime);

// Stay analytics (data pipeline, Feature 5): per-city Inside Airbnb aggregates for the map layer (one StayMarket per
// covered city: city summary, neighbourhoods and H3 cells as compact JSON), the latest stay load, and open-data hotels
// as catalogue Hotel nodes ((:Hotel {catalogue: true})-[:IN]->(:Area), -[:FROM_SOURCE]->(:DataSource)).
GRAPH.CONSTRAINT CREATE UNIQUE NODE StayMarket PROPERTIES 1 id;
GRAPH.CONSTRAINT CREATE UNIQUE NODE StayLoad PROPERTIES 1 id;

// Shared expenses: (:Expense)-[:FOR]->(:Trip); shares are a JSON string. Settlements are Expense {kind: "settlement"}.
GRAPH.CONSTRAINT CREATE UNIQUE NODE Expense PROPERTIES 1 id;

// Daily reminders: one ReminderSent per trip and reminder key, so a nudge goes out once.
GRAPH.CONSTRAINT CREATE UNIQUE NODE ReminderSent PROPERTIES 1 id;
CREATE INDEX FOR (n:ReminderSent) ON (n.tripId);

// Recommendations in use: which suggestions members were shown, to measure how many they go on to like or plan.
GRAPH.CONSTRAINT CREATE UNIQUE NODE SuggestionShown PROPERTIES 1 id;

// Trip to-dos: (:Todo)-[:FOR]->(:Trip); doneBy is a JSON list of member ids for each-person to-dos.
GRAPH.CONSTRAINT CREATE UNIQUE NODE Todo PROPERTIES 1 id;

// Swipe card media: photos and clips found for an activity, cached (JSON) so the lookups run rarely.
GRAPH.CONSTRAINT CREATE UNIQUE NODE MediaCache PROPERTIES 1 id;

// Notifications (spec P3): (:User)-[:PUSH_TO]->(:PushSubscription {endpoint, p256dh, auth, createdAt}) per browser,
// settings as User.notifyJson, and one NoticeSent per member, day and dedupe key so a notice goes out once a day.
GRAPH.CONSTRAINT CREATE UNIQUE NODE PushSubscription PROPERTIES 1 endpoint;
GRAPH.CONSTRAINT CREATE UNIQUE NODE NoticeSent PROPERTIES 1 id;
CREATE INDEX FOR (n:NoticeSent) ON (n.day);

// AI budget: one Usage per counter key and UTC day (calls, tokens, estimated cost), when Redis isn't used for them.
GRAPH.CONSTRAINT CREATE UNIQUE NODE Usage PROPERTIES 1 id;

// Files Gadaboo keeps for a trip (chat photos): the bytes are in the uploads bucket, the node says whose they are.
GRAPH.CONSTRAINT CREATE UNIQUE NODE Upload PROPERTIES 1 id;
CREATE INDEX FOR (n:Upload) ON (n.tripId);

// Change sets: every change the agent makes to a route, with its inverse for undo
// ((:User)-[:MADE]->(:ChangeSet)-[:ON]->(:Route)). The reminders job forgets them after 30 days.
GRAPH.CONSTRAINT CREATE UNIQUE NODE ChangeSet PROPERTIES 1 id;
CREATE INDEX FOR (n:ChangeSet) ON (n.tripId);
CREATE INDEX FOR (n:ChangeSet) ON (n.createdAt);

// Guides (spec feature 10): (:User)-[:WROTE]->(:Guide)-[:FOR]->(:Trip), (:Guide)-[:MENTIONS]->(:Activity), and one
// report per press of Report: (:User)-[:REPORTED]->(:GuideReport)-[:ON]->(:Guide).
GRAPH.CONSTRAINT CREATE UNIQUE NODE Guide PROPERTIES 1 id;
CREATE INDEX FOR (n:Guide) ON (n.cityCode);
GRAPH.CONSTRAINT CREATE UNIQUE NODE GuideReport PROPERTIES 1 id;

// Booking link clicks (Feature 3): one counter per UTC day, site, kind and trip, nothing about who clicked.
GRAPH.CONSTRAINT CREATE UNIQUE NODE BookingClick PROPERTIES 1 id;

// Shareable trips (feature 13): (:Share {slug, routeId, showNames, listed, views, copies, revokedAt})-[:OF]->(:Route).
GRAPH.CONSTRAINT CREATE UNIQUE NODE Share PROPERTIES 1 id;
GRAPH.CONSTRAINT CREATE UNIQUE NODE Share PROPERTIES 1 slug;
CREATE INDEX FOR (n:Share) ON (n.routeId);

// Trip chat (feature 7): (:User)-[:WROTE]->(:Message)-[:IN]->(:Trip), and (:User)-[:READ_UP_TO {at}]->(:Trip) for unread counts.
GRAPH.CONSTRAINT CREATE UNIQUE NODE Message PROPERTIES 1 id;
CREATE INDEX FOR (n:Message) ON (n.tripId);
CREATE INDEX FOR (n:Message) ON (n.createdAt);

// Bookings through the booking provider (spec feature 3, step 2): (:User)-[:BOOKED]->(:Booking)-[:FOR]->(:Trip).
GRAPH.CONSTRAINT CREATE UNIQUE NODE Booking PROPERTIES 1 id;
CREATE INDEX FOR (n:Booking) ON (n.tripId);

// Instagram bot: (:InstagramUser)-[:FEEDS]->(:Trip), -[:LINKED_BY]->(:User); message ids seen, kept for two days.
GRAPH.CONSTRAINT CREATE UNIQUE NODE InstagramUser PROPERTIES 1 igsid;
GRAPH.CONSTRAINT CREATE UNIQUE NODE InstagramMessage PROPERTIES 1 mid;

// Email addresses: a username is the first half of someone's address (username@trips.…), so no two users share one.
// Mail to it that Gadaboo couldn't match to a trip waits as a HeldMessage: (:User)-[:HOLDS]->(:HeldMessage).
GRAPH.CONSTRAINT CREATE UNIQUE NODE User PROPERTIES 1 username;
GRAPH.CONSTRAINT CREATE UNIQUE NODE HeldMessage PROPERTIES 1 id;
