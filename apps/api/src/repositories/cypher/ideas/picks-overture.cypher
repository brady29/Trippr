// A pick whose pin was found in Overture Maps also cites Overture, when the catalogue has loaded that source.
UNWIND $rows AS row
MATCH (a:Activity {id: row.id}), (d:DataSource {id: 'overture'})
MERGE (a)-[r:FROM_SOURCE]->(d)
SET r.sourceId = row.overtureId, r.fetchedAt = $now, r.licence = 'CDLA-Permissive-2.0'
