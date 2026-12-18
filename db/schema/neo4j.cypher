// Gadaboo schema for Neo4j 5 / AuraDB. Idempotent: safe to re-run.
// Applied by `pnpm db:migrate` with DB_DIALECT=neo4j.

CREATE CONSTRAINT user_id IF NOT EXISTS FOR (n:User) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT trip_id IF NOT EXISTS FOR (n:Trip) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT route_id IF NOT EXISTS FOR (n:Route) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT stop_id IF NOT EXISTS FOR (n:Stop) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT city_code IF NOT EXISTS FOR (n:City) REQUIRE n.code IS UNIQUE;
CREATE CONSTRAINT country_iso IF NOT EXISTS FOR (n:Country) REQUIRE n.iso IS UNIQUE;
CREATE CONSTRAINT activity_id IF NOT EXISTS FOR (n:Activity) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT tag_name IF NOT EXISTS FOR (n:Tag) REQUIRE n.name IS UNIQUE;
CREATE CONSTRAINT invite_token IF NOT EXISTS FOR (n:Invite) REQUIRE n.token IS UNIQUE;
CREATE CONSTRAINT comment_id IF NOT EXISTS FOR (n:Comment) REQUIRE n.id IS UNIQUE;
CREATE INDEX city_name IF NOT EXISTS FOR (n:City) ON (n.name);
CREATE INDEX activity_title IF NOT EXISTS FOR (n:Activity) ON (n.title);

// Trip Graph Explorer: stations and airports share the Hub label (kind = station | airport).
CREATE CONSTRAINT hub_id IF NOT EXISTS FOR (n:Hub) REQUIRE n.hubId IS UNIQUE;
CREATE CONSTRAINT area_id IF NOT EXISTS FOR (n:Area) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT hotel_id IF NOT EXISTS FOR (n:Hotel) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT leg_id IF NOT EXISTS FOR (n:Leg) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT migration_id IF NOT EXISTS FOR (n:Migration) REQUIRE n.id IS UNIQUE;
CREATE INDEX area_name IF NOT EXISTS FOR (n:Area) ON (n.name);

// Trip inbox: confirmations and links sent to the trip address.
CREATE CONSTRAINT inbox_item_id IF NOT EXISTS FOR (n:InboxItem) REQUIRE n.id IS UNIQUE;
CREATE INDEX trip_inbox_token IF NOT EXISTS FOR (n:Trip) ON (n.inboxToken);
// The trip's own address, handle@trips.… (one handle per trip; usernames share the same names).
// Each message sent to it is kept for everyone on the trip to read: (:Trip)-[:HAS_INBOX_MESSAGE]->(:InboxMessage).
CREATE CONSTRAINT trip_inbox_handle IF NOT EXISTS FOR (n:Trip) REQUIRE n.inboxHandle IS UNIQUE;
CREATE CONSTRAINT inbox_message_id IF NOT EXISTS FOR (n:InboxMessage) REQUIRE n.id IS UNIQUE;

// Geocoder answers, shared across trips.
CREATE CONSTRAINT geocode_cache_key IF NOT EXISTS FOR (n:GeocodeCache) REQUIRE n.key IS UNIQUE;

// Calendar feeds: one private link per member per trip, stored only as a token hash.
CREATE CONSTRAINT calendar_feed_token_hash IF NOT EXISTS FOR (n:CalendarFeed) REQUIRE n.tokenHash IS UNIQUE;

// Trip assistant: one thread per member per trip ((:User)-[:ASKED]->(:AssistantThread)).
CREATE CONSTRAINT assistant_thread_id IF NOT EXISTS FOR (n:AssistantThread) REQUIRE n.id IS UNIQUE;

// Flight prices: one FlightPrice per provider, route, departure date and snapshot day; one run counter per day.
CREATE CONSTRAINT flight_price_id IF NOT EXISTS FOR (n:FlightPrice) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT flight_price_run_id IF NOT EXISTS FOR (n:FlightPriceRun) REQUIRE n.id IS UNIQUE;
CREATE INDEX flight_price_route IF NOT EXISTS FOR (n:FlightPrice) ON (n.routeKey);

