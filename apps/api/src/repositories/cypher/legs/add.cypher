// A route-structure write: guarded by the route version, which it bumps.
MATCH (r:Route)-[:HAS_STOP]->(s:Stop {id: $stopId})
// Neo4j reads without locks: writing first locks r, so two writers at once see each other in the check below.
SET r._lock = true
REMOVE r._lock
WITH *
WHERE r.version = $version
MATCH (a:Hub {hubId: $from}), (b:Hub {hubId: $to})
SET r.version = r.version + 1, s.arriveMode = $arriveMode
CREATE (l:Leg {id: $id, mode: $mode, status: $status, createdAt: $now})
SET l.operator = $operator, l.number = $number, l.departAt = $departAt, l.arriveAt = $arriveAt,
    l.durationMin = $durationMin, l.priceCad = $priceCad, l.bookingRef = $bookingRef, l.seat = $seat, l.freeCancelUntil = $freeCancelUntil,
    l.source = 'added by a traveller', l.asOf = $today
CREATE (s)-[:ARRIVES_VIA {seq: $seq}]->(l)
CREATE (l)-[:FROM]->(a)
CREATE (l)-[:TO]->(b)
RETURN r.id AS routeId, r.version AS version
