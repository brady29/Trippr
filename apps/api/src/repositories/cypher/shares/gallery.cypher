// Listed, live shares with their stops in order, the trip's name and how often each was copied lately.
MATCH (s:Share)-[:OF]->(r:Route)<-[:HAS_ROUTE]-(t:Trip)
WHERE s.listed = true AND s.revokedAt IS NULL
MATCH (r)-[:HAS_STOP]->(st:Stop)-[:AT]->(c:City)-[:IN]->(k:Country)
WITH s, t, st, c, k
ORDER BY st.order
WITH s, t, collect({order: st.order, nights: st.nights, city: c.name, cover: c.cover, iso: k.iso, country: k.name}) AS stops
RETURN s.slug AS slug, t.name AS title, stops, s.createdAt AS createdAt, coalesce(s.copies, 0) AS copies,
       size([x IN coalesce(s.recentCopies, []) WHERE x >= $since]) AS recentCopies