// Activity catalogue (data pipeline): curated places loaded from a bundle, with provenance.
// (:Activity)-[:FROM_SOURCE {sourceId, fetchedAt, licence}]->(:DataSource); one DataLoad per bundle loaded.
CREATE CONSTRAINT data_source_id IF NOT EXISTS FOR (n:DataSource) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT data_load_id IF NOT EXISTS FOR (n:DataLoad) REQUIRE n.id IS UNIQUE;
CREATE INDEX activity_category IF NOT EXISTS FOR (n:Activity) ON (n.category);

// LLM enrichment (data pipeline): the Activities page filters on these; summary, duration and the rest are plain properties.
CREATE INDEX activity_best_time IF NOT EXISTS FOR (n:Activity) ON (n.bestTime);

// Stay analytics (data pipeline, Feature 5): per-city Inside Airbnb aggregates for the map layer (one StayMarket per
// covered city: city summary, neighbourhoods and H3 cells as compact JSON), the latest stay load, and open-data hotels
// as catalogue Hotel nodes ((:Hotel {catalogue: true})-[:IN]->(:Area), -[:FROM_SOURCE]->(:DataSource)).
CREATE CONSTRAINT stay_market_id IF NOT EXISTS FOR (n:StayMarket) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT stay_load_id IF NOT EXISTS FOR (n:StayLoad) REQUIRE n.id IS UNIQUE;

// Shared expenses: (:Expense)-[:FOR]->(:Trip); shares are a JSON string. Settlements are Expense {kind: "settlement"}.
CREATE CONSTRAINT expense_id IF NOT EXISTS FOR (n:Expense) REQUIRE n.id IS UNIQUE;

// Daily reminders: one ReminderSent per trip and reminder key, so a nudge goes out once.
CREATE CONSTRAINT reminder_sent_id IF NOT EXISTS FOR (n:ReminderSent) REQUIRE n.id IS UNIQUE;
CREATE INDEX reminder_sent_trip IF NOT EXISTS FOR (n:ReminderSent) ON (n.tripId);

// Recommendations in use: which suggestions members were shown, to measure how many they go on to like or plan.
CREATE CONSTRAINT suggestion_shown_id IF NOT EXISTS FOR (n:SuggestionShown) REQUIRE n.id IS UNIQUE;

// Trip to-dos: (:Todo)-[:FOR]->(:Trip); doneBy is a JSON list of member ids for each-person to-dos.
CREATE CONSTRAINT todo_id IF NOT EXISTS FOR (n:Todo) REQUIRE n.id IS UNIQUE;

// Swipe card media: photos and clips found for an activity, cached (JSON) so the lookups run rarely.
CREATE CONSTRAINT media_cache_id IF NOT EXISTS FOR (n:MediaCache) REQUIRE n.id IS UNIQUE;

// Notifications (spec P3): (:User)-[:PUSH_TO]->(:PushSubscription {endpoint, p256dh, auth, createdAt}) per browser,
// settings as User.notifyJson, and one NoticeSent per member, day and dedupe key so a notice goes out once a day.
CREATE CONSTRAINT push_subscription_endpoint IF NOT EXISTS FOR (n:PushSubscription) REQUIRE n.endpoint IS UNIQUE;
CREATE CONSTRAINT notice_sent_id IF NOT EXISTS FOR (n:NoticeSent) REQUIRE n.id IS UNIQUE;
CREATE INDEX notice_sent_day IF NOT EXISTS FOR (n:NoticeSent) ON (n.day);

// AI budget: one Usage per counter key and UTC day (calls, tokens, estimated cost), when Redis isn't used for them.
CREATE CONSTRAINT usage_id IF NOT EXISTS FOR (n:Usage) REQUIRE n.id IS UNIQUE;

// Files Gadaboo keeps for a trip (chat photos): the bytes are in the uploads bucket, the node says whose they are.
CREATE CONSTRAINT upload_id IF NOT EXISTS FOR (n:Upload) REQUIRE n.id IS UNIQUE;
CREATE INDEX upload_trip IF NOT EXISTS FOR (n:Upload) ON (n.tripId);

