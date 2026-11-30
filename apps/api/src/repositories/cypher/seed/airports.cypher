// World airports with scheduled flights (seed/world/airports.json). A hub already in the graph under the same
// code (a hand-curated airport from seed/hubs.json) is left alone; new ones serve their nearest city.
UNWIND $airports AS a
MATCH (c:City {code: a.cityCode})
OPTIONAL MATCH (existing:Hub {hubId: a.hubId})
WITH a, c, existing
WHERE existing IS NULL OR existing.source = 'OurAirports'
MERGE (x:Hub {hubId: a.hubId})
SET x.kind = 'airport', x.code = a.code, x.name = a.name, x.lat = a.lat, x.lon = a.lon,
    x.cityCode = a.cityCode, x.cityName = coalesce(a.cityName, c.name), x.source = 'OurAirports', x.asOf = a.asOf
MERGE (x)-[:SERVES]->(c)
