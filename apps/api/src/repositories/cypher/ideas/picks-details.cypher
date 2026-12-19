// Picks (seed/picks/, docs/picks.md) just added to a trip: their entry price and Maps query, and where they come
// from. The picks list is a DataSource of its own so the Data page shows it, with its licence and that AI wrote it.
MERGE (d:DataSource {id: 'picks'})
SET d.name = 'Gadaboo picks', d.url = 'https://github.com/brady29/gadaboo/blob/main/docs/picks.md',
    d.licence = 'MIT', d.attribution = 'Picked and written by AI for Gadaboo; pins checked against Overture Maps where found',
    d.termsCheckedOn = $today, d.allowedUses = ['Shown in the app as ideas, labelled as written by AI'], d.enabled = true,
    d.version = $version
WITH d
UNWIND $rows AS row
MATCH (a:Activity {id: row.id})
SET a.costCad = coalesce(a.costCad, row.costCad), a.mapsQuery = coalesce(a.mapsQuery, row.mapsQuery)
MERGE (a)-[r:FROM_SOURCE]->(d)
SET r.sourceId = row.pickId, r.fetchedAt = $now, r.licence = 'MIT'
