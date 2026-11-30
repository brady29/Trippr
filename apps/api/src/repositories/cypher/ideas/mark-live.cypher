// Ideas looked up live (not from a pipeline bundle): a bundle load leaves them alone.
MATCH (a:Activity)
WHERE a.id IN $ids
SET a.liveSource = $source, a.createdBy = 'wikidata'
