// Fares snapshotted since a day for flights between some airports, departing between two days.
MATCH (p:FlightPrice)
WHERE p.origin IN $origins AND p.destination IN $destinations
  AND p.departDate >= $earliest AND p.departDate <= $latest
  AND p.snapshotDate >= $freshSince AND p.priceCad IS NOT NULL
RETURN p.origin AS origin, p.destination AS destination, p.departDate AS departDate,
       p.snapshotDate AS snapshotDate, p.priceCad AS priceCad, p.sample AS sample