// Change sets: every change the agent makes to a route, with its inverse for undo
// ((:User)-[:MADE]->(:ChangeSet)-[:ON]->(:Route)). The reminders job forgets them after 30 days.
CREATE CONSTRAINT change_set_id IF NOT EXISTS FOR (n:ChangeSet) REQUIRE n.id IS UNIQUE;
CREATE INDEX change_set_trip IF NOT EXISTS FOR (n:ChangeSet) ON (n.tripId);
CREATE INDEX change_set_created IF NOT EXISTS FOR (n:ChangeSet) ON (n.createdAt);

// Guides (spec feature 10): (:User)-[:WROTE]->(:Guide)-[:FOR]->(:Trip), (:Guide)-[:MENTIONS]->(:Activity), and one
// report per press of Report: (:User)-[:REPORTED]->(:GuideReport)-[:ON]->(:Guide).
CREATE CONSTRAINT guide_id IF NOT EXISTS FOR (n:Guide) REQUIRE n.id IS UNIQUE;
CREATE INDEX guide_city IF NOT EXISTS FOR (n:Guide) ON (n.cityCode);
CREATE CONSTRAINT guide_report_id IF NOT EXISTS FOR (n:GuideReport) REQUIRE n.id IS UNIQUE;

// Booking link clicks (Feature 3): one counter per UTC day, site, kind and trip, nothing about who clicked.
CREATE CONSTRAINT booking_click_id IF NOT EXISTS FOR (n:BookingClick) REQUIRE n.id IS UNIQUE;

// Shareable trips (feature 13): (:Share {slug, routeId, showNames, listed, views, copies, revokedAt})-[:OF]->(:Route).
CREATE CONSTRAINT share_id IF NOT EXISTS FOR (n:Share) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT share_slug IF NOT EXISTS FOR (n:Share) REQUIRE n.slug IS UNIQUE;
CREATE INDEX share_route IF NOT EXISTS FOR (n:Share) ON (n.routeId);

// Trip chat (feature 7): (:User)-[:WROTE]->(:Message)-[:IN]->(:Trip), and (:User)-[:READ_UP_TO {at}]->(:Trip) for unread counts.
CREATE CONSTRAINT message_id IF NOT EXISTS FOR (n:Message) REQUIRE n.id IS UNIQUE;
CREATE INDEX message_trip IF NOT EXISTS FOR (n:Message) ON (n.tripId);
CREATE INDEX message_created IF NOT EXISTS FOR (n:Message) ON (n.createdAt);

// Bookings through the booking provider (spec feature 3, step 2): (:User)-[:BOOKED]->(:Booking)-[:FOR]->(:Trip).
CREATE CONSTRAINT booking_id IF NOT EXISTS FOR (n:Booking) REQUIRE n.id IS UNIQUE;
CREATE INDEX booking_trip IF NOT EXISTS FOR (n:Booking) ON (n.tripId);

// Instagram bot: (:InstagramUser)-[:FEEDS]->(:Trip), -[:LINKED_BY]->(:User); message ids seen, kept for two days.
CREATE CONSTRAINT instagram_user_igsid IF NOT EXISTS FOR (n:InstagramUser) REQUIRE n.igsid IS UNIQUE;
CREATE CONSTRAINT instagram_message_mid IF NOT EXISTS FOR (n:InstagramMessage) REQUIRE n.mid IS UNIQUE;

// Email addresses: a username is the first half of someone's address (username@trips.…), so no two users share one.
// Mail to it that Gadaboo couldn't match to a trip waits as a HeldMessage: (:User)-[:HOLDS]->(:HeldMessage).
CREATE CONSTRAINT user_username IF NOT EXISTS FOR (n:User) REQUIRE n.username IS UNIQUE;
CREATE CONSTRAINT held_message_id IF NOT EXISTS FOR (n:HeldMessage) REQUIRE n.id IS UNIQUE;
