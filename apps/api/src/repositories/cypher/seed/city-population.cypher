UNWIND $rows AS row
MATCH (c:City {code: row.code})
SET c.population = row.population
