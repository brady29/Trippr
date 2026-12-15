// A message has been handled: it isn't handled again, and its copy of the event isn't needed any more.
MATCH (m:InstagramMessage {mid: $mid})
SET m.done = true
REMOVE m.event
RETURN m.mid AS mid
