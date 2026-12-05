// How many looked-up ideas have something to show, for the Data page. Counts only; the items are JSON text.
MATCH (m:MediaCache)
RETURN count(m) AS lookedUp,
       sum(CASE WHEN m.items <> '[]' THEN 1 ELSE 0 END) AS withMedia,
       sum(CASE WHEN m.items CONTAINS '"kind":"image"' THEN 1 ELSE 0 END) AS withPhoto,
       sum(CASE WHEN m.items CONTAINS '"kind":"embed"' THEN 1 ELSE 0 END) AS withClip,
       sum(CASE WHEN m.items CONTAINS '"source":"Flickr"' THEN 1 ELSE 0 END) AS withFlickr
