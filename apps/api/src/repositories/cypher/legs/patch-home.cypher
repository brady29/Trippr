// Patch a ticket home (see patch.cypher for the set-flags). A route-structure write.
MATCH (r:Route)-[v:RETURNS_VIA]->(l:Leg {id: $legId})
// Neo4j reads without locks: writing first locks r, so two writers at once see each other in the check below.
SET r._lock = true
REMOVE r._lock
WITH *
WHERE r.version = $version
SET r.version = r.version + 1,
    v.seq = coalesce($seq, v.seq),
    l.mode = coalesce($mode, l.mode),
    l.status = coalesce($status, l.status),
    l.operator = CASE WHEN $setOperator THEN $operator ELSE l.operator END,
    l.number = CASE WHEN $setNumber THEN $number ELSE l.number END,
    l.departAt = CASE WHEN $setDepartAt THEN $departAt ELSE l.departAt END,
    l.arriveAt = CASE WHEN $setArriveAt THEN $arriveAt ELSE l.arriveAt END,
    l.durationMin = CASE WHEN $setDurationMin THEN $durationMin ELSE l.durationMin END,
    l.priceCad = CASE WHEN $setPriceCad THEN $priceCad ELSE l.priceCad END,
    l.bookingRef = CASE WHEN $setBookingRef THEN $bookingRef ELSE l.bookingRef END,
    l.seat = CASE WHEN $setSeat THEN $seat ELSE l.seat END,
    l.freeCancelUntil = CASE WHEN $setFreeCancelUntil THEN $freeCancelUntil ELSE l.freeCancelUntil END
RETURN r.id AS routeId, r.version AS version
