// Every swipe since $since: its direction, where the card sat in the deck, why it was there and which ranker ordered it.
MATCH (s:Swipe)
WHERE s.at >= $since
RETURN s.dir AS dir, s.position AS position, s.source AS source, s.ranker AS ranker
