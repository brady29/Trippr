MATCH (s:Share {id: $id})
SET s.views = coalesce(s.views, 0) + 1
RETURN s.views AS views
