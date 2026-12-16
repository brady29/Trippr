Recorded answers for tests/test_covers.py, in the shapes the Wikidata Query Service
(application/sparql-results+json) and the Commons API (action=query, prop=imageinfo,
iiprop=size|mime|extmetadata, formatversion=2) return. The fake fetcher serves them, so the tests never
touch the network. Q910100 is one of the fixture places with a made-up QID; its photo is missing on Commons.
The Osaka photo has no licence, so the city falls back to its Wikivoyage banner (P948).
