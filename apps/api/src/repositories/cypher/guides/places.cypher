// The ideas a guide mentions, for their cards.
MATCH (:Guide {id: $id})-[:MENTIONS]->(a:Activity)-[:IN]->(c:City)
OPTIONAL MATCH (a)-[:TAGGED]->(tg:Tag)
RETURN a {.id, .title, .displayName, .summary, .summaryAi, .aiLabel} AS a, c.code AS cityCode, collect(tg.name) AS tags
